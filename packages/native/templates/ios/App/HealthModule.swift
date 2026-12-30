import Foundation
import HealthKit
import Lynx

// HealthKit's names for a heart rate's variability, a thousandth and a sport.
// cspell:words SDNN milli pickleball

/// The native module behind the runtime's `LynxHealth`, which calls it as
/// `NativeModules.AngularLynxHealth` (from the background thread, where
/// NativeModules lives). The Android shell's (`HealthModule.kt`) reads Health
/// Connect.
///
/// It reads the person's Health data with HealthKit, and never writes any.
/// Data goes by name: a metric (see `metrics`), `sleep`, `activityRings` or
/// `workouts`.
/// Times are in milliseconds since 1970.
/// - `permission` takes `{ data }`, the names, and answers `{ permission }`
///   without asking: `undetermined` when iOS would still ask about one of
///   them, `asked`, or `unsupported` when the phone has none of them. One it
///   lacks is left out when it's named with some it has. iOS never says
///   whether the person refused a read, so that they can't be made to explain
///   it: what they refused reads as data they don't have.
/// - `requestPermission` takes `{ data }`, shows iOS's sheet if it needs to,
///   and answers `{ permission }` once it closes.
/// - `readings` takes `{ metric, start, end, every }`, asks if it needs to,
///   and answers `{ readings }`: `{ start, end, value, min?, max? }` for each
///   `hour` or `day` that has data. `value` is the total of a metric that
///   adds up, such as steps, and the average of one that doesn't, such as the
///   heart rate, which has `min` and `max` too. HealthKit counts what an
///   iPhone and a Watch both recorded once. The heart rate's variability is
///   SDNN, which the runtime says in its `measure`, and Android's isn't.
/// - `sleep` takes `{ start, end }`, asks if it needs to, and answers
///   `{ stages }`: `{ start, end, stage, source? }`.
/// - `activityRings` takes `{ start, end }`, asks if it needs to, and answers
///   `{ rings }`: `{ date, move, exercise, stand }` for each day with rings,
///   each a `{ value, goal }`, and `move` with its `unit` too.
/// - `workouts` takes `{ start, end }`, asks if it needs to, and answers
///   `{ workouts }`: `{ start, end, activity, duration, energy?, distance?,
///   source }`, with the duration in seconds.
/// - `watch` takes an id and `{ data }`, and sends the runtime `DataWatches`'
///   event after each change to any of it until `unwatch` takes the id. It
///   waits until the person has been asked, and doesn't ask.
/// The others answer `{ error, message }` instead when they can't: `unavailable`
/// (a device without Health data, or a version of iOS without this kind),
/// `locked` (iOS encrypts it while the phone is locked), `permission-denied`
/// (the person closed the sheet without choosing) or `failed`.
///
/// iOS ends an app that asks without `NSHealthShareUsageDescription`, and
/// refuses one without the HealthKit entitlement. The generator writes both
/// only for an app whose angular.json sets `permissions.health`, so it keeps
/// this file only then, and LynxViewController registers the class by its
/// Objective-C name instead of naming it.
@objc(AngularLynxHealthModule)
final class HealthModule: NSObject, LynxContextModule {
  static var name: String { "AngularLynxHealth" }

  static var methodLookup: [String: String] {
    [
      "permission": NSStringFromSelector(#selector(permission(_:callback:))),
      "requestPermission": NSStringFromSelector(#selector(requestPermission(_:callback:))),
      "readings": NSStringFromSelector(#selector(readings(_:callback:))),
      "sleep": NSStringFromSelector(#selector(sleep(_:callback:))),
      "activityRings": NSStringFromSelector(#selector(activityRings(_:callback:))),
      "workouts": NSStringFromSelector(#selector(workouts(_:callback:))),
      "watch": NSStringFromSelector(#selector(watch(_:options:))),
      "unwatch": NSStringFromSelector(#selector(unwatch(_:))),
    ]
  }

  /// Apple says to keep one store for as long as the app reads.
  private let store = HKHealthStore()

  /// One of the runtime's watches. On the main thread only.
  private final class Watch {
    let types: Set<HKObjectType>
    let changed: () -> Void
    var samples: [HKQuery] = []
    var rings: HKQuery?
    var dayChange: NSObjectProtocol?
    var isStopped = false

    init(_ types: Set<HKObjectType>, _ changed: @escaping () -> Void) {
      self.types = types
      self.changed = changed
    }
  }

  /// The watches that wait for the person to be asked, on the main thread.
  private var unasked: [Watch] = []

  /// Who hears about changes to the data this module reads.
  private let watches: DataWatches

  // Swift can't import an optional initializer as optional, so all of Lynx's
  // are required here. Registered without a param, the module ignores it.
  override init() {
    watches = DataWatches(module: Self.name)
    super.init()
  }

  init(param: Any) {
    watches = DataWatches(module: Self.name)
    super.init()
  }

  init(lynxContext context: LynxContext) {
    watches = DataWatches(module: Self.name, context: context)
    super.init()
  }

  init(lynxContext context: LynxContext, withParam param: Any) {
    watches = DataWatches(module: Self.name, context: context)
    super.init()
  }

  /// The LynxView is going.
  func destroy() {
    watches.removeAll()
  }

  @objc func permission(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    guard let types = Self.types(for: options) else {
      callback(["permission": "unsupported"])
      return
    }
    status(of: types, or: callback) { callback(["permission": $0]) }
  }

  @objc func requestPermission(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    // Without Health data, or any of what the app named, there's nothing to
    // ask about, which is an answer here and an error only to a read.
    guard HKHealthStore.isHealthDataAvailable(), let types = Self.types(for: options) else {
      callback(["permission": "unsupported"])
      return
    }
    ask(for: types, or: callback) {
      self.status(of: types, or: callback) { callback(["permission": $0]) }
    }
  }

  @objc func readings(_ options: [String: Any], callback: @escaping LynxCallbackBlock) {
    // The runtime only passes on names it knows, so one that isn't here is a
    // metric this version of iOS doesn't have.
    guard
      let name = options["metric"] as? String, let metric = Self.metrics[name],
      let type = HKObjectType.quantityType(forIdentifier: metric.type)
    else {
      callback(Self.failure("unavailable", "This version of iOS has no such data."))
      return
    }
    guard let (start, end) = Self.range(from: options) else {
      callback(Self.failure("failed", "The range needs a start and an end."))
      return
    }
    let hourly = options["every"] as? String == "hour"
    ask(for: [type], or: callback) {
      let adds = type.aggregationStyle == .cumulative
      let query = HKStatisticsCollectionQuery(
        quantityType: type,
        quantitySamplePredicate: HKQuery.predicateForSamples(withStart: start, end: end),
        // HealthKit raises an exception for a total of a metric that doesn't
        // add up, or an average of one that does.
        options: adds ? .cumulativeSum : [.discreteAverage, .discreteMin, .discreteMax],
        // Hours and days start on the person's clock.
        anchorDate: Calendar.current.startOfDay(for: start),
        intervalComponents: hourly ? DateComponents(hour: 1) : DateComponents(day: 1))
      query.initialResultsHandler = { _, collection, error in
        guard let collection else {
          callback(Self.failure(for: error))
          return
        }
        var readings: [[String: Any]] = []
        collection.enumerateStatistics(from: start, to: end) { statistics, _ in
          // It includes the one that starts just as the range ends.
          guard
            statistics.startDate < end,
            let quantity = adds ? statistics.sumQuantity() : statistics.averageQuantity()
          else { return }
          var reading: [String: Any] = [
            "start": Self.milliseconds(statistics.startDate),
            "end": Self.milliseconds(statistics.endDate),
            "value": quantity.doubleValue(for: metric.unit),
          ]
          if let least = statistics.minimumQuantity() {
            reading["min"] = least.doubleValue(for: metric.unit)
          }
          if let most = statistics.maximumQuantity() {
            reading["max"] = most.doubleValue(for: metric.unit)
          }
          readings.append(reading)
        }
        callback(["readings": readings])
      }
      self.store.execute(query)
    }
  }

  @objc func sleep(_ range: [String: Any], callback: @escaping LynxCallbackBlock) {
    guard
      let type = HKObjectType.categoryType(forIdentifier: .sleepAnalysis),
      let (start, end) = Self.range(from: range)
    else {
      callback(Self.failure("failed", "The range needs a start and an end."))
      return
    }
    ask(for: [type], or: callback) {
      let query = HKSampleQuery(
        sampleType: type,
        predicate: HKQuery.predicateForSamples(withStart: start, end: end),
        limit: HKObjectQueryNoLimit,
        sortDescriptors: [NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: true)]
      ) { _, samples, error in
        guard let samples else {
          callback(Self.failure(for: error))
          return
        }
        let stages = Self.after(start, samples).compactMap { sample -> [String: Any]? in
          guard
            let sample = sample as? HKCategorySample, let stage = Self.stages[sample.value]
          else { return nil }
          return [
            "start": Self.milliseconds(sample.startDate),
            "end": Self.milliseconds(sample.endDate),
            "stage": stage,
            "source": sample.sourceRevision.source.name,
          ]
        }
        callback(["stages": stages])
      }
      self.store.execute(query)
    }
  }

  @objc func activityRings(_ range: [String: Any], callback: @escaping LynxCallbackBlock) {
    guard let (start, end) = Self.range(from: range) else {
      callback(Self.failure("failed", "The range needs a start and an end."))
      return
    }
    ask(for: [HKObjectType.activitySummaryType()], or: callback) {
      // HealthKit keeps the rings by day, and needs each day's calendar. The
      // range's end isn't in it, so neither is a day that starts then.
      let calendar = Calendar(identifier: .gregorian)
      let day = { (date: Date) -> DateComponents in
        var day = calendar.dateComponents([.era, .year, .month, .day], from: date)
        day.calendar = calendar
        return day
      }
      let last = max(start, end.addingTimeInterval(-0.001))
      let query = HKActivitySummaryQuery(
        predicate: HKQuery.predicate(
          forActivitySummariesBetweenStart: day(start), end: day(last))
      ) { _, summaries, error in
        guard let summaries else {
          callback(Self.failure(for: error))
          return
        }
        // An empty range has no day in it, but HealthKit takes whole days, so
        // it finds the one the range is in. It's asked all the same: it's what
        // says that the phone is locked.
        guard start < end else {
          callback(["rings": [Any]()])
          return
        }
        let rings = summaries.compactMap { summary -> [String: Any]? in
          guard let date = calendar.date(from: summary.dateComponents(for: calendar)) else {
            return nil
          }
          return Self.rings(of: summary, on: date)
        }
        callback(["rings": rings])
      }
      self.store.execute(query)
    }
  }

  @objc func workouts(_ range: [String: Any], callback: @escaping LynxCallbackBlock) {
    guard let (start, end) = Self.range(from: range) else {
      callback(Self.failure("failed", "The range needs a start and an end."))
      return
    }
    ask(for: [HKObjectType.workoutType()], or: callback) {
      let query = HKSampleQuery(
        sampleType: .workoutType(),
        predicate: HKQuery.predicateForSamples(withStart: start, end: end),
        limit: HKObjectQueryNoLimit,
        sortDescriptors: [NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: true)]
      ) { _, samples, error in
        guard let samples else {
          callback(Self.failure(for: error))
          return
        }
        let workouts = Self.after(start, samples).compactMap { $0 as? HKWorkout }
        callback(["workouts": workouts.map(Self.answer(for:))])
      }
      self.store.execute(query)
    }
  }

  /// Those of `samples` that go on past `start`. HealthKit's predicate for a
  /// range also takes one that ends just as it starts, such as a workout that
  /// ended at midnight, which belongs to the day before.
  private static func after(_ start: Date, _ samples: [HKSample]) -> [HKSample] {
    samples.filter { $0.endDate > start }
  }

  private static func answer(for workout: HKWorkout) -> [String: Any] {
    var answer: [String: Any] = [
      "start": milliseconds(workout.startDate),
      "end": milliseconds(workout.endDate),
      "activity": activities[workout.workoutActivityType.rawValue] ?? "other",
      "duration": workout.duration,
      "source": workout.sourceRevision.source.name,
    ]
    // The workout's own totals, which come with the workout. Its statistics
    // are iOS 16's, and one for each kind of distance.
    if let energy = workout.totalEnergyBurned {
      answer["energy"] = energy.doubleValue(for: .kilocalorie())
    }
    if let distance = workout.totalDistance {
      answer["distance"] = distance.doubleValue(for: .meter())
    }
    return answer
  }

  @objc func watch(_ id: Double, options: [String: Any]) {
    let types = Set((options["data"] as? [String] ?? []).compactMap(Self.type(named:)))
    watches.add(id) { changed in
      let watch = Watch(types, changed)
      self.startOnceAsked(watch)
      return { self.stop(watch) }
    }
  }

  @objc func unwatch(_ id: Double) {
    watches.remove(id)
  }

  /// Starts `watch` once the person has been asked about all its types, now
  /// or after a later request: HealthKit observes nothing they haven't been
  /// asked about. It never asks.
  private func startOnceAsked(_ watch: Watch) {
    guard !watch.types.isEmpty, HKHealthStore.isHealthDataAvailable() else { return }
    store.getRequestStatusForAuthorization(toShare: [], read: watch.types) { status, _ in
      DispatchQueue.main.async {
        guard !watch.isStopped else { return }
        if status == .unnecessary {
          self.start(watch)
        } else {
          self.unasked.append(watch)
        }
      }
    }
  }

  private func start(_ watch: Watch) {
    watch.samples = watch.types.compactMap { $0 as? HKSampleType }
      .map { Self.observer(of: $0, watch.changed) }
    watch.samples.forEach(store.execute)
    guard watch.types.contains(HKObjectType.activitySummaryType()) else { return }
    watchTodaysRings(for: watch)
    // Their query is for one day, so the next day needs its own.
    watch.dayChange = NotificationCenter.default.addObserver(
      forName: .NSCalendarDayChanged, object: nil, queue: .main
    ) { [weak self, weak watch] _ in
      guard let self, let watch, !watch.isStopped else { return }
      self.watchTodaysRings(for: watch)
    }
  }

  private func stop(_ watch: Watch) {
    watch.isStopped = true
    unasked.removeAll { $0 === watch }
    watch.samples.forEach(store.stop)
    watch.rings.map(store.stop)
    watch.dayChange.map(NotificationCenter.default.removeObserver)
  }

  /// A query that calls `changed` each time the person's data of `type` does.
  private static func observer(of type: HKSampleType, _ changed: @escaping () -> Void) -> HKQuery {
    // HealthKit calls it once as the query starts, with nothing changed.
    var isStarted = false
    return HKObserverQuery(sampleType: type, predicate: nil) { _, done, error in
      if error == nil {
        if isStarted { changed() }
        isStarted = true
      }
      done()
    }
  }

  /// Has `watch` hear about today's rings, the ones that move, in place of
  /// those it heard about before. The rings aren't samples, and have a query
  /// of their own for changes.
  private func watchTodaysRings(for watch: Watch) {
    watch.rings.map(store.stop)
    let calendar = Calendar(identifier: .gregorian)
    var today = calendar.dateComponents([.era, .year, .month, .day], from: Date())
    today.calendar = calendar
    let query = HKActivitySummaryQuery(
      predicate: HKQuery.predicateForActivitySummary(with: today)) { _, _, _ in }
    let changed = watch.changed
    query.updateHandler = { _, _, error in
      if error == nil { changed() }
    }
    watch.rings = query
    store.execute(query)
  }

  /// Calls `done` once iOS has asked the person about `types`, which it does
  /// only for those they haven't answered about, or calls back with what
  /// stopped it.
  private func ask(
    for types: Set<HKObjectType>, or callback: @escaping LynxCallbackBlock,
    _ done: @escaping () -> Void
  ) {
    guard HKHealthStore.isHealthDataAvailable() else {
      callback(Self.failure("unavailable", "This device has no Health data."))
      return
    }
    // The sheet is a view, so it's asked for on the main thread.
    DispatchQueue.main.async {
      self.store.requestAuthorization(toShare: nil, read: types) { asked, error in
        // `asked` says that the sheet closed or wasn't needed, not what the
        // person chose.
        guard asked else {
          callback(Self.failure(for: error))
          return
        }
        DispatchQueue.main.async {
          let waiting = self.unasked
          self.unasked = []
          waiting.forEach(self.startOnceAsked)
        }
        done()
      }
    }
  }

  /// Calls `done` with whether iOS would still ask about any of `types`, or
  /// calls back with why it can't say.
  private func status(
    of types: Set<HKObjectType>, or callback: @escaping LynxCallbackBlock,
    _ done: @escaping (String) -> Void
  ) {
    guard HKHealthStore.isHealthDataAvailable() else {
      done("unsupported")
      return
    }
    store.getRequestStatusForAuthorization(toShare: [], read: types) { status, error in
      switch status {
      case .shouldRequest: done("undetermined")
      case .unnecessary: done("asked")
      default: callback(Self.failure(for: error))
      }
    }
  }

  /// Those of the types `{ data }` names that the phone has, or nil without
  /// one: HealthKit raises an exception for an empty set.
  private static func types(for options: [String: Any]) -> Set<HKObjectType>? {
    let names = options["data"] as? [String] ?? []
    let types = Set(names.compactMap(type(named:)))
    return types.isEmpty ? nil : types
  }

  private static func type(named name: String) -> HKObjectType? {
    switch name {
    case "sleep": return HKObjectType.categoryType(forIdentifier: .sleepAnalysis)
    case "activityRings": return HKObjectType.activitySummaryType()
    case "workouts": return HKObjectType.workoutType()
    default:
      return metrics[name].flatMap { HKObjectType.quantityType(forIdentifier: $0.type) }
    }
  }

  /// Each metric LynxHealth names, and the unit it promises.
  private static let metrics: [String: (type: HKQuantityTypeIdentifier, unit: HKUnit)] = {
    let perMinute = HKUnit.count().unitDivided(by: .minute())
    var metrics: [String: (type: HKQuantityTypeIdentifier, unit: HKUnit)] = [
      "steps": (.stepCount, .count()),
      "distance": (.distanceWalkingRunning, .meter()),
      "flightsClimbed": (.flightsClimbed, .count()),
      "activeEnergy": (.activeEnergyBurned, .kilocalorie()),
      "exerciseTime": (.appleExerciseTime, .minute()),
      "standTime": (.appleStandTime, .minute()),
      "heartRate": (.heartRate, perMinute),
      "restingHeartRate": (.restingHeartRate, perMinute),
      "heartRateVariability": (.heartRateVariabilitySDNN, .secondUnit(with: .milli)),
      "weight": (.bodyMass, .gramUnit(with: .kilo)),
      "water": (.dietaryWater, .literUnit(with: .milli)),
    ]
    if #available(iOS 17.0, *) {
      metrics["timeInDaylight"] = (.timeInDaylight, .minute())
    }
    return metrics
  }()

  /// HealthKit's sleep values, by number: iOS 16 added the stages, and
  /// renamed the value for sleep without one.
  private static let stages: [Int: String] = [
    0: "inBed", 1: "asleep", 2: "awake", 3: "core", 4: "deep", 5: "rem",
  ]

  /// HealthKit's workout types, by number, since later versions of iOS added
  /// some and renamed others.
  private static let activities: [UInt: String] = [
    1: "americanFootball", 2: "archery", 3: "australianFootball", 4: "badminton", 5: "baseball",
    6: "basketball", 7: "bowling", 8: "boxing", 9: "climbing", 10: "cricket", 11: "crossTraining",
    12: "curling", 13: "cycling", 14: "dance", 15: "danceInspiredTraining", 16: "elliptical",
    17: "equestrianSports", 18: "fencing", 19: "fishing", 20: "functionalStrengthTraining",
    21: "golf", 22: "gymnastics", 23: "handball", 24: "hiking", 25: "hockey", 26: "hunting",
    27: "lacrosse", 28: "martialArts", 29: "mindAndBody", 30: "mixedMetabolicCardioTraining",
    31: "paddleSports", 32: "play", 33: "preparationAndRecovery", 34: "racquetball", 35: "rowing",
    36: "rugby", 37: "running", 38: "sailing", 39: "skatingSports", 40: "snowSports",
    41: "soccer", 42: "softball", 43: "squash", 44: "stairClimbing", 45: "surfingSports",
    46: "swimming", 47: "tableTennis", 48: "tennis", 49: "trackAndField",
    50: "traditionalStrengthTraining", 51: "volleyball", 52: "walking", 53: "waterFitness",
    54: "waterPolo", 55: "waterSports", 56: "wrestling", 57: "yoga", 58: "barre",
    59: "coreTraining", 60: "crossCountrySkiing", 61: "downhillSkiing", 62: "flexibility",
    63: "highIntensityIntervalTraining", 64: "jumpRope", 65: "kickboxing", 66: "pilates",
    67: "snowboarding", 68: "stairs", 69: "stepTraining", 70: "wheelchairWalkPace",
    71: "wheelchairRunPace", 72: "taiChi", 73: "mixedCardio", 74: "handCycling", 75: "discSports",
    76: "fitnessGaming", 77: "cardioDance", 78: "socialDance", 79: "pickleball", 80: "cooldown",
    82: "swimBikeRun", 83: "transition", 84: "underwaterDiving",
  ]

  private static func rings(of summary: HKActivitySummary, on date: Date) -> [String: Any] {
    // Someone who measures their Move ring in minutes, as a child's Watch
    // does, has no goal in calories.
    let timed = summary.activityMoveMode == .appleMoveTime
    let exerciseGoal: HKQuantity?
    let standGoal: HKQuantity?
    if #available(iOS 16.0, *) {
      exerciseGoal = summary.exerciseTimeGoal
      standGoal = summary.standHoursGoal
    } else {
      exerciseGoal = summary.appleExerciseTimeGoal
      standGoal = summary.appleStandHoursGoal
    }
    return [
      "date": milliseconds(date),
      "move": [
        "value": timed
          ? summary.appleMoveTime.doubleValue(for: .minute())
          : summary.activeEnergyBurned.doubleValue(for: .kilocalorie()),
        "goal": timed
          ? summary.appleMoveTimeGoal.doubleValue(for: .minute())
          : summary.activeEnergyBurnedGoal.doubleValue(for: .kilocalorie()),
        "unit": timed ? "minutes" : "kilocalories",
      ] as [String: Any],
      "exercise": [
        "value": summary.appleExerciseTime.doubleValue(for: .minute()),
        "goal": exerciseGoal?.doubleValue(for: .minute()) ?? 0,
      ],
      "stand": [
        "value": summary.appleStandHours.doubleValue(for: .count()),
        "goal": standGoal?.doubleValue(for: .count()) ?? 0,
      ],
    ]
  }

  private static func range(from options: [String: Any]) -> (Date, Date)? {
    guard
      let start = (options["start"] as? NSNumber)?.doubleValue,
      let end = (options["end"] as? NSNumber)?.doubleValue,
      start <= end
    else { return nil }
    return (Date(timeIntervalSince1970: start / 1000), Date(timeIntervalSince1970: end / 1000))
  }

  private static func milliseconds(_ date: Date) -> Double {
    (date.timeIntervalSince1970 * 1000).rounded()
  }

  private static func failure(_ code: String, _ message: String) -> [String: Any] {
    ["error": code, "message": message]
  }

  private static func failure(for error: Error?) -> [String: Any] {
    guard let error else { return failure("failed", "HealthKit didn't say why.") }
    let code: String
    switch (error as? HKError)?.code {
    case .errorDatabaseInaccessible: code = "locked"
    case .errorHealthDataUnavailable, .errorHealthDataRestricted: code = "unavailable"
    case .errorUserCanceled, .errorAuthorizationNotDetermined, .errorAuthorizationDenied:
      code = "permission-denied"
    default: code = "failed"
    }
    return failure(code, error.localizedDescription)
  }
}
