import CoreLocation
import CoreMotion
import Lynx
import UIKit

/// The native module behind the runtime's `LynxMotion`, which calls it as
/// `NativeModules.AngularLynxMotion` (from the background thread, where
/// NativeModules lives).
///
/// `addWatch(id, sensor, interval)` adds a watch of a sensor that wants a
/// sample every `interval` milliseconds, or a shake handler;
/// `removeWatch(id)` removes it; and `availability` calls back with which
/// sensors the phone has. Each sensor runs at the shortest interval any of
/// its watches asks for, and each watch has a gate of its own
/// (`MotionGates`), which spaces the samples measured after it started by
/// its own interval. The sensors
/// are `acceleration` (the accelerometer, in m/s² with gravity), `rotation`
/// (Core Motion's device motion rotation rate, in rad/s), `orientation`
/// (device motion's attitude, as a rotation matrix), `heading`
/// (`CLLocationManager`'s heading, which asks for no location permission)
/// and `shake`, which this module hears from the accelerometer itself, so a
/// shake costs the runtime one event rather than 50 samples a second.
///
/// The samples go to the runtime in the `angularLynxMotion` global event,
/// one object with a flat array of numbers for each sensor that sampled,
/// each sample tagged with the id of the watch it's for (see `MotionBatch`
/// in the runtime's motion.ts), at most once every 16 ms: each event is work
/// for Lynx's engine thread, where Angular runs. The sensors stop while the
/// app is in the background, and start again when it comes back.
///
/// The generator leaves this file out of an app whose angular.json doesn't
/// set `motion`, and LynxViewController registers the module by its
/// Objective-C name only when it's there, hence the `@objc` name.
@objc(AngularLynxMotionModule)
final class MotionModule: NSObject, LynxContextModule, CLLocationManagerDelegate {
  static var name: String { "AngularLynxMotion" }

  static var methodLookup: [String: String] {
    [
      "addWatch": NSStringFromSelector(#selector(addWatch(_:sensor:interval:))),
      "removeWatch": NSStringFromSelector(#selector(removeWatch(_:))),
      "availability": NSStringFromSelector(#selector(availability(_:))),
    ]
  }

  static let event = "angularLynxMotion"
  /// The least time between events, about a frame.
  private static let flushInterval = 0.016
  /// How often the accelerometer samples for shakes: the runtime's
  /// `SHAKE.intervalMs`.
  private static let shakeInterval = 0.02
  /// The longest a heading takes to reach the delegate, in seconds, past
  /// which its age is taken to come from a change of the system's time.
  private static let maxHeadingAge: TimeInterval = 1

  private weak var context: LynxContext?
  /// Everything below belongs to this queue, and the sensors' handlers run
  /// on it. Lynx calls modules on threads of its own.
  private let queue = DispatchQueue(label: "dev.angularlynx.motion")
  private lazy var handlers: OperationQueue = {
    let operations = OperationQueue()
    operations.underlyingQueue = queue
    operations.maxConcurrentOperationCount = 1
    return operations
  }()
  private let manager = CMMotionManager()
  /// Made, started and stopped on the main thread, which its delegate
  /// methods are called on.
  private var locationManager: CLLocationManager?
  /// Each watch's gate, and each shake handler's.
  private var gates = MotionGates()
  /// The timer each gate with a held sample waits on, canceled with the
  /// held sample: a watch that stops, or the app leaving, leaves no work
  /// waiting for as long as its interval.
  private var awaiting: [Int: DispatchWorkItem] = [:]
  /// The intervals the hardware runs at now, to restart it only on a change.
  private var accelerometerInterval: TimeInterval?
  private var deviceMotionInterval: TimeInterval?
  private var headingOn = false
  private var batch: [String: [Double]] = [:]
  private var flushScheduled = false
  private var lastFlush: TimeInterval = 0
  private var inBackground = false
  private var shakes = ShakeDetector()
  /// Turns the uptime Core Motion stamps its samples with into milliseconds
  /// since the epoch.
  private let clock = MotionClock()
  private var observers: [NSObjectProtocol] = []

  override init() {
    super.init()
  }

  // Swift can't import an optional initializer as optional, so Lynx's
  // initWithParam: and initWithLynxContext:WithParam: are required here.
  init(param: Any) {
    super.init()
  }

  init(lynxContext context: LynxContext) {
    self.context = context
    super.init()
    observeAppState()
  }

  init(lynxContext context: LynxContext, withParam param: Any) {
    self.context = context
    super.init()
    observeAppState()
  }

  deinit {
    observers.forEach { NotificationCenter.default.removeObserver($0) }
  }

  /// The LynxView is going: nothing should keep the sensors on for it.
  func destroy() {
    queue.async {
      self.gates = MotionGates()
      self.cancelAwaiting()
      self.apply()
    }
  }

  /// Adds a watch, or a shake handler (whose interval is ignored), with a
  /// gate of its own, and runs its sensor at the shortest interval wanted.
  @objc func addWatch(_ id: Double, sensor: String, interval: Double) {
    // The runtime's ids are whole numbers; Int() would end the app on one
    // that isn't, from anything else that calls the module.
    guard let id = Int(exactly: id) else { return }
    queue.async {
      // The runtime never gives an id twice; another caller that does
      // replaces the gate, and the old one's timer goes with it.
      self.awaiting.removeValue(forKey: id)?.cancel()
      self.gates.add(
        // At least 5 ms, as the runtime asks: Core Motion's rates top out
        // near 100 Hz on most iPhones anyway. At most the runtime's longest,
        // 2³¹−1 ms, for anything else that calls the module.
        id, sensor, interval: sensor == "shake" ? 0 : min(max(interval, 5), 2_147_483_647),
        // From now, on the samples' clock: a reading measured before, still
        // on its way here (a heading stamped on the main thread, a Core
        // Motion sample queued behind this), isn't the new watch's.
        since: self.clock.milliseconds(ProcessInfo.processInfo.systemUptime))
      self.apply()
    }
  }

  @objc func removeWatch(_ id: Double) {
    guard let id = Int(exactly: id) else { return }
    queue.async {
      self.awaiting.removeValue(forKey: id)?.cancel()
      guard let sensor = self.gates.remove(id) else { return }
      if !self.gates.watches(sensor) {
        // Samples still waiting for the next event were for the watches
        // that just stopped.
        self.batch.removeValue(forKey: sensor)
        // A shake begun for the last listener can't be finished for the next.
        if sensor == "shake" { self.shakes = ShakeDetector() }
      }
      self.apply()
    }
  }

  /// Calls back with which sensors the phone has. The Simulator has none.
  @objc func availability(_ callback: @escaping LynxCallbackBlock) {
    callback([
      "acceleration": manager.isAccelerometerAvailable,
      "rotation": manager.isGyroAvailable && manager.isDeviceMotionAvailable,
      "orientation": manager.isDeviceMotionAvailable,
      "heading": CLLocationManager.headingAvailable(),
    ])
  }

  /// Stops the sensors while the app is in the background, where Lynx
  /// pauses the runtime and nobody sees what they'd measure.
  private func observeAppState() {
    let center = NotificationCenter.default
    observers = [
      center.addObserver(
        forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil
      ) { [weak self] _ in
        self?.queue.async {
          self?.inBackground = true
          // Samples from before the app left aren't sent after it, held or
          // not, and aren't half of a shake with one after it either.
          self?.batch.removeAll()
          self?.gates.dropHeld()
          self?.cancelAwaiting()
          self?.shakes = ShakeDetector()
          self?.apply()
        }
      },
      center.addObserver(
        forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil
      ) { [weak self] _ in
        self?.queue.async {
          self?.inBackground = false
          self?.apply()
        }
      },
    ]
  }

  /// Runs each piece of hardware at the shortest interval anything asks of
  /// it, or stops it. On the queue.
  private func apply() {
    /// The interval a sensor's watches want, in seconds.
    let wanted = { (sensor: String) -> TimeInterval? in
      self.inBackground ? nil : self.gates.interval(sensor).map { $0 / 1000 }
    }

    // The accelerometer serves the acceleration and the shakes.
    var accelerometer = wanted("acceleration")
    if !inBackground, gates.watches("shake") {
      accelerometer = min(accelerometer ?? Self.shakeInterval, Self.shakeInterval)
    }
    if accelerometer != accelerometerInterval {
      manager.stopAccelerometerUpdates()
      accelerometerInterval = accelerometer
      if let interval = accelerometer, manager.isAccelerometerAvailable {
        manager.accelerometerUpdateInterval = interval
        manager.startAccelerometerUpdates(to: handlers) { [weak self] data, _ in
          if let data { self?.accelerometer(data) }
        }
      }
    }

    // Device motion, which fuses the accelerometer and the gyroscope, serves
    // the rotation rate (without the gyroscope's drift) and the attitude.
    // Its yaw counts from where the phone faced when it started, without the
    // magnetometer, as Android's game rotation vector does.
    let motion = [wanted("rotation"), wanted("orientation")].compactMap { $0 }.min()
    if let interval = motion, deviceMotionInterval != nil, manager.isDeviceMotionActive {
      // Already running: only the rate changes. A restart would take the
      // phone's heading now as the new zero of .xArbitraryZVertical, and a
      // watch of the orientation would see alpha jump when another watch
      // starts or stops.
      if interval != deviceMotionInterval {
        manager.deviceMotionUpdateInterval = interval
        deviceMotionInterval = interval
      }
    } else if motion != deviceMotionInterval {
      manager.stopDeviceMotionUpdates()
      deviceMotionInterval = motion
      if let interval = motion, manager.isDeviceMotionAvailable {
        manager.deviceMotionUpdateInterval = interval
        manager.startDeviceMotionUpdates(using: .xArbitraryZVertical, to: handlers) {
          [weak self] data, _ in
          if let data { self?.deviceMotion(data) }
        }
      }
    }

    let heading = wanted("heading") != nil
    if heading != headingOn {
      headingOn = heading
      DispatchQueue.main.async { self.setHeading(on: heading) }
    }
  }

  /// On the main thread, where CLLocationManager wants to be made and calls
  /// its delegate.
  private func setHeading(on: Bool) {
    guard CLLocationManager.headingAvailable() else { return }
    if on {
      let manager = locationManager ?? CLLocationManager()
      manager.delegate = self
      // A new heading for each degree it turns: the gates space them by each
      // watch's interval, and a phone held still reports nothing.
      manager.headingFilter = 1
      locationManager = manager
      manager.startUpdatingHeading()
    } else {
      locationManager?.stopUpdatingHeading()
    }
  }

  func locationManager(_ manager: CLLocationManager, didUpdateHeading newHeading: CLHeading) {
    // A negative accuracy means iOS has no heading at all, not one of
    // unknown accuracy.
    guard newHeading.headingAccuracy >= 0 else { return }
    // When iOS determined the heading, not when this delegate ran: the main
    // thread can be busy, and a heading from before a watch started mustn't
    // pass its gate's `since`. The timestamp is a wall-clock Date, so it's
    // taken as an age against the wall clock read now, and counted back on
    // the uptime. An age that isn't one a delivery takes, under a second,
    // means the system's time changed in between: a jump forward would stamp
    // a new heading before every watch and drop it, so the delegate's own
    // time stands in, as for one stamped in the future.
    let age = Date().timeIntervalSince(newHeading.timestamp)
    let late = (0..<Self.maxHeadingAge).contains(age) ? age : 0
    let t = clock.milliseconds(ProcessInfo.processInfo.systemUptime - late)
    let magnetic = newHeading.magneticHeading
    // Negative when iOS doesn't know: true north needs the location, which
    // the app may not have access to.
    let trueHeading = newHeading.trueHeading >= 0 ? newHeading.trueHeading : -1
    let accuracy = newHeading.headingAccuracy
    queue.async {
      // One that came as the app went to the background, before the
      // heading stopped.
      guard !self.inBackground else { return }
      self.offer("heading", [t, magnetic, trueHeading, accuracy])
    }
  }

  private func accelerometer(_ data: CMAccelerometerData) {
    // One Core Motion queued before the app went to the background and the
    // accelerometer stopped, as the heading's delegate skips.
    guard !inBackground else { return }
    let t = clock.milliseconds(data.timestamp)
    // Core Motion measures in g, and as the force on the phone: a phone
    // lying face up reads z = -1. The web and Android give the acceleration
    // in m/s² the other way round, z = 9.81, so the runtime gets the same on
    // both.
    let g = -9.80665
    let (x, y, z) = (data.acceleration.x * g, data.acceleration.y * g, data.acceleration.z * g)
    if gates.watches("acceleration") { offer("acceleration", [t, x, y, z]) }
    if gates.watches("shake"), shakes.add(t, x, y, z) {
      // For the handlers listening now: one that starts later isn't sent a
      // shake heard before it.
      for id in gates.ids("shake", at: t) { add("shake", [Double(id), t]) }
    }
  }

  private func deviceMotion(_ data: CMDeviceMotion) {
    guard !inBackground else { return }
    let t = clock.milliseconds(data.timestamp)
    if gates.watches("rotation") {
      let rate = data.rotationRate
      offer("rotation", [t, rate.x, rate.y, rate.z])
    }
    if gates.watches("orientation") {
      offer("orientation", [t] + Self.deviceToEarth(data))
    }
  }

  /// The attitude as the matrix the runtime reads: the one that turns a
  /// vector in the phone's frame into the earth's, row by row, as Android's
  /// `getRotationMatrixFromVector` makes it. Its last row is the earth's up
  /// in the phone's frame, which is gravity turned around.
  ///
  /// Apple doesn't say which way `CMRotationMatrix` turns, so the matrix is
  /// taken as it is or transposed, whichever's last row points up as gravity
  /// says it should.
  private static func deviceToEarth(_ data: CMDeviceMotion) -> [Double] {
    let m = data.attitude.rotationMatrix
    let up = (-data.gravity.x, -data.gravity.y, -data.gravity.z)
    let asIs = [m.m11, m.m12, m.m13, m.m21, m.m22, m.m23, m.m31, m.m32, m.m33]
    let transposed = [m.m11, m.m21, m.m31, m.m12, m.m22, m.m32, m.m13, m.m23, m.m33]
    let dot = { (r: [Double]) in r[6] * up.0 + r[7] * up.1 + r[8] * up.2 }
    return dot(transposed) >= dot(asIs) ? transposed : asIs
  }

  /// Hands a sample, its time first, to each watch of the sensor it's due
  /// for, and holds it for the others (see `MotionGates`).
  private func offer(_ sensor: String, _ sample: [Double]) {
    let (due, held) = gates.offer(sensor, sample, now: Self.now())
    for id in due { add(sensor, [Double(id)] + sample) }
    for id in held where awaiting[id] == nil { settle(id) }
  }

  /// Sends a gate's held sample if nothing newer has come for an interval,
  /// or waits until then, and looks again: a newer one may have replaced it.
  private func settle(_ id: Int) {
    switch gates.settle(id, now: Self.now()) {
    case .none: break
    case .wait(let ms):
      let work = DispatchWorkItem { [weak self] in
        self?.awaiting.removeValue(forKey: id)
        self?.settle(id)
      }
      awaiting[id] = work
      queue.asyncAfter(deadline: .now() + ms / 1000, execute: work)
    case .send(let sensor, let sample):
      add(sensor, [Double(id)] + sample)
    }
  }

  /// Cancels every gate's timer, when the held samples they wait for are
  /// dropped.
  private func cancelAwaiting() {
    awaiting.values.forEach { $0.cancel() }
    awaiting.removeAll()
  }

  /// Milliseconds on the uptime, the clock the timers wait on, for when a
  /// held sample came.
  private static func now() -> Double { ProcessInfo.processInfo.systemUptime * 1000 }

  /// Adds a sample to the next event, which goes at most every 16 ms.
  private func add(_ sensor: String, _ values: [Double]) {
    batch[sensor, default: []].append(contentsOf: values)
    guard !flushScheduled else { return }
    flushScheduled = true
    let wait = max(0, lastFlush + Self.flushInterval - ProcessInfo.processInfo.systemUptime)
    queue.asyncAfter(deadline: .now() + wait) { self.flush() }
  }

  private func flush() {
    flushScheduled = false
    lastFlush = ProcessInfo.processInfo.systemUptime
    guard !batch.isEmpty else { return }
    let sent = batch
    batch = [:]
    context?.sendGlobalEvent(Self.event, withParams: [sent])
  }
}

/// Each watch's gate and each shake handler's (issue #1021), so a watch's
/// samples don't depend on what else watches its sensor:
///
/// - A watch gets a sample once its own interval has passed since the last
///   it got, by the samples' times, with the runtime's rule (`due()` in
///   motion.ts): up to a quarter of the interval early, 4 ms at most, counts.
///   A watch slower than another beside it is spaced over every sample the
///   sensor sends, not over what the faster one's spacing left. The sensor
///   sends at the faster rate, so where the intervals don't divide, it gets
///   the first sample its interval lets through, by the rule above: a 40 ms
///   watch beside a 25 ms one gets one every 50 ms, and a 27 ms one takes
///   the sample at 25.
/// - A gate is made when its watch starts, and takes no sample measured
///   before then (`since`): one already in the next event isn't tagged for
///   it, and neither is one still on its way to the module.
/// - A sample that comes too soon is held. If nothing newer comes within the
///   watch's interval of it, it's sent then (`settle`), with its own time:
///   iOS reports a heading only as it turns by a degree, and the watch would
///   otherwise stay on the reading before until the phone moved again.
///
/// Kotlin's `MotionGates` in the Android shell is the same.
struct MotionGates {
  private struct Gate {
    let sensor: String
    /// Milliseconds between samples; 0 for a shake handler.
    let interval: Double
    /// When it was made, on the samples' clock.
    let since: Double
    /// The time of the last sample sent.
    var last: Double?
    /// The latest sample held back as too soon, its time first, and when it
    /// came by `now`.
    var held: (sample: [Double], at: Double)?
  }

  /// What `settle` finds for a gate.
  enum Settled: Equatable {
    /// Nothing held.
    case none
    /// Wait this many milliseconds and look again.
    case wait(Double)
    /// Send this sample of this sensor now.
    case send(String, [Double])
  }

  private var gates: [Int: Gate] = [:]

  mutating func add(_ id: Int, _ sensor: String, interval: Double, since: Double = -.infinity) {
    gates[id] = Gate(sensor: sensor, interval: interval, since: since)
  }

  /// Removes a gate, and says which sensor it was for.
  @discardableResult
  mutating func remove(_ id: Int) -> String? { gates.removeValue(forKey: id)?.sensor }

  func watches(_ sensor: String) -> Bool { gates.values.contains { $0.sensor == sensor } }

  /// The ids of the sensor's gates, oldest first: those made by `t`, the
  /// time of a sample, when it's given.
  func ids(_ sensor: String, at t: Double = .infinity) -> [Int] {
    gates.filter { $0.value.sensor == sensor && $0.value.since <= t }.keys.sorted()
  }

  /// The shortest interval the sensor's gates want, the rate to run it at.
  func interval(_ sensor: String) -> Double? {
    gates.values.filter { $0.sensor == sensor }.map(\.interval).min()
  }

  /// Offers a sample, its time first, that came at `now`, to each of the
  /// sensor's gates: the ids it's due for, oldest first, which take it as
  /// their last, and those that held it, whose `settle` sends it later.
  mutating func offer(_ sensor: String, _ sample: [Double], now: Double) -> (
    due: [Int], held: [Int]
  ) {
    var due: [Int] = []
    var held: [Int] = []
    for id in ids(sensor, at: sample[0]) {
      let gate = gates[id]!
      if let last = gate.last, sample[0] - last < gate.interval - min(4, gate.interval / 4) {
        gates[id]!.held = (sample, now)
        held.append(id)
      } else {
        gates[id]!.last = sample[0]
        gates[id]!.held = nil
        due.append(id)
      }
    }
    return (due, held)
  }

  /// What's to do at `now` with a gate's held sample: it's sent once an
  /// interval has passed since it came with nothing newer, which would have
  /// replaced it or, being due, taken its place. Sent, its time is the
  /// gate's last: the sensor was quiet for an interval after it, so the next
  /// sample is due as it comes.
  mutating func settle(_ id: Int, now: Double) -> Settled {
    guard let gate = gates[id], let held = gate.held else { return .none }
    let wait = held.at + gate.interval - now
    // A timer can fire a hair early by this clock.
    if wait > 1 { return .wait(wait) }
    gates[id]!.held = nil
    gates[id]!.last = held.sample[0]
    return .send(gate.sensor, held.sample)
  }

  /// Drops every held sample: the app left, and none is sent after.
  mutating func dropHeld() {
    for id in gates.keys { gates[id]!.held = nil }
  }
}

/// Stamps the samples in milliseconds since the epoch, as the runtime's
/// `Date.now()` counts, from the epoch time of the phone's start read once:
/// each time is counted from there, so the times only go forward, and
/// spacing and shakes go by them, even when the system's clock is changed.
///
/// Core Motion stamps a sample with the uptime (`systemUptime`, Mach's
/// absolute time), which stops while the phone sleeps. Counted from the
/// start on that clock alone, every stamp would fall behind by all the time
/// the phone has ever slept (issue #1021), and `onShake()`, which notes
/// `Date.now()` as a handler starts, would skip each shake after the phone
/// woke. So the start is read on Mach's continuous time, which counts the
/// sleep, and each stamp adds the sleep so far to the sample's uptime, as
/// Android's `elapsedRealtimeNanos()` includes it. The sleep only changes
/// while the phone sleeps, and the app is in the background then, its
/// sensors stopped, so no sample measured before a sleep is stamped after.
struct MotionClock {
  /// Seconds since the phone started, with the sleep and without it. They're
  /// parameters only so a test can put the phone to sleep.
  private let continuousTime: () -> TimeInterval
  private let uptime: () -> TimeInterval
  private let epochAtBoot: TimeInterval

  init(
    continuousTime: @escaping () -> TimeInterval = MotionClock.machContinuousTime,
    uptime: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
  ) {
    self.continuousTime = continuousTime
    self.uptime = uptime
    epochAtBoot = Date().timeIntervalSince1970 - continuousTime()
  }

  /// An uptime, seconds the phone has been awake since it started, in
  /// milliseconds since the epoch.
  func milliseconds(_ uptime: TimeInterval) -> Double {
    (epochAtBoot + slept() + uptime) * 1000
  }

  /// How long the phone has slept since it started, in seconds: the time
  /// that counts sleep less the uptime, which doesn't.
  private func slept() -> TimeInterval {
    // The uptime first, so the nanoseconds between the two reads add to the
    // sleep rather than taking it below zero.
    let awake = uptime()
    return continuousTime() - awake
  }

  /// Mach's continuous time, which goes on while the phone sleeps, in seconds.
  /// Its ticks are 1 ns on Intel and 125/3 ns on Apple silicon.
  static func machContinuousTime() -> TimeInterval {
    Double(mach_continuous_time()) * Double(timebase.numer) / Double(timebase.denom)
      / 1_000_000_000
  }

  private static let timebase: mach_timebase_info_data_t = {
    var info = mach_timebase_info_data_t()
    mach_timebase_info(&info)
    return info
  }()
}

/// Hears a shake in accelerometer samples: the runtime's `ShakeDetector`
/// (`motion/motion-math.ts`), after Square's Seismic. A sample accelerates
/// past 13 m/s², and the phone is shaking when three quarters of the samples
/// of the last half second do, over a quarter of a second or more.
private struct ShakeDetector {
  private var samples: [(t: Double, accelerating: Bool)] = []
  private var accelerating = 0
  private var quietUntil = -Double.infinity

  mutating func add(_ t: Double, _ x: Double, _ y: Double, _ z: Double) -> Bool {
    let fast = x * x + y * y + z * z > 13 * 13
    samples.append((t, fast))
    if fast { accelerating += 1 }
    while let first = samples.first, first.t < t - 500 {
      if samples.removeFirst().accelerating { accelerating -= 1 }
    }
    if t < quietUntil { return false }
    guard let first = samples.first, samples.count >= 4, t - first.t >= 250,
      accelerating * 4 >= samples.count * 3
    else { return false }
    samples.removeAll()
    accelerating = 0
    quietUntil = t + 750
    return true
  }
}
