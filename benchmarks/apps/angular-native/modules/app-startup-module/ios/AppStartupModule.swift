import ExpoModulesCore
import OSLog

// The reference app's module (launchperf-poke-rn), with the benchmark's mount marks added.
// The harness finds each mark by name in Instruments' Points of Interest, whatever the subsystem.
public class AppStartupModule: Module {
  private let signposter = OSSignposter(
    subsystem: Bundle.main.bundleIdentifier ?? "launchperf.angularnative",
    category: "PointsOfInterest"
  )
  private var loggedEvents = Set<String>()

  public func definition() -> ModuleDefinition {
    Name("AppStartupModule")

    // The benchmark screen this launch opens on, such as
    // `mount?kind=view&count=1500`, or "" for the Pokédex: ios_session.py
    // launches the app with BENCH_SCREEN in its environment, so one build
    // opens on every screen. A constant, so the JavaScript has it as it
    // starts, before the router picks its first screen (src/app/app.routes.ts).
    Constant("benchScreen") {
      ProcessInfo.processInfo.environment["BENCH_SCREEN"] ?? ""
    }

    Function("reportInitiallyDrawn") {
      self.logOnce(name: "TTID")
    }

    Function("reportFullyDrawn") {
      self.logOnce(name: "TTFD")
    }

    // Not once per process: the mount screen can be opened again by another deep link, and each
    // opening is its own measurement.
    Function("reportMountStart") {
      self.signposter.emitEvent("MountStart", id: self.signposter.makeSignpostID())
      AppStartupModule.benchMark("MountStart")
    }

    Function("reportMountEnd") {
      self.signposter.emitEvent("MountEnd", id: self.signposter.makeSignpostID())
    }

    // The rows screen's report of its steps' times, as JSON, for the benchmark's probe to keep
    // (harness/probe/BenchProbe.m, "Timing"): the AngularLynx app hands the same mark to its
    // shell's markEvent.
    Function("reportBench") { (report: String) in
      AppStartupModule.benchMark("Report " + report)
    }
  }

  // A launch has one first frame and one fully drawn moment; a second call (a remount, a tab
  // revisited) must not add a later mark that the harness could pick up instead.
  private func logOnce(name: String) {
    guard !loggedEvents.contains(name) else { return }
    loggedEvents.insert(name)
    let id = signposter.makeSignpostID()
    // emitEvent takes a StaticString, so each name is spelled out.
    switch name {
    case "TTID":
      signposter.emitEvent("TTID", id: id)
    case "TTFD":
      signposter.emitEvent("TTFD", id: id)
    default:
      signposter.emitEvent("Milestone", id: id)
    }
    AppStartupModule.benchMark(name)
  }

  // The benchmark's in-app timing (harness/probe/BenchProbe.m, "Timing") takes the mark's time
  // here, as the signpost is emitted.
  private static func benchMark(_ name: String) {
    NotificationCenter.default.post(name: Notification.Name("BenchMark"), object: name)
  }
}
