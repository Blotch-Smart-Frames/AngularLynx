import Capacitor
import UIKit
import WebKit

// Capacitor finds the plugins of npm packages by itself; a plugin in the app's own code is
// registered by the bridge's view controller, as Capacitor's docs on custom native code show.
// CapacitorView returns this instead of CAPBridgeViewController.
class ViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(AppStartupPlugin())
        handOverBenchScreen()
    }

    // The benchmark screen the launch asked for, such as `mount?kind=view&count=1500`:
    // ios_session.py launches the app with BENCH_SCREEN in its environment, so one build opens on
    // every screen. A plugin call would answer only after Angular's router had picked its first
    // screen, so the screen goes into the page as a global instead, by a script that runs before
    // the page's own (src/app/data/config.ts reads it). This runs after the web view is made and
    // before viewDidLoad loads the page into it.
    private func handOverBenchScreen() {
        guard let screen = ProcessInfo.processInfo.environment["BENCH_SCREEN"], !screen.isEmpty,
              let json = try? JSONSerialization.data(withJSONObject: screen, options: .fragmentsAllowed),
              let literal = String(data: json, encoding: .utf8)
        else { return }
        let script = WKUserScript(
            source: "window.__BENCH_LAUNCH_SCREEN__ = \(literal);",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        webView?.configuration.userContentController.addUserScript(script)
    }
}
