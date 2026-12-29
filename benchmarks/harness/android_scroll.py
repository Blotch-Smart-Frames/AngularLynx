#!/usr/bin/env python3
"""Scrolls benchmark apps on an Android phone with adb under a Perfetto
trace, one launch per run, and appends what each swipe measured to a CSV.
The Android counterpart of ios_scroll.py, with the same columns where
Android has the number.

    python3 android_scroll.py --device <serial> --runs 10 \\
        --app angular-lynx=com.angularlynx.bench.angularlynx \\
        --app react-lynx=com.angularlynx.bench.reactlynx \\
        --out ../results/android-<phone>/scroll-<date>-react-lynx.csv

Each run starts the app from a stopped process (`am start -S -W`), waits
--settle seconds for the list, then records SurfaceFlinger's frame timeline
(Perfetto's `android.surfaceflinger.frametimeline`) and atrace's `input`
category while `input swipe` flings the list up half the screen in 150 ms
(--swipe-distance, --swipe-ms), eleven times, --gap seconds apart, always
further into rows not yet shown. The first swipe is a warm-up, as XCTest's
first measure pass is in ios_scroll.py, and the next ten are measured.

From the trace, each of the app's frames on its window's layer (the layer
with the most frames) is its expected present time and when the app had it
ready for SurfaceFlinger, the end of its slice on the app's side of the
frame timeline (`expected_frame_timeline_slice` and
`actual_frame_timeline_slice`, joined by their token), not when the screen
showed it: it measures the app's frames against their deadlines, which is
where the apps differ, as both share the phone's SurfaceFlinger. A frame
SurfaceFlinger dropped for a newer one was never shown, and isn't counted.

An app that draws into a surface of its own without telling the system which
frame a buffer is for (Flutter) has no frame timeline. For one,
--buffers <app> also records atrace's `gfx` category, and its frames are the
buffers SurfaceFlinger counts as they reach it (`BufferTX - <layer>`): when
the app had each ready, as above, but not when it was meant for. So a frame
of its is only seen as late when two or more vsyncs passed without one, or
at a swipe's start (hitches, below), and its frame rates compare with the
others' where its hitches are a lower bound. A buffer replaced by a newer one
before SurfaceFlinger took it would count as a frame too, where the timeline
leaves a dropped frame out. In the Flutter traces looked at, none ever waited
behind another (the counter never passed 1), so none was.

Each swipe is bounded by its finger: InputDispatcher, in system_server,
traces each touch event it sends the app's window
(`publishMotionEvent(inputChannel=<the app's window>, action=DOWN)`, and
UP; `action=0` and `action=1` on Android 12 and 13), so a swipe's frames are those from its finger landing to the next
swipe's, whatever the app's own threads were doing. Within that, the motion
ends with the last run of frames, split where nothing is presented for over
250 ms, of at least 150 ms and 15 frames: a list at rest draws nothing, and
a smaller run after the fling is a caret or the status bar. A stall inside
a swipe stays in it. If the trace's swipes aren't the ones sent, a swipe
drew no motion, or the list moved before the first swipe, the run isn't
written, and the script exits with an error at the end. A swipe that
reaches the end of the rows loaded so far stops there, so its row is
short: it's kept, as the same swipe is in every app. For each swipe:

- scroll_ms: from when the app had its first frame ready to its last, the
  drag and the fling until the list stops drawing.
- fps: the app's frames per second over scroll_ms, as XCTest's scroll
  metric counts the whole drag and deceleration.
- fast_fps: its frames per second over the 400 ms from its first frame, the
  part of a swipe where the list moves fast. A display with a variable rate
  lowers it as the fling slows, so fps measures the deceleration's curve as
  much as the app; fast_fps doesn't. If the first frame came more than
  50 ms after the finger landed, the 400 ms start at 50 ms instead, so a
  stall before it counts, and a stall across the end of the 400 ms counts up
  to the end.
- median_instant_fps: the median of 1 / the interval between the app's
  frames over the same 400 ms, which one long frame doesn't move.
- hitches: how many frames were late, and hitch_ms by how much in all, and
  hitch_ratio that per second of scroll_ms, after Apple's measure (under
  5 ms/s is good, over 10 is bad). A frame is late by how long after its
  expected present the app had it ready; plus, when its expected present
  is more than 2.5 vsyncs after the frame before's (the app missed two or
  more, as when its threads stall), that interval less one vsync; plus, for
  a swipe's first frame, how long after 50 ms from the finger landing it
  came. A single missed vsync isn't counted: both apps' lists miss one or
  two in nearly every swipe on a Pixel 9 Pro Fold, with no late frame. Nor
  is the wait before a motion's last frame, as the list comes to rest. A
  miss on SurfaceFlinger's side, after the app's frame was ready, isn't in
  them.

memory_mb is `dumpsys meminfo`'s total PSS after the last swipe, with an
app's WebView renderer added, as in android_launch.py. There's no
cpu_ms or instructions_m column: simpleperf isn't read yet (issue #842).

The apps take turns run by run (A B, B A, ...), as android_launch.py's do.
Battery level, charging, thermal status, the OS build and the Mac's load
average (the fixture server runs on it) are recorded with every run; the
device's localhost:8787 is pointed at the Mac's with `adb reverse`.

The trace is read with Perfetto's trace_processor_shell: --trace-processor,
or trace_processor_shell on the PATH, or the copy Perfetto's Python package
keeps in ~/.local/share/perfetto/prebuilts. Each trace is deleted once read,
unless --keep-traces names a folder for them.
"""

import argparse
import csv
import datetime
import glob
import io
import os
import shutil
import subprocess
import sys
import time
from statistics import median

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from android_launch import Device, find_adb, run_order  # noqa: E402

FIELDS = [
    "timestamp",
    "device",
    "os_build",
    "app",
    "package",
    "run",
    "swipe",
    "scroll_ms",
    "fps",
    "fast_fps",
    "median_instant_fps",
    "hitches",
    "hitch_ms",
    "hitch_ratio",
    "memory_mb",
    "thermal_state",
    "battery_percent",
    "charging",
    "host_load",
]

TRACE_CONFIG = """
buffers {{ size_kb: 65536 fill_policy: RING_BUFFER }}
data_sources {{ config {{ name: "android.surfaceflinger.frametimeline" }} }}
data_sources {{ config {{ name: "linux.process_stats" target_buffer: 0 process_stats_config {{ scan_all_processes_on_start: true }} }} }}
data_sources {{ config {{ name: "linux.ftrace" ftrace_config {{ {categories} }} }} }}
duration_ms: {duration}
"""
DEVICE_TRACE = "/data/misc/perfetto-traces/android-scroll.pftrace"
FRAMES_QUERY = """
select a.layer_name as layer, e.ts + e.dur as expected, a.ts + a.dur as actual, a.present_type as present
from actual_frame_timeline_slice a
join expected_frame_timeline_slice e on a.surface_frame_token = e.surface_frame_token and a.upid = e.upid
join process p on a.upid = p.upid
where p.name = '{package}' or p.name like '{package}:%'
order by a.ts
"""
# How many of a layer's buffers SurfaceFlinger holds that it hasn't shown yet:
# up by one as each arrives, down as it takes one.
BUFFERS_QUERY = """
select t.name as layer, c.ts, c.value from counter c join counter_track t on c.track_id = t.id
where t.name like 'BufferTX - %{package}%'
order by c.ts
"""
# InputDispatcher, in system_server, names a slice for each touch event it
# sends a window, with the window's input channel and the event's action: by
# name from Android 14 (DOWN, UP), as a number on Android 12 and 13 (0, 1).
GESTURES_QUERY = """
select ts, name from slice
where name like 'publishMotionEvent(inputChannel=%{package}%, action=DOWN)'
   or name like 'publishMotionEvent(inputChannel=%{package}%, action=UP)'
   or name like 'publishMotionEvent(inputChannel=%{package}%, action=0)'
   or name like 'publishMotionEvent(inputChannel=%{package}%, action=1)'
order by ts
"""
# The action at the end of a GESTURES_QUERY slice's name, by name or number.
GESTURE_ACTIONS = {"DOWN)": "down", "0)": "down", "UP)": "up", "1)": "up"}


# Within a swipe's slot (from its finger down to the next swipe's), frames
# are split into runs where nothing is presented for longer than this, and
# the motion ends with the last run of at least MIN_MOTION_NS and
# MIN_MOTION_FRAMES: a list at rest draws nothing, and a later run that small
# is a caret, the status bar or a row's pressed state, not the fling. The
# runs before it are kept, whatever their size, as part of the motion.
MOTION_GAP_NS = 250_000_000
# On a Pixel 9 Pro Fold a fling of the Lynx apps' list lasts about 1.5 s,
# but one that reaches the end of the rows loaded so far stops there after
# 250-300 ms, so iOS's floor of a second would drop it.
MIN_MOTION_NS = 150_000_000
MIN_MOTION_FRAMES = 15
FAST_WINDOW_NS = 400_000_000
# Android's own scrolling views show a scroll bar while they scroll. It fades
# out over 250 ms, starting 300 ms after the last scroll
# (ViewConfiguration's getScrollBarFadeDuration() and
# getScrollDefaultDelay()), and each step of the fade is a frame: about 16 of
# them at 60 Hz, 360-410 ms after the list's last in React Native, Angular
# Native and NativeScript on a Pixel 9. The list is still by then, so they
# aren't its motion: counted, each swipe had a 383 ms stall and 49 frames per
# second for the 60 it moved at. A swipe's last motion has the shape of a fade
# when it starts between the delay and 200 ms past it after the frame before,
# and lasts no longer than the fade and three frames at 60 Hz. A list that
# stood still and went on for a moment can have that shape too, so it's only
# taken for the fade when most of the run's swipes end that way: the bar fades
# after every one, in an app that has one. In an app without (the Lynx apps,
# Ionic, Flutter), such a stall counts.
SCROLL_BAR_DELAY_NS = 300_000_000
SCROLL_BAR_LATEST_NS = 500_000_000
SCROLL_BAR_FADE_NS = 300_000_000
# The app has its first frame of a swipe ready this soon after the finger
# lands (15-39 ms in both apps on a Pixel 9 Pro Fold), or the wait past it is
# a stall: it counts as a hitch, and the swipe's 400 ms window starts here
# instead of at the first frame.
FIRST_FRAME_NS = 50_000_000
# A frame meant for a vsync more than this many vsyncs (the median interval
# between the motion's expected presents) after the one before it came after
# missed ones: it's a hitch, late by that interval less one vsync. A single
# missed vsync isn't counted: on a Pixel 9 Pro Fold both apps' lists miss
# one or two in nearly every swipe, with no late frame, so counting them
# would count the phone's scheduling in every swipe rather than a stall. Nor
# is the wait before a motion's last frame: the list is coming to rest, and
# nothing moves meanwhile.
MISSED_FRAME_PERIODS = 2.5


class SwipeMismatch(RuntimeError):
    """The trace's swipes and the app's motions don't pair up, so the run
    can't be measured."""


def gestures(events):
    """The trace's swipes, (down_ns, up_ns) pairs, from its touch events,
    (ts_ns, action) with action "down" or "up", in any order."""
    found, down = [], None
    for ts, action in sorted(events):
        if action == "down":
            if down is not None:
                raise SwipeMismatch(f"a finger landed at {ts} ns before the one at {down} ns lifted")
            down = ts
        elif action == "up":
            if down is None:
                raise SwipeMismatch(f"a finger lifted at {ts} ns that never landed")
            found.append((down, ts))
            down = None
    if down is not None:
        raise SwipeMismatch(f"the finger that landed at {down} ns never lifted")
    return found


def runs(frames):
    """Splits frames, sorted by their actual present, where nothing is
    presented for over MOTION_GAP_NS."""
    groups, current = [], []
    for frame in frames:
        if current and frame[1] - current[-1][1] > MOTION_GAP_NS:
            groups.append(current)
            current = []
        current.append(frame)
    if current:
        groups.append(current)
    return groups


def is_motion(run):
    """Whether a run of frames is long enough to be a list moving."""
    return run[-1][1] - run[0][1] >= MIN_MOTION_NS and len(run) >= MIN_MOTION_FRAMES


def like_scroll_bar_fade(slot, last):
    """Whether a swipe's run `last`, of its runs of frames, has the shape of
    the scroll bar's fade after the list came to rest."""

    def after_the_delay(i):
        return (
            0 < i < len(slot)
            and SCROLL_BAR_DELAY_NS <= slot[i][0][1] - slot[i - 1][-1][1] < SCROLL_BAR_LATEST_NS
        )

    if not after_the_delay(last) or slot[last][-1][1] - slot[last][0][1] > SCROLL_BAR_FADE_NS:
        return False
    # The fade comes last. With another run where one would start, this one
    # moved the list and that one is the fade, drawn in too few frames to be
    # taken for a motion. A single frame is a stray, not a fade.
    return not (after_the_delay(last + 1) and len(slot[last + 1]) > 1)


def motions(frames, swipes):
    """Each swipe's motion: its frames, (expected_ns, actual_ns) pairs, from
    its finger down to the end of the last run of frames in its slot that is
    a motion (is_motion), so a stall inside a swipe stays in it, but not the
    scroll bar's fade after it, in an app that shows one. Raises
    SwipeMismatch when a swipe drew no motion or the list moved before the
    first one."""
    ordered = sorted(frames, key=lambda f: f[1])
    downs = [down for down, _ in swipes]
    if any(is_motion(run) for run in runs([f for f in ordered if f[1] < downs[0]])):
        raise SwipeMismatch("the list moved before the first swipe")
    slots = []
    for i, down in enumerate(downs):
        end = downs[i + 1] if i + 1 < len(downs) else float("inf")
        slot = runs([f for f in ordered if down <= f[1] < end])
        slots.append((slot, [j for j, run in enumerate(slot) if is_motion(run)]))
    fades = [bool(moved) and like_scroll_bar_fade(slot, moved[-1]) for slot, moved in slots]
    shows_bar = sum(fades) * 2 > len(slots)
    found = []
    for i, ((slot, moved), fade) in enumerate(zip(slots, fades)):
        if fade and shows_bar:
            moved = moved[:-1]
        if not moved:
            raise SwipeMismatch(f"swipe {i + 1} of {len(downs)} drew no motion")
        found.append([frame for run in slot[: moved[-1] + 1] for frame in run])
    return found


def measure(motion, down):
    """One motion's CSV cells, for a swipe whose finger landed at down."""
    times = [actual for _, actual in motion]
    first, last = times[0], times[-1]
    seconds = (last - first) / 1e9
    expected = [e for e, _ in motion]
    vsyncs = [b - a for a, b in zip(expected, expected[1:])]
    period = median(vsyncs) if vsyncs else 0
    # How late each frame was: after its expected present, or for the first,
    # after FIRST_FRAME_NS from the finger landing if that's later still;
    # plus, but for the last, how long its vsync came after the frames it
    # took the place of, counted from the frame before's expected present,
    # or from when that frame was ready if it was late, as that frame's
    # lateness already counts the wait until then.
    late = [max(actual - e, 0) for e, actual in motion]
    late[0] = max(late[0], first - down - FIRST_FRAME_NS)
    for i in range(1, len(motion) - 1):
        interval = expected[i] - max(motion[i - 1])
        if interval > MISSED_FRAME_PERIODS * period:
            late[i] += interval - period
    hitch_ms = sum(late) / 1e6
    start = min(first, down + FIRST_FRAME_NS)
    end = start + FAST_WINDOW_NS
    fast = [actual for actual in times if start < actual <= end]
    # A stall across the window's end counts up to the end. An ordinary
    # vsync's wait doesn't, so an unbroken swipe still counts to its last
    # frame in the window.
    after = next((actual for actual in times if actual > end), None)
    stalled = bool(fast) and after is not None and after - fast[-1] > MISSED_FRAME_PERIODS * period
    fast_fps = len(fast) / (((end if stalled else fast[-1]) - start) / 1e9) if fast else 0.0
    fast_intervals = [b - a for a, b in zip([start, *fast], fast) if b > a]
    return {
        "scroll_ms": f"{seconds * 1000:.1f}",
        "fps": f"{(len(motion) - 1) / seconds:.1f}",
        "fast_fps": f"{fast_fps:.1f}",
        "median_instant_fps": f"{median(1e9 / i for i in fast_intervals):.1f}" if fast_intervals else "",
        "hitches": str(sum(1 for lateness in late if lateness > 0)),
        "hitch_ms": f"{hitch_ms:.1f}",
        "hitch_ratio": f"{hitch_ms / seconds:.1f}",
    }


def app_frames(rows):
    """The frames of the app's window from the query's rows (layer,
    expected, actual): the layer with the most frames, since a dialog or a
    surface of the app's own would be another."""
    by_layer = {}
    for layer, expected, actual in rows:
        by_layer.setdefault(layer, []).append((expected, actual))
    if not by_layer:
        return []
    return max(by_layer.values(), key=len)


def parse_query_output(text):
    """trace_processor_shell's CSV output (a header, then a row per frame)
    as (layer, expected_ns, actual_ns) rows, without the frames
    SurfaceFlinger dropped for a newer one, which never reached the screen."""
    reader = csv.DictReader(io.StringIO(text))
    return [
        (row["layer"], int(row["expected"]), int(row["actual"]))
        for row in reader
        if row.get("expected") and row.get("actual") and row.get("present") != "Dropped Frame"
    ]


def parse_buffers_output(text):
    """BUFFERS_QUERY's CSV output as app_frames() takes it: a frame for each
    buffer that arrived. Its expected present is the time it arrived, as
    nothing says which vsync it was for: measure() then finds it late only by
    the vsyncs missed before it."""
    rows, held = [], {}
    for row in csv.DictReader(io.StringIO(text)):
        value = float(row["value"])
        if value > held.get(row["layer"], 0):
            rows.append((row["layer"], int(row["ts"]), int(row["ts"])))
        held[row["layer"]] = value
    return rows


def trace_duration_ms(swipes, gap, swipe_ms):
    """How long to record for: Perfetto's start, each swipe's own time (input
    swipe returns once the finger has moved) and the gap after it, and a
    margin for the last fling to finish."""
    return int((1.5 + swipes * (gap + swipe_ms / 1000) + 4) * 1000)


def find_trace_processor(given):
    if given:
        return given
    found = shutil.which("trace_processor_shell") or shutil.which("trace_processor")
    if found:
        return found
    cached = sorted(glob.glob(os.path.expanduser("~/.local/share/perfetto/prebuilts/trace_processor_shell*")))
    if cached:
        return cached[-1]
    raise SystemExit(
        "trace_processor_shell wasn't found: pass --trace-processor, or download it "
        "(curl -LO https://get.perfetto.dev/trace_processor; chmod +x trace_processor)"
    )


def query(trace_processor, trace, sql):
    """trace_processor_shell's CSV output for one query of the trace."""
    return subprocess.run(
        [trace_processor, "-Q", sql, trace],
        check=True,
        capture_output=True,
        text=True,
    ).stdout


def parse_gestures_output(text):
    """GESTURES_QUERY's CSV output as (ts_ns, "down" or "up") events."""
    reader = csv.DictReader(io.StringIO(text))
    return [(int(row["ts"]), GESTURE_ACTIONS[row["name"].rsplit("action=", 1)[1]]) for row in reader]


def read_frames(trace_processor, trace, package, buffers=False):
    """The app's frames in the trace, (expected_ns, actual_ns) pairs, from
    the frame timeline or from its buffers."""
    if buffers:
        return app_frames(parse_buffers_output(query(trace_processor, trace, BUFFERS_QUERY.format(package=package))))
    return app_frames(parse_query_output(query(trace_processor, trace, FRAMES_QUERY.format(package=package))))


def read_swipes(trace_processor, trace, package, buffers=False):
    """Each swipe in the trace measured, as CSV cells, warm-up included.
    Raises SwipeMismatch when its swipes and the app's motions don't pair
    up."""
    swipes = gestures(parse_gestures_output(query(trace_processor, trace, GESTURES_QUERY.format(package=package))))
    if not swipes:
        raise SwipeMismatch("no swipe reached the app in the trace")
    found = motions(read_frames(trace_processor, trace, package, buffers), swipes)
    return [measure(motion, down) for motion, (down, _) in zip(found, swipes)]


def screen_size(device):
    """The display's size in pixels, the override if one is set."""
    sizes = [line.split(":")[1].strip() for line in device.shell("wm", "size").splitlines() if ":" in line]
    width, height = sizes[-1].split("x")
    return int(width), int(height)


def trace_config(duration, buffers):
    """Perfetto's config: `gfx` only for an app read by its buffers, as it
    has every app's drawing traced too."""
    categories = ("input", "gfx") if buffers else ("input",)
    return TRACE_CONFIG.format(
        duration=duration, categories=" ".join(f'atrace_categories: "{name}"' for name in categories)
    )


def run_once(device, trace_processor, package, activity, args, keep, buffers=False):
    """One launch's swipes, as CSV cells (warm-up left out), and the PSS
    after them."""
    device.shell("am", "start", "-S", "-W", "-n", activity)
    time.sleep(args.settle)
    width, height = screen_size(device)
    x = str(width // 2)
    swipes = args.swipes + 1
    duration = trace_duration_ms(swipes, args.gap, args.swipe_ms)
    device.shell("rm", "-f", DEVICE_TRACE, check=False)
    # With --background, perfetto prints the pid of the session it leaves
    # running. The phone may run sessions of its own (statsd's), so this one
    # is waited for by its pid.
    perfetto = subprocess.run(
        [device.adb, "-s", device.serial, "shell", "perfetto", "--background", "--txt", "-c", "-", "-o", DEVICE_TRACE],
        input=trace_config(duration, buffers),
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    # Perfetto takes a moment to start its data sources.
    time.sleep(1.5)
    for _ in range(swipes):
        top = int(height * (0.5 - args.swipe_distance / 2))
        bottom = int(height * (0.5 + args.swipe_distance / 2))
        device.shell("input", "swipe", x, str(bottom), x, str(top), str(args.swipe_ms))
        time.sleep(args.gap)
    deadline = time.monotonic() + duration / 1000 + 30
    while device.shell("ps", "-p", perfetto, "-o", "NAME=", check=False).strip() and time.monotonic() < deadline:
        time.sleep(1)
    memory = device.app_memory(package)
    device.shell("am", "force-stop", package)
    local = os.path.join(keep, f"{package}-{time.time_ns()}.pftrace")
    device.run("pull", DEVICE_TRACE, local)
    device.shell("rm", "-f", DEVICE_TRACE, check=False)
    try:
        measured = read_swipes(trace_processor, local, package, buffers)
    finally:
        if not args.keep_traces:
            os.remove(local)
    if len(measured) != swipes:
        raise SwipeMismatch(f"{len(measured)} swipes reached the app for the {swipes} sent")
    return measured[1:], f"{memory[0] / 1024:.1f}" if memory else ""


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--device", required=True, help="the phone's serial (adb devices)")
    parser.add_argument("--app", action="append", required=True, help="name=application.id, two or more")
    parser.add_argument("--runs", type=int, default=10, help="launches per app")
    parser.add_argument("--swipes", type=int, default=10, help="swipes measured per launch, after one warm-up")
    parser.add_argument(
        "--swipe-ms", type=int, default=150, help="how long each swipe's finger moves (default 150 ms)"
    )
    parser.add_argument(
        "--swipe-distance",
        type=float,
        default=0.5,
        help="how far each swipe's finger moves, as a share of the screen's height (default 0.5)",
    )
    parser.add_argument("--gap", type=float, default=4, help="seconds from one swipe to the next")
    parser.add_argument("--settle", type=float, default=4, help="seconds after the launch before the first swipe")
    parser.add_argument("--rest", type=float, default=3, help="seconds between runs")
    parser.add_argument("--fixture-port", type=int, default=8787, help="the fixture server's port on the Mac")
    parser.add_argument(
        "--buffers",
        action="append",
        default=[],
        help="an app with no frame timeline (flutter), by its --app name: read its frames from its buffers",
    )
    parser.add_argument("--trace-processor", help="Perfetto's trace_processor_shell")
    parser.add_argument("--keep-traces", help="a folder to keep each run's trace in")
    parser.add_argument("--out", required=True, help="the CSV to append to")
    args = parser.parse_args()

    trace_processor = find_trace_processor(args.trace_processor)
    device = Device(find_adb(), args.device)
    name, os_build = device.info()
    device.run("reverse", f"tcp:{args.fixture_port}", f"tcp:{args.fixture_port}")
    apps = [tuple(app.split("=", 1)) for app in args.app]
    activities = {package: device.activity(package) for _, package in apps}
    keep = args.keep_traces or os.path.dirname(os.path.abspath(args.out))
    os.makedirs(keep, exist_ok=True)

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    failed = []
    new_file = not os.path.exists(args.out) or os.path.getsize(args.out) == 0
    with open(args.out, "a", newline="") as out:
        writer = csv.DictWriter(out, fieldnames=FIELDS)
        if new_file:
            writer.writeheader()
        for run in range(1, args.runs + 1):
            for app, package in run_order(apps, run):
                battery, charging = device.battery()
                row = {
                    "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
                    "device": name,
                    "os_build": os_build,
                    "app": app,
                    "package": package,
                    "run": run,
                    "battery_percent": battery,
                    "charging": charging,
                    "host_load": f"{os.getloadavg()[0]:.1f}",
                }
                try:
                    swipes, memory = run_once(
                        device, trace_processor, package, activities[package], args, keep, app in args.buffers
                    )
                except (RuntimeError, subprocess.CalledProcessError) as error:
                    print(f"{app} run {run} not written: {error}", file=sys.stderr, flush=True)
                    failed.append(f"{app} run {run}")
                    continue
                row["thermal_state"] = device.thermal()
                for i, values in enumerate(swipes, start=1):
                    writer.writerow({**row, "swipe": i, **values, "memory_mb": memory if i == len(swipes) else ""})
                out.flush()
                print(
                    f"{app:>18} run {run:>2}: {len(swipes)} swipes, "
                    f"fps median {median(float(s['fps']) for s in swipes):.1f}, "
                    f"fast {median(float(s['fast_fps']) for s in swipes):.1f}, "
                    f"hitches {sum(int(s['hitches']) for s in swipes)}, PSS {memory} MB, "
                    f"thermal {row['thermal_state']}, battery {battery}%",
                    flush=True,
                )
                time.sleep(args.rest)
    if failed:
        raise SystemExit(f"{len(failed)} runs not written: {', '.join(failed)}")


if __name__ == "__main__":
    main()
