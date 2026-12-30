package com.angularlynx.bench.ionic;

import androidx.webkit.WebViewCompat;
import com.angularlynx.bench.BenchProbe;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Collections;
import org.json.JSONObject;

// The reference app's app-startup-module (launchperf-poke-rn), as a Capacitor plugin local to the
// app, registered by MainActivity. The marks come from the benchmark's probe
// (benchmarks/harness/probe/BenchProbe.java, linked in beside this package), as in every app.
@CapacitorPlugin(name = "AppStartup")
public class AppStartupPlugin extends Plugin {

    // The benchmark screen the launch asked for, such as `mount?kind=view&count=1500`. A plugin
    // call would answer only after Angular's router had picked its first screen, so the screen goes
    // into the page as a global instead, by a script that runs before the page's own
    // (src/app/data/config.ts reads it), as on iOS. Capacitor loads its plugins before the page.
    @Override
    public void load() {
        String screen = BenchProbe.screen();
        if (screen.isEmpty()) return;
        WebViewCompat.addDocumentStartJavaScript(
            getBridge().getWebView(),
            "window.__BENCH_LAUNCH_SCREEN__ = " + JSONObject.quote(screen) + ";",
            Collections.singleton("*")
        );
    }

    // RETURN_NONE: the web view posts the call and doesn't wait for an answer.
    @PluginMethod(returnType = PluginMethod.RETURN_NONE)
    public void reportFullyDrawn(PluginCall call) {
        BenchProbe.fullyDrawn();
    }

    @PluginMethod(returnType = PluginMethod.RETURN_NONE)
    public void reportMountStart(PluginCall call) {
        BenchProbe.mark("MountStart");
    }

    @PluginMethod(returnType = PluginMethod.RETURN_NONE)
    public void reportMountEnd(PluginCall call) {
        BenchProbe.mark("MountEnd");
    }
}
