package com.angularlynx.bench.launchperf_flutter

import com.angularlynx.bench.BenchProbe
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/**
 * The app's one activity, and what `lib/startup.dart` needs of Android, as
 * `ios/Runner/AppDelegate.swift` gives it on iOS.
 */
class MainActivity : FlutterActivity() {
    /**
     * The benchmark screen the launch asked for (BenchProbe.java), as the
     * route Flutter starts on, which Dart can read before its first frame.
     */
    override fun getInitialRoute(): String? =
        BenchProbe.screen().ifEmpty { null }?.let { "/bench/$it" } ?: super.getInitialRoute()

    /**
     * Android's own fully drawn mark, which only the activity can make. Dart
     * logs the time of its call itself, before it sends this.
     */
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "launch_perf")
            .setMethodCallHandler { call, result ->
                if (call.method == "reportFullyDrawn") {
                    reportFullyDrawn()
                    result.success(null)
                } else {
                    result.notImplemented()
                }
            }
    }
}
