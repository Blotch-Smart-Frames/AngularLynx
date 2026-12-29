package com.angularlynx.bench;

import android.app.Activity;
import android.app.Application;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.os.Process;
import android.os.SystemClock;
import android.util.Log;
import android.view.Choreographer;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.util.Arrays;

/**
 * The tap benchmarks' Android probe (benchmarks/SPEC.md, "Probe"), the
 * counterpart of BenchProbe.m's: what each framework does from a touch to the
 * pixels it changes, marked the same way in every app. It does nothing unless
 * `adb shell setprop debug.bench.probe <tap|update|busy|first-tap>` was set
 * before the launch, so the other benchmarks run without it. Android 13 or
 * later, for the frame timelines.
 *
 * <p>It logs lines android_tap.py reads, every time in microseconds of
 * System.nanoTime()'s clock, which the touch screen's and Choreographer's
 * times are on too:
 *
 * <p>- `Start start=<> boot=<> now=<>`: when the process started, and the same
 * moment on the clock the other marks use (BenchProbe.java's), to put them
 * together.
 *
 * <p>- `Touch phase=down|up now=<> hid=<>`: a touch reaching the app's window,
 * before any view has it, and when the system made it.
 *
 * <p>- `Commit commit=<> changes=<n>`: the end of the frame's work on the UI
 * thread (its layout, its drawing commands and handing them to the render
 * thread) in which what the screen watches changed.
 *
 * <p>- `Frame commit=<> target=<> vsync=<id> changes=<n>`: when the system
 * expects to present that frame: Choreographer's first frame timeline whose
 * deadline the commit made. The vsync ID is the frame's token in a Perfetto
 * trace, which says when it was really presented.
 *
 * <p>- `Stall from=<> to=<> ticks=<n>`: the busy screen's box stood still for
 * one or more vsyncs, or the vsyncs came late (the UI thread was busy), then
 * moved again.
 *
 * <p>What it watches is pixels, not views: Lynx draws several elements into
 * one view, and React Native a background through a drawable of its own, so no
 * one property holds a box's color in every app. After each frame the app
 * drew, it draws the window again into a bitmap one pixel wide, which goes
 * only through the views that cross it, and looks for the sentinel colors.
 * That's after the commit was timed, so no frame waits for the probe's work
 * on its own change.
 */
public final class TapProbe extends ContentProvider implements Application.ActivityLifecycleCallbacks {
    private static final String TAG = "TapProbe";

    // The boxes' two colors, the mover's, and the filled heart's
    // (benchmarks/SPEC.md, "Tap", "Busy"; the heart is every app's #E53935).
    private static final int EVEN = 0xFFFE0102;
    private static final int ODD = 0xFF0201FE;
    private static final int MOVER = 0xFF01FE02;
    private static final int HEART = 0xFFE53935;

    private String bench;
    private Watch watch;

    @Override
    public boolean onCreate() {
        bench = BenchProbe.property("debug.bench.probe");
        Context context = getContext();
        if (bench.isEmpty() || context == null) return true;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            Log.e(TAG, "The tap benchmarks need Android 13 or later");
            return true;
        }
        // The process's start is on the clock that stops in sleep, in
        // milliseconds; that's nanoTime()'s clock too.
        Log.i(TAG, "Start start=" + Process.getStartUptimeMillis() * 1000
                + " boot=" + SystemClock.elapsedRealtimeNanos() / 1000 + " now=" + micros(System.nanoTime()));
        ((Application) context.getApplicationContext()).registerActivityLifecycleCallbacks(this);
        return true;
    }

    // Once Activity.onCreate has returned, so the window has its content, and
    // AppCompat has put its own callback in, which this one goes around.
    @Override
    public void onActivityPostCreated(Activity activity, Bundle state) {
        if (watch != null) return;
        markTouches(activity.getWindow());
        watch = new Watch(activity.getWindow().getDecorView(), bench);
        watch.start();
        if (bench.equals("first-tap")) new Taps(activity.getWindow().getDecorView()).start();
    }

    private static long micros(long nanos) {
        return nanos / 1000;
    }

    // Window.Callback has a method per kind of event, more in each Android
    // version: a proxy hands every one on, whichever this Android has.
    private static void markTouches(Window window) {
        Window.Callback original = window.getCallback();
        window.setCallback((Window.Callback) Proxy.newProxyInstance(
                TapProbe.class.getClassLoader(), new Class<?>[] {Window.Callback.class}, (proxy, method, args) -> {
                    if (method.getName().equals("dispatchTouchEvent")) markTouch((MotionEvent) args[0]);
                    try {
                        return method.invoke(original, args);
                    } catch (InvocationTargetException error) {
                        // The app's own exception, as it would have thrown it.
                        throw error.getCause();
                    }
                }));
    }

    private static void markTouch(MotionEvent event) {
        long now = System.nanoTime();
        int action = event.getActionMasked();
        String phase = action == MotionEvent.ACTION_DOWN ? "down"
                : action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL ? "up" : null;
        if (phase == null) return;
        Log.i(TAG, "Touch phase=" + phase + " now=" + micros(now) + " hid=" + event.getEventTime() * 1000);
    }

    /** Watches the window's frames for what the benchmark's screen changes. */
    private static final class Watch implements Choreographer.VsyncCallback, Runnable {
        private final View decor;
        private final String bench;
        private final Handler main = new Handler(Looper.getMainLooper());
        private final float density;

        // This frame's timelines, kept from its vsync callback, which is the
        // only time Choreographer lets them be read.
        private long[] deadlines = new long[0];
        private long[] presents = new long[0];
        private long[] vsyncs = new long[0];
        private long vsync;
        private long period = 8_333_333;

        private boolean sampling;
        private int[] before = new int[0];

        // The busy screen's box: where it was, when it last moved, and the
        // vsyncs since.
        private int moverX = -1;
        private long movedAt;
        private int still;
        private boolean moved;

        Watch(View decor, String bench) {
            this.decor = decor;
            this.bench = bench;
            density = decor.getResources().getDisplayMetrics().density;
        }

        void start() {
            // Every vsync, as the iOS probe's display link: before the
            // frame's own work, since callbacks run ahead of a traversal.
            Choreographer.getInstance().postVsyncCallback(this);
            decor.getViewTreeObserver().addOnDrawListener(() -> {
                // The frame is about to be drawn. This message runs once the
                // UI thread is done with it, ahead of any other: at the end
                // of the commit.
                if (sampling) return;
                sampling = true;
                Message after = Message.obtain(main, this);
                after.setAsynchronous(true);
                main.sendMessageAtFrontOfQueue(after);
            });
        }

        @Override
        public void onVsync(Choreographer.FrameData data) {
            Choreographer.getInstance().postVsyncCallback(this);
            Choreographer.FrameTimeline[] timelines = data.getFrameTimelines();
            Choreographer.FrameTimeline preferred = data.getPreferredFrameTimeline();
            // From the one the system prefers: it presents the frame no
            // sooner than that.
            int from = 0;
            while (from < timelines.length - 1 && timelines[from].getVsyncId() != preferred.getVsyncId()) from++;
            int count = timelines.length - from;
            deadlines = new long[count];
            presents = new long[count];
            vsyncs = new long[count];
            for (int i = 0; i < count; i++) {
                deadlines[i] = timelines[from + i].getDeadlineNanos();
                presents[i] = timelines[from + i].getExpectedPresentationTimeNanos();
                vsyncs[i] = timelines[from + i].getVsyncId();
            }
            if (count > 1 && presents[1] > presents[0]) period = presents[1] - presents[0];
            tick(data.getFrameTimeNanos());
        }

        /** The frame's commit has ended: what did it change? */
        @Override
        public void run() {
            long commit = System.nanoTime();
            sampling = false;
            if (bench.equals("busy")) sampleMover();
            int changes = bench.equals("first-tap") ? heartChanges() : boxChanges();
            if (changes == 0) return;
            if (deadlines.length == 0) return;
            int timeline = 0;
            while (timeline < deadlines.length - 1 && deadlines[timeline] < commit) timeline++;
            long target = presents[timeline];
            // Later than every timeline there is: that many vsyncs more.
            if (deadlines[timeline] < commit) {
                target += ((commit - deadlines[timeline]) / period + 1) * period;
            }
            Log.i(TAG, "Commit commit=" + micros(commit) + " changes=" + changes);
            Log.i(TAG, "Frame commit=" + micros(commit) + " target=" + micros(target)
                    + " vsync=" + vsyncs[timeline] + " preferred=" + vsyncs[0] + " changes=" + changes);
        }

        // The window drawn again, only the part in this rectangle, or null if
        // it can't be: an empty sample would look like a change.
        private int[] pixels(int x, int y, int width, int height) {
            int[] result = null;
            Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bitmap);
            canvas.translate(-x, -y);
            try {
                decor.draw(canvas);
                result = new int[width * height];
                bitmap.getPixels(result, 0, width, 0, 0, width, height);
            } catch (IllegalArgumentException error) {
                // A bitmap in the GPU's memory can't be drawn here.
                Log.e(TAG, "The window can't be sampled", error);
            }
            bitmap.recycle();
            return result;
        }

        // How many of the boxes on screen changed from one of their two
        // colors to the other since the last frame: a column down the middle
        // of the tap and busy screens' box, or of the update screen's boxes
        // (16px in from the side and 16px wide). A box that appeared isn't a
        // change: that's the screen's first render.
        private int boxChanges() {
            int x = bench.equals("update") ? Math.round(24 * density) : decor.getWidth() / 2;
            if (decor.getHeight() == 0) return 0;
            int[] now = pixels(x, 0, 1, decor.getHeight());
            if (now == null) return 0;
            int changes = 0;
            if (before.length == now.length) {
                boolean inside = false;
                for (int y = 0; y < now.length; y++) {
                    boolean changed = now[y] != before[y] && isBox(now[y]) && isBox(before[y]);
                    if (changed && !inside) changes++;
                    inside = changed;
                }
            }
            before = now;
            return changes;
        }

        private static boolean isBox(int color) {
            return color == EVEN || color == ODD;
        }

        // The first row's heart, at the point the harness found: filled, its
        // middle is red, and empty, it's the card's white. Reddish rather
        // than the exact color, since a pressed heart is drawn faded.
        private int heartChanges() {
            float[] point = Taps.point(decor);
            if (point == null || decor.getHeight() == 0) return 0;
            int[] sample = pixels(Math.round(point[0]), Math.round(point[1]), 1, 1);
            if (sample == null) return 0;
            boolean red = redness(sample[0]) > redness(HEART) / 8;
            int[] now = {red ? 1 : 0};
            boolean changed = before.length == 1 && now[0] != before[0];
            before = now;
            return changed ? 1 : 0;
        }

        private static int redness(int color) {
            return ((color >> 16) & 0xFF) - ((color >> 8) & 0xFF);
        }

        private void sampleMover() {
            WindowInsets insets = decor.getRootWindowInsets();
            if (insets == null || decor.getWidth() == 0) return;
            // A row across the middle of the 40px strip under the safe area.
            int top = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()).top;
            int[] row = pixels(0, top + Math.round(20 * density), decor.getWidth(), 1);
            if (row == null) return;
            int x = 0;
            while (x < row.length && row[x] != MOVER) x++;
            if (x == row.length || x == moverX) return;
            moverX = x;
            moved = true;
        }

        // Once a vsync, about the frame before it: did the box move in it?
        private void tick(long time) {
            if (!bench.equals("busy")) return;
            if (vsync > 0) {
                // Vsyncs that came while the UI thread was busy were never
                // handed to it: frames it couldn't draw at all.
                long late = time - vsync;
                if (late > period * 3 / 2) still += (int) Math.round((double) late / period) - 1;
            }
            if (moved) {
                if (still > 0 && movedAt > 0) {
                    Log.i(TAG, "Stall from=" + micros(movedAt) + " to=" + micros(time) + " ticks=" + still);
                }
                still = 0;
                movedAt = time;
            } else if (moverX >= 0) {
                still++;
            }
            moved = false;
            vsync = time;
        }
    }

    /**
     * Taps the app itself, from its window's first moment on, for the first
     * tap benchmark: each touch goes to the window as the system's would,
     * from the main thread's own queue, so a busy main thread holds it back
     * as it would a finger's. `input tap` starts a process on the phone for
     * each tap, too slow to tap every 50 ms.
     */
    private static final class Taps implements Runnable {
        private final View decor;
        private final Handler main = new Handler(Looper.getMainLooper());
        private final int count = number("debug.bench.taps", 60);
        private final int interval = number("debug.bench.interval", 50);
        private int tapped;
        private long down;

        Taps(View decor) {
            this.decor = decor;
        }

        // Where the harness found the heart, in the window's pixels.
        static float[] point(View decor) {
            String[] at = BenchProbe.property("debug.bench.tap").split(",");
            if (at.length != 2) return null;
            return new float[] {Float.parseFloat(at[0]) * decor.getWidth(), Float.parseFloat(at[1]) * decor.getHeight()};
        }

        private static int number(String name, int otherwise) {
            String value = BenchProbe.property(name);
            return value.isEmpty() ? otherwise : Integer.parseInt(value);
        }

        void start() {
            decor.post(this);
        }

        @Override
        public void run() {
            float[] at = point(decor);
            if (at == null) {
                Log.e(TAG, "No point to tap: debug.bench.tap isn't set");
                return;
            }
            boolean lands = down == 0;
            long now = SystemClock.uptimeMillis();
            if (lands) down = now;
            MotionEvent event = MotionEvent.obtain(
                    down, now, lands ? MotionEvent.ACTION_DOWN : MotionEvent.ACTION_UP, at[0], at[1], 0);
            event.setSource(InputDevice.SOURCE_TOUCHSCREEN);
            decor.dispatchTouchEvent(event);
            event.recycle();
            if (!lands) {
                down = 0;
                if (++tapped == count) return;
            }
            main.postDelayed(this, interval / 2);
        }
    }

    @Override
    public void onActivityCreated(Activity activity, Bundle state) {}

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
