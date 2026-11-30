package dev.angularlynx.shell

import android.content.Context
import android.util.Log
import com.lynx.tasm.TemplateBundle
import com.lynx.tasm.TemplateBundleOption
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * The app's bundle, decoded on a thread of its own while Android is still
 * starting the activity, rather than on Lynx's engine thread once the
 * LynxView asks for it.
 *
 * Loading the bundle from its URL reads it and decodes it on the engine
 * thread after MainActivity.onCreate, before the main-thread script runs.
 * Decoded here as a TemplateBundle, the LynxView renders it already decoded.
 * ShellApplication starts it as the process starts, which leaves it the time
 * Android spends binding the application and creating the activity.
 *
 * Without a context pool: Lynx can also make the main thread's PrimJS
 * context ahead (`setContextPoolSize(1)`), but on a Pixel 9 Pro Fold that
 * saved about 5 ms more and kept 3 MB more of native heap, as if the render
 * made a context of its own beside the pool's.
 *
 * Only the bundle in the APK's assets: the debuggable build loads the dev
 * server's, and decodes it as it always did.
 */
object MainBundle {
    private const val TAG = "AngularLynxShell"

    /**
     * How long take() waits for a decode that hasn't finished. Waiting is the
     * quicker way to the first frame: the decode has at most its whole time
     * left, and loading from the URL instead decodes the whole bundle again,
     * from the start, on the engine thread. On a Pixel 9 Pro Fold the decode
     * takes about 15 ms and had finished by take() in every traced launch
     * (it ran from 40-57 ms to before take() at 59-78 ms). The bound is
     * there for a decode that never ends, such as a stuck read, which would
     * otherwise hold the UI thread until Android reported it not
     * responding: well past a slow phone's decode, and far short of the
     * splash screen's 5 s timeout.
     */
    private const val WAIT_MS = 250L

    private var decoding: FutureTask<TemplateBundle?>? = null

    /**
     * Starts decoding the bundle. Called once, from ShellApplication.onCreate,
     * after LynxEnv is set up: TemplateBundle needs Lynx's native library.
     */
    fun preload(context: Context) {
        val app = context.applicationContext
        val task = FutureTask { decode(app) }
        decoding = task
        Thread(task, "AngularLynxBundle").start()
    }

    /**
     * The decoded bundle, waiting up to WAIT_MS for the decoding if it hasn't
     * finished, or null when it wasn't started, failed or took longer: then
     * MainActivity loads the bundle from its URL. Handed out once, so the process doesn't hold the
     * decoded bundle after the first render: an activity made again (after a
     * configuration change) loads the bundle as before.
     */
    fun take(): TemplateBundle? {
        val task = decoding ?: return null
        decoding = null
        return try {
            task.get(WAIT_MS, TimeUnit.MILLISECONDS)?.takeIf { it.isValid }
        } catch (_: TimeoutException) {
            Log.w(TAG, "Still decoding ${BundleAssets.MAIN_BUNDLE} after $WAIT_MS ms: loading it from its URL")
            null
        } catch (error: ExecutionException) {
            Log.w(TAG, "Couldn't decode ${BundleAssets.MAIN_BUNDLE} ahead", error.cause)
            null
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            null
        }
    }

    private fun decode(context: Context): TemplateBundle? {
        val bytes = BundleAssets.read(context, BundleAssets.MAIN_BUNDLE)
        val option = TemplateBundleOption.Builder()
            .setUrl(BundleAssets.MAIN_BUNDLE)
            .build()
        val bundle = TemplateBundle.fromTemplate(bytes, option)
        if (bundle?.isValid != true) {
            Log.w(TAG, "Couldn't decode ${BundleAssets.MAIN_BUNDLE} ahead: ${bundle?.errorMessage}")
            return null
        }
        return bundle
    }
}
