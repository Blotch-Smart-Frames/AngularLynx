package dev.angularlynx.shell

import android.app.Application
import android.content.ComponentCallbacks2
import android.content.pm.ApplicationInfo
import com.facebook.drawee.backends.pipeline.Fresco
import com.lynx.service.image.LynxImageService
import com.lynx.service.log.LynxLogService
import com.lynx.tasm.LynxEnv
import com.lynx.tasm.base.LLog
import com.lynx.tasm.behavior.shadow.text.TypefaceCache
import com.lynx.tasm.service.LynxServiceCenter

/**
 * Starts Lynx once per process. Lynx requires its services and LynxEnv to be
 * set up before the first LynxView is built, and Application.onCreate is the
 * one place guaranteed to run first.
 */
class ShellApplication : Application() {
    // MainActivity has it replace a font the app adds under the same name.
    lateinit var bundledFonts: BundledFonts
        private set

    override fun onCreate() {
        super.onCreate()

        // The app's cookies, which fetch(), WebSocket handshakes, the
        // resource loaders and Fresco's downloads share (Cookies.kt): first,
        // so no request goes out without them.
        Cookies.install(this)

        // LynxImageService draws <image> through Fresco, which must be
        // initialized first. Fresco also understands asset:/// URIs natively,
        // which is how bundled images are loaded (see AssetMediaResourceFetcher).
        Fresco.initialize(this, imagePipelineConfig(this))
        LynxServiceCenter.inst().registerService(LynxImageService.getInstance())
        LynxServiceCenter.inst().registerService(LynxLogService)
        // fetch() and XMLHttpRequest, as Lynx's LynxHttpService makes them
        // but with the app's cookies (ShellHttpService.kt).
        LynxServiceCenter.inst().registerService(ShellHttpService)
        // The app's native plugins' services, after the shell's: the build
        // refuses one for an interface the shell registers above.
        AngularLynxPlugins.registerServices()

        // No global template provider or custom elements: MainActivity passes
        // its loaders to the LynxView it builds.
        LynxEnv.inst().init(this, null, null, null)

        // angular-lynx:push-notifications
        PushModule.showsItsOwn()
        // /angular-lynx:push-notifications

        // Android's own font families (`monospace`, `serif`...), which Lynx
        // doesn't find by itself (SystemFontFamilies.kt). Before the first
        // LynxView, so its first text finds them.
        TypefaceCache.addLazyProvider(SystemFontFamilies)

        // The app's own fonts, so its first screen is drawn in them
        // (BundledFonts.kt). After the system's, which win a name both have.
        bundledFonts = BundledFonts(this)
        TypefaceCache.addLazyProvider(bundledFonts)

        // Lynx's libraries are built for release, where Lynx logs at INFO: a
        // line for every touch, flush, layout, event listener and main-thread
        // module call, each a call from native code back into Java and an
        // android.util.Log write on the thread that logged it, mostly the
        // engine thread Angular runs on. A release app keeps Lynx's warnings
        // and errors, which carry the app's JavaScript errors; the debuggable
        // build `ng serve --platform android` installs keeps every line for
        // debugging. After init, which loads Lynx's native library: before
        // it, the call does nothing.
        if ((applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) == 0) {
            LLog.setMinimumLoggingLevel(LLog.WARN)
        }
    }

    // Lynx leaves it to the host app to report memory pressure. Either level
    // runs a full collection of each LynxView's main-thread JavaScript heap;
    // critical also empties Lynx's text layout cache. Leaving the screen is
    // reported too: out of sight, a collection's pause can't show, and the
    // memory it frees makes the app less likely to be ended in the background.
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        val pressure =
            if (level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL ||
                level >= ComponentCallbacks2.TRIM_MEMORY_COMPLETE
            ) {
                ShellModule.MEMORY_PRESSURE_CRITICAL
            } else {
                ShellModule.MEMORY_PRESSURE_MODERATE
            }
        LynxEnv.inst().trimMemory(pressure)
    }

    override fun onLowMemory() {
        super.onLowMemory()
        LynxEnv.inst().trimMemory(ShellModule.MEMORY_PRESSURE_CRITICAL)
    }
}
