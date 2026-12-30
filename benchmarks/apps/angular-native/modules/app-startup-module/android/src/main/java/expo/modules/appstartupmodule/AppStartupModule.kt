package expo.modules.appstartupmodule

import android.util.Log
import com.angularlynx.bench.BenchProbe
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// The marks and the screen come from the benchmark's probe
// (benchmarks/harness/probe/BenchProbe.java, linked in beside this package),
// so every benchmark app makes them with the same code.
class AppStartupModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AppStartupModule")

    // The benchmark screen the launch asked for (the
    // debug.bench.screen system property), so one build opens on every
    // screen. A constant, as on iOS: it's there before the router picks its
    // first screen.
    Constant("benchScreen") {
      BenchProbe.screen()
    }

    // Android's own fully drawn mark (logcat's `Fully drawn` line), and the
    // time of the call beside it, once the UI thread is done with the frame it
    // is on. JavaScript asks for it from requestAnimationFrame, whose callback
    // can run before that frame is laid out and drawn, and the splash screen is
    // gone by then, so Android wouldn't hold the mark back to the first frame,
    // as it does in the React Native apps. For 5,000 images on a Pixel 9 that
    // frame takes 15 s (Android's content capture goes over every view for
    // each one), and the mark could come at 1.5 s, with the screen still blank.
    Function("reportFullyDrawn") {
      val window = appContext.currentActivity?.window
      if (window == null) BenchProbe.fullyDrawn() else window.decorView.post { BenchProbe.fullyDrawn() }
    }

    // The first frame comes from `am start -W`, so there is nothing to report.
    Function("reportInitiallyDrawn") {}

    Function("reportMountStart") {
      BenchProbe.mark("MountStart")
    }

    Function("reportMountEnd") {
      BenchProbe.mark("MountEnd")
    }

    // The rows screen's steps, which only the iOS harness reads (from the probe's report).
    Function("reportBench") { report: String ->
      Log.i("LaunchPerf", "Report $report")
    }
  }
}
