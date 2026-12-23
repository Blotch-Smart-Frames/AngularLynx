import UIKit
import XCTest

/// One run of the scroll benchmark: launches an installed benchmark app,
/// waits for its list, then swipes up through it, measuring each swipe with
/// Apple's own scroll metric (frames, hitches), or the same metric over the
/// app's own scroll signpost for an app whose list isn't a UIScrollView, and
/// the app's CPU and memory.
///
/// `ios_scroll.py` runs it once per launch, alternating apps, and reads the
/// metrics from the result bundle. It takes its settings from the
/// environment, which xcodebuild hands the runner with the `TEST_RUNNER_`
/// prefix dropped:
///
/// - `BENCH_BUNDLE_ID`: the app to drive (required)
/// - `BENCH_SWIPES`: how many swipes to measure (default 10)
/// - `BENCH_SETTLE`: seconds to wait after the launch (default 3)
/// - `BENCH_SCREEN`: the benchmark screen the app opens on, handed to its
///   environment, such as `pokedex?busy=100` for the busy Pokédex
///   (benchmarks/SPEC.md, "Busy Pokédex"); none for the plain Pokédex. On a
///   busy screen, XCTest doesn't wait for the app to idle (skipIdleWaits)
/// - `BENCH_BLANK`: the probe's token for measuring how much of the list is
///   blank, handed to the app's environment too (BenchProbe.m, "Blank")
/// - `BENCH_COOL`: seconds to wait, before the app opens, for the phone to
///   cool to its nominal thermal state (default 0, no check). The run then
///   also ends, with its app, as soon as the phone gets hot (tooHot)
/// - `BENCH_REST`: seconds to wait first however cool the phone is (default
///   0; needs `BENCH_COOL`): a rest after a busy run. It's the runner that
///   waits, not the Mac, since a phone left alone locks itself
/// - `BENCH_SCROLL_CHECK`: 1 to launch the app with it, so the probe
///   signposts a UIScrollView's scrolling as Flutter's app signposts its own,
///   and each swipe is measured both ways (`ios_scroll.py --check`)
final class ScrollBench: XCTestCase {
  func testScroll() throws {
    let environment = ProcessInfo.processInfo.environment
    let bundleID = try XCTUnwrap(environment["BENCH_BUNDLE_ID"], "BENCH_BUNDLE_ID isn't set")
    let swipes = Int(environment["BENCH_SWIPES"] ?? "") ?? 10
    let settle = Double(environment["BENCH_SETTLE"] ?? "") ?? 3

    // Before the app opens: a busy app is what heats the phone.
    let cool = Double(environment["BENCH_COOL"] ?? "") ?? 0
    let rest = Double(environment["BENCH_REST"] ?? "") ?? 0
    if cool > 0 { try Self.waitToCool(for: cool, after: rest) }

    // The run's conditions, read on the phone, for the CSV. ios_scroll.py
    // picks this line out of xcodebuild's output.
    UIDevice.current.isBatteryMonitoringEnabled = true
    let thermal = Self.thermalState()
    // swiped=screen says what the swipes below go to (swipeTarget), for the
    // CSV's column: a run from before that swiped the app, and its CPU time
    // and memory count XCTest's own reads of the app (issue #1644).
    print("BENCH_CONDITIONS thermal=\(thermal) swiped=screen")

    let app = XCUIApplication(bundleIdentifier: bundleID)
    let busy = try Self.isBusy(screen: environment["BENCH_SCREEN"])
    if busy { try Self.skipIdleWaits(for: bundleID) }
    // What the app reads at launch, which only the runner's own environment
    // can carry to it: the screen, and the probe's blank measurement and
    // scroll check. Kept for the launch after the local network prompt too.
    for key in ["BENCH_SCREEN", "BENCH_BLANK"] {
      if let value = environment[key], !value.isEmpty { app.launchEnvironment[key] = value }
    }
    if environment["BENCH_SCROLL_CHECK"] == "1" {
      app.launchEnvironment["BENCH_SCROLL_CHECK"] = "1"
    }
    // launch() ends the app if it's running, so every run starts from a new
    // process, as the launch benchmark's do.
    app.launch()
    // A newly installed app asks for local network access the first time it
    // reaches the fixture server, and its first requests fail behind the
    // prompt. ios_scroll.py reinstalls the apps as it alternates them (the
    // phone has room for one beside this runner), so allow it and start over.
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let allow = springboard.alerts.buttons["Allow"]
    if allow.waitForExistence(timeout: 3) {
      allow.tap()
      app.terminate()
      app.launch()
    }
    // Long enough for the first page and its rows' details on every app
    // (each is fully drawn in under 300 ms on the phone); the swipes then
    // measure scrolling, not the launch.
    Thread.sleep(forTimeInterval: settle)
    attachScreenshot(named: "before")
    // What the swipes go to: the screen, never the app's element, whose
    // lookup the app would answer inside the measured window (swipeTarget).
    let swiped = try Self.swipeTarget(springboard)

    let options = XCTMeasureOptions()
    // XCTest runs the block once more than this, first, and leaves that run
    // out of the results: so the app is swiped swipes + 1 times, and the
    // first swipe after the launch isn't measured.
    options.iterationCount = swipes
    // Each iteration's window is the swipe and the scroll it throws, until
    // the list comes to rest, and nothing else.
    options.invocationOptions = [.manuallyStop]
    var stopped = false
    measure(
      metrics: [
        // UIKit's own signposts for a scroll view's drag and deceleration:
        // the frames it drew and the hitches (frames late to the screen).
        // Every app but Flutter scrolls a UIScrollView: React Native's
        // FlatList and Lynx's <list> alike.
        XCTOSSignpostMetric.scrollingAndDecelerationMetric,
        // The same span, signposted by an app whose list isn't a
        // UIScrollView: Flutter's draws itself in one FlutterView, so UIKit
        // never signposts it. The app begins an animation interval as the
        // drag starts and ends it when the list is at rest, and iOS counts
        // its frames and hitches as it does for UIKit's interval
        // (benchmarks/SPEC.md, "Scrolling"). An app emits one or the other,
        // so each swipe has one of the two metrics, unless the probe's check
        // is on (BENCH_SCROLL_CHECK), when a UIScrollView app emits both.
        XCTOSSignpostMetric(subsystem: "com.angularlynx.bench", category: "Scroll", name: "Scroll"),
        XCTCPUMetric(application: app),
        XCTMemoryMetric(application: app),
      ],
      options: options
    ) {
      if stopped {
        stopMeasuring()
        return
      }
      // Always up, never back: each swipe brings rows the app hasn't shown
      // yet, so the framework builds them (and fetches their details) while
      // the list moves, which is the work a scroll benchmark is for. The
      // list holds 300 Pokémon, more than ten swipes reach.
      // The swipe goes to the screen, not the app, so XCTest doesn't check
      // that nothing covers the app: the run fails instead of measuring a
      // swipe that went elsewhere (inTheWay).
      // The run loop first: XCTest learns of the app's state there, so after
      // a Thread.sleep `app.state` could still say it's in front (Tapper's
      // wait).
      RunLoop.current.run(until: Date().addingTimeInterval(0.1))
      if let reason = Self.inTheWay(of: app, springboard: springboard) {
        XCTFail("\(bundleID) can't take the swipe: \(reason)")
      } else {
        swiped.swipeUp(velocity: .fast)
      }
      // swipeUp returns when the finger lifts, and the list moves on: the
      // drag and the deceleration measure about 2.5 s together, in every app
      // so far. Four seconds leaves room for a slower one. A busy screen gets
      // 8 s, in every app: Flutter's busy thread takes in one of the
      // swipe's touches between two slices, so its drag went on for about
      // 2 s after the finger lifted, and the list came to rest 4.5-5.5 s
      // after the swipe on the Simulator, past a 4 s window, which XCTest
      // then measured none of (issue #1639). It waits on the run loop, so
      // the next swipe's inTheWay sees the app's state as it is.
      RunLoop.current.run(until: Date().addingTimeInterval(busy ? 8 : 4))
      stopMeasuring()
      // Closed at once, not after the last swipe: every busy second heats
      // the phone more.
      if cool > 0, Self.tooHot() {
        app.terminate()
        stopped = true
        XCTFail(Self.hotLine("during the run"))
      }
    }
    attachScreenshot(named: "after")
  }

  /// The phone's thermal state, as the CSVs name it.
  static func thermalState() -> String {
    switch ProcessInfo.processInfo.thermalState {
    case .nominal: return "Nominal"
    case .fair: return "Fair"
    case .serious: return "Serious"
    case .critical: return "Critical"
    @unknown default: return "Unknown"
    }
  }

  /// Whether iOS is slowing the phone down to cool it.
  static func tooHot() -> Bool {
    let state = ProcessInfo.processInfo.thermalState
    return state == .serious || state == .critical
  }

  /// What `ios_scroll.py` looks for in a failed run, to end the session
  /// rather than try the run again.
  static func hotLine(_ when: String) -> String {
    "BENCH_TOO_HOT the phone was \(thermalState()) \(when)"
  }

  /// Waits `rest` seconds with no app open, then until the phone is at its
  /// nominal thermal state. Fails if it's hot, or still warm `seconds` after
  /// the rest.
  static func waitToCool(for seconds: Double, after rest: Double) throws {
    let rested = Date().addingTimeInterval(rest)
    let deadline = rested.addingTimeInterval(seconds)
    while Date() < rested || ProcessInfo.processInfo.thermalState != .nominal {
      if tooHot() || Date() > deadline {
        throw NSError(
          domain: "ScrollBench", code: 1,
          userInfo: [NSLocalizedDescriptionKey: hotLine("before the run")])
      }
      Thread.sleep(forTimeInterval: 5)
    }
  }

  /// Launches a newly installed app once, unmeasured, and allows the local
  /// network prompt it asks with, then ends it: `ios_session.py` runs this
  /// after each install, so the launches it then makes itself (with
  /// `devicectl`, which can't answer a prompt) reach the fixture server, and
  /// none of them is the first after an install, which does more work.
  ///
  /// - `BENCH_BUNDLE_ID`: the app (required)
  /// - `BENCH_SETTLE`: seconds to leave it running (default 3)
  func testWarmUp() throws {
    let environment = ProcessInfo.processInfo.environment
    let bundleID = try XCTUnwrap(environment["BENCH_BUNDLE_ID"], "BENCH_BUNDLE_ID isn't set")
    let settle = Double(environment["BENCH_SETTLE"] ?? "") ?? 3
    let app = XCUIApplication(bundleIdentifier: bundleID)
    app.launch()
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let allow = springboard.alerts.buttons["Allow"]
    if allow.waitForExistence(timeout: 3) {
      allow.tap()
    }
    Thread.sleep(forTimeInterval: settle)
    app.terminate()
  }

  /// Swipes the app the way testScroll does, with no metrics, while
  /// Instruments records it (`ios_frame_check.py`, README step 9): XCTest's
  /// performance metrics and an Instruments recording can't run together.
  /// It doesn't launch the app either: `xctrace record --launch` does, so the
  /// trace has the app from its start.
  ///
  /// - `BENCH_BUNDLE_ID`: the app (required)
  /// - `BENCH_SWIPES`: how many swipes (default 3)
  /// - `BENCH_SETTLE`: seconds to wait once the app is in front (default 4)
  func testSwipe() throws {
    let environment = ProcessInfo.processInfo.environment
    let bundleID = try XCTUnwrap(environment["BENCH_BUNDLE_ID"], "BENCH_BUNDLE_ID isn't set")
    let swipes = Int(environment["BENCH_SWIPES"] ?? "") ?? 3
    let settle = Double(environment["BENCH_SETTLE"] ?? "") ?? 4
    let app = XCUIApplication(bundleIdentifier: bundleID)
    // Closed first, so the app it waits for is the one xctrace launches,
    // not one still open from before.
    if app.state != .notRunning { app.terminate() }
    // xctrace launches the app once this line is out (README step 9).
    print("BENCH_SWIPE_READY")
    let deadline = Date().addingTimeInterval(90)
    // The run loop, not Thread.sleep: XCTest learns of the app's launch on
    // the main run loop, so a blocked one would report it not running.
    while app.state != .runningForeground {
      if Date() > deadline { return XCTFail("\(bundleID) never came to the front") }
      RunLoop.current.run(until: Date().addingTimeInterval(0.01))
    }
    RunLoop.current.run(until: Date().addingTimeInterval(settle))
    // As testScroll swipes: the screen, so the trace has none of the app's
    // answers to XCTest's reads in it (swipeTarget), up, fast, and 4 s for
    // the list to come to rest.
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let swiped = try Self.swipeTarget(springboard)
    for _ in 0..<swipes {
      if let reason = Self.inTheWay(of: app, springboard: springboard) {
        return XCTFail("\(bundleID) can't take the swipe: \(reason)")
      }
      swiped.swipeUp(velocity: .fast)
      RunLoop.current.run(until: Date().addingTimeInterval(4))
    }
  }

  /// Whether the screen keeps the app's own thread busy: the busy Pokédex,
  /// `pokedex?busy=<ms>` with more than 0 ms (benchmarks/SPEC.md, "Busy
  /// Pokédex"), which every app reads as a number. It refuses a query with
  /// any percent-encoding, in a name or a value: the apps don't all decode
  /// it (NativeScript's parsePokedexBench doesn't, Flutter's does), so
  /// `busy=%31%30%30` or `b%75sy=100` would leave some apps idle and others
  /// busy, whichever way this runner read it.
  static func isBusy(screen: String?) throws -> Bool {
    guard let screen, let components = URLComponents(string: screen) else { return false }
    if let query = components.percentEncodedQuery, query.contains("%") {
      throw NSError(
        domain: "ScrollBench", code: 2,
        userInfo: [NSLocalizedDescriptionKey: "BENCH_SCREEN's query must be written plain, not \(query)"])
    }
    guard let value = components.queryItems?.last(where: { $0.name == "busy" })?.value else {
      return false
    }
    let busy = Double(value) ?? 0
    return busy.isFinite && busy > 0
  }

  /// Turns off XCTest's waits for the app to idle, for the rest of this run:
  /// the wait after its launch, and those before and after each swipe.
  ///
  /// XCTest waits for the app's main run loop to go to sleep (and its
  /// animations to end) before it sends an event and after, and once the
  /// app has launched. NativeScript runs its JavaScript on the main thread
  /// and Flutter its Dart, so their busy screens keep that thread busy with
  /// a slice always due, and the run loop never sleeps: each wait ended
  /// only at XCTest's timeout, 60 s, and a run of 11 swipes took many
  /// minutes (issue #1639). Every other app's busy thread is another one, so
  /// its waits ended as they began, and every app's busy runs are now made
  /// the same way. A plain screen's run keeps the wait after its launch; its
  /// swipes go to SpringBoard (swipeTarget), so they don't wait for the app.
  ///
  /// The swipes are XCTest's own as before: their events reach the app
  /// through the system as a finger's do, stamped as they're made, so a busy
  /// main thread delays their delivery, as it would a finger's, without
  /// changing the fling UIKit works out from their times. Without the wait
  /// after the launch, the settle time counts from the launch: every app's
  /// list is drawn well within it on the phone.
  ///
  /// XCTest asks the app's process (XCUIApplicationProcess) whether to skip
  /// each wait, `shouldSkipPreEventQuiescence` before an event and
  /// `shouldSkipPostEventQuiescence` after one and after the launch, which
  /// read its interaction options. The launch makes a new process object, so
  /// the options can't be set on it ahead: both methods are replaced to say
  /// yes for the app's process instead, and ask the original for any other
  /// (SpringBoard's, whose alert the run may tap). XCUIAutomation's own and
  /// private: fine for this runner, which only the benchmark harness runs.
  /// An XCTest without them fails the run, rather than waiting minutes.
  static func skipIdleWaits(for bundleID: String) throws {
    guard !skippingIdleWaits else { return }
    let processClass: AnyClass = try XCTUnwrap(
      NSClassFromString("XCUIApplicationProcess"), "this XCTest has no XCUIApplicationProcess")
    let bundleIDSelector = NSSelectorFromString("bundleID")
    for name in ["shouldSkipPreEventQuiescence", "shouldSkipPostEventQuiescence"] {
      let selector = NSSelectorFromString(name)
      let method = try XCTUnwrap(
        class_getInstanceMethod(processClass, selector), "this XCTest's XCUIApplicationProcess has no \(name)")
      typealias Getter = @convention(c) (AnyObject, Selector) -> Bool
      let original = unsafeBitCast(method_getImplementation(method), to: Getter.self)
      let replacement: @convention(block) (AnyObject) -> Bool = { process in
        let id = process.responds(to: bundleIDSelector) ? process.value(forKey: "bundleID") as? String : nil
        return id == bundleID || original(process, selector)
      }
      method_setImplementation(method, imp_implementationWithBlock(replacement))
    }
    skippingIdleWaits = true
  }

  private static var skippingIdleWaits = false

  /// SpringBoard, set up to take the swipes in the app's place, so XCTest
  /// never reads the app's accessibility tree on the way.
  ///
  /// Before each swipe of an element, XCTest finds it (a snapshot of the
  /// app's accessibility tree) and checks that no alert is in the way (the
  /// tree again), and the app answers both on its main thread, inside the
  /// swipe's measured window. So its CPU time counted the harness's work,
  /// more of it the bigger the app's tree: on the Simulator, NativeScript's
  /// went from about 2.8 s a swipe to 0.2 s without them (and with a window
  /// about 2 s shorter, as XCTest no longer waits for the app to idle after
  /// the swipe), and its memory fell by more than half (issue #1644). On Flutter's busy screen the
  /// two took 5-10 s a swipe on the Simulator, and NativeScript's up to 3 s:
  /// their busy thread is the main thread. SpringBoard answers from its own
  /// process, which isn't measured, its frame is the screen, as the app's
  /// is, so swipeUp makes the same swipe there, and
  /// its events reach the app on top, as the tapper's taps do
  /// (harness/tapper). The check for an alert is skipped too
  /// (`setDoesNotHandleUIInterruptions:`, XCUIApplication's own and
  /// private): it reads the app in front's tree whichever element is
  /// swiped. testScroll checks SpringBoard for an alert or banner before
  /// each swipe instead (inTheWay).
  static func swipeTarget(_ springboard: XCUIApplication) throws -> XCUIApplication {
    let selector = NSSelectorFromString("setDoesNotHandleUIInterruptions:")
    guard springboard.responds(to: selector) else {
      throw NSError(
        domain: "ScrollBench", code: 1,
        userInfo: [NSLocalizedDescriptionKey: "this XCTest's XCUIApplication has no setDoesNotHandleUIInterruptions:"])
    }
    typealias Setter = @convention(c) (AnyObject, Selector, Bool) -> Void
    unsafeBitCast(springboard.method(for: selector), to: Setter.self)(springboard, selector, true)
    return springboard
  }

  /// Why a swipe at the screen wouldn't reach the app, or nil if it would:
  /// the app has left the front, or SpringBoard shows an alert or a
  /// notification banner over it. Read from the app's state and
  /// SpringBoard's own accessibility tree, never the app's, which a busy
  /// main thread answers slowly (swipeTarget); the banner is found as the
  /// tapper finds it (harness/tapper).
  static func inTheWay(of app: XCUIApplication, springboard: XCUIApplication) -> String? {
    if app.state != .runningForeground { return "it isn't in front (state \(app.state.rawValue))" }
    if springboard.alerts.firstMatch.exists { return "an alert is showing" }
    if springboard.otherElements["NotificationShortLookView"].firstMatch.exists {
      return "a notification banner is showing"
    }
    return nil
  }

  /// A screenshot in the result bundle, to check a run by eye: the list on
  /// screen before the swipes, and how far they got.
  /// `xcrun xcresulttool export attachments` saves them.
  private func attachScreenshot(named name: String) {
    let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }
}
