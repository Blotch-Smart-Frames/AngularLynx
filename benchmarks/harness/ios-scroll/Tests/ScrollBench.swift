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
///   (benchmarks/SPEC.md, "Busy Pokédex"); none for the plain Pokédex
/// - `BENCH_BLANK`: the probe's token for measuring how much of the list is
///   blank, handed to the app's environment too (BenchProbe.m, "Blank")
/// - `BENCH_SCROLL_CHECK`: 1 to launch the app with it, so the probe
///   signposts a UIScrollView's scrolling as Flutter's app signposts its own,
///   and each swipe is measured both ways (`ios_scroll.py --check`)
final class ScrollBench: XCTestCase {
  func testScroll() throws {
    let environment = ProcessInfo.processInfo.environment
    let bundleID = try XCTUnwrap(environment["BENCH_BUNDLE_ID"], "BENCH_BUNDLE_ID isn't set")
    let swipes = Int(environment["BENCH_SWIPES"] ?? "") ?? 10
    let settle = Double(environment["BENCH_SETTLE"] ?? "") ?? 3

    // The run's conditions, read on the phone, for the CSV. ios_scroll.py
    // picks this line out of xcodebuild's output.
    UIDevice.current.isBatteryMonitoringEnabled = true
    let thermal: String
    switch ProcessInfo.processInfo.thermalState {
    case .nominal: thermal = "Nominal"
    case .fair: thermal = "Fair"
    case .serious: thermal = "Serious"
    case .critical: thermal = "Critical"
    @unknown default: thermal = "Unknown"
    }
    print("BENCH_CONDITIONS thermal=\(thermal)")

    let app = XCUIApplication(bundleIdentifier: bundleID)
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

    let options = XCTMeasureOptions()
    // XCTest runs the block once more than this, first, and leaves that run
    // out of the results: so the app is swiped swipes + 1 times, and the
    // first swipe after the launch isn't measured.
    options.iterationCount = swipes
    // Each iteration's window is the swipe and the scroll it throws, until
    // the list comes to rest, and nothing else.
    options.invocationOptions = [.manuallyStop]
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
      // Always up, never back: each swipe brings rows the app hasn't shown
      // yet, so the framework builds them (and fetches their details) while
      // the list moves, which is the work a scroll benchmark is for. The
      // list holds 300 Pokémon, more than ten swipes reach.
      app.swipeUp(velocity: .fast)
      // swipeUp returns when the finger lifts, and the list moves on: the
      // drag and the deceleration measure about 2.5 s together, in every app
      // so far. Four seconds leaves room for a slower one.
      Thread.sleep(forTimeInterval: 4)
      stopMeasuring()
    }
    attachScreenshot(named: "after")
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
    for _ in 0..<swipes {
      // As testScroll swipes: up, fast, and 4 s for the list to come to rest.
      app.swipeUp(velocity: .fast)
      RunLoop.current.run(until: Date().addingTimeInterval(4))
    }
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
