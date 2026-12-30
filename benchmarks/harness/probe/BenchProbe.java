package com.angularlynx.bench;

import android.app.Activity;
import android.app.Application;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.view.WindowManager;
import java.lang.ref.WeakReference;

/**
 * The benchmark's Android probe, the counterpart of BenchProbe.m: one file
 * that every benchmark app compiles, so each app's marks are made by the same
 * code (benchmarks/SPEC.md, "Marks" and "Probe").
 *
 * <p>- The screen: `adb shell setprop debug.bench.screen
 * 'mount?kind=view&count=1500'` before a launch names the screen it opens on,
 * as BENCH_SCREEN in the app's environment does on iOS, so one build opens on
 * every screen. Android gives a launched app no environment, and an extra of
 * the launch's intent comes with the activity, after NativeScript has run the
 * app's JavaScript (in Application.onCreate). Any app can read a system
 * property from its first moment, and only adb can set one named debug.*.
 * android_launch.py sets it before each launch and clears it after.
 *
 * <p>- The marks: an app whose shell doesn't log its own (every one but the
 * Lynx apps, whose ShellModule.kt logs the same lines under its own tag) calls
 * mark("MountStart") and fullyDrawn(). logcat's own `Fully drawn` line gives a
 * time from the launch's start and no time for a call made before the first
 * frame, so each mark also logs the device's monotonic clock as the app calls,
 * which android_launch.py subtracts for mount_ms.
 *
 * <p>- The screen stays on while an app is open, as a video player keeps it:
 * a session launches apps for longer than a phone waits before it locks, and
 * launching one with adb doesn't count as somebody using it. Every app does
 * the same, so it favors none.
 *
 * <p>It's a ContentProvider because Android creates an app's providers before
 * its Application and its activities, and merges them in from a manifest: the
 * probe needs no call from the app's own code to start, and is there before
 * the first activity. It holds no data.
 */
public final class BenchProbe extends ContentProvider implements Application.ActivityLifecycleCallbacks {
    private static final String TAG = "LaunchPerf";
    private static final String SCREEN = "debug.bench.screen";

    private static final String screen = property(SCREEN);

    // Written on the main thread, and read on the app's own (React Native's
    // modules call in from the JavaScript thread).
    private static volatile WeakReference<Activity> current = new WeakReference<>(null);
    private static boolean fullyDrawn;

    /** The benchmark screen the launch asked for, or "" for none. */
    public static String screen() {
        return screen;
    }

    // android.os.SystemProperties isn't in the SDK, but Android lets apps call
    // it. Without it, the app opens on the screen it was built with.
    private static String property(String name) {
        try {
            Object value = Class.forName("android.os.SystemProperties")
                    .getMethod("get", String.class, String.class)
                    .invoke(null, name, "");
            return value == null ? "" : (String) value;
        } catch (ReflectiveOperationException error) {
            Log.e(TAG, "No system properties: " + name + " isn't read", error);
            return "";
        }
    }

    /** Logs a mark, such as `Mark MountStart at 5 ns`. */
    public static void mark(String name) {
        // Read first: it's the moment the app called.
        long at = SystemClock.elapsedRealtimeNanos();
        Log.i(TAG, "Mark " + name + " at " + at + " ns");
    }

    /**
     * The app's first screen is complete. Once per process: a launch has one
     * fully drawn moment, and a second call (a tab opened again) must not add
     * another.
     */
    public static void fullyDrawn() {
        long at = SystemClock.elapsedRealtimeNanos();
        synchronized (BenchProbe.class) {
            if (fullyDrawn) return;
            fullyDrawn = true;
        }
        Activity activity = current.get();
        // On the calling thread, as the Lynx apps' shell calls it: the system
        // takes it from any, and posting it would add a wait to the moment it
        // marks.
        if (activity != null) activity.reportFullyDrawn();
        Log.i(TAG, "Fully Drawn at " + at + " ns");
    }

    @Override
    public boolean onCreate() {
        Context context = getContext();
        if (context != null) {
            ((Application) context.getApplicationContext()).registerActivityLifecycleCallbacks(this);
        }
        return true;
    }

    // From Activity.onCreate, which each app's calls first.
    @Override
    public void onActivityCreated(Activity activity, Bundle state) {
        current = new WeakReference<>(activity);
        activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    @Override
    public void onActivityStarted(Activity activity) {}

    @Override
    public void onActivityResumed(Activity activity) {}

    @Override
    public void onActivityPaused(Activity activity) {}

    @Override
    public void onActivityStopped(Activity activity) {}

    @Override
    public void onActivitySaveInstanceState(Activity activity, Bundle state) {}

    @Override
    public void onActivityDestroyed(Activity activity) {}

    // The provider's own methods: it has no data.
    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
        return null;
    }

    @Override
    public String getType(Uri uri) {
        return null;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] args) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] args) {
        return 0;
    }
}
