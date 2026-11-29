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
(Perfetto's `android.surfaceflinger.frametimeline`) while `input swipe`
flings the list up half the screen in 150 ms (--swipe-distance,
--swipe-ms), eleven times, --gap seconds
apart, always further into rows not yet shown. The first swipe is a warm-up,
as XCTest's first measure pass is in ios_scroll.py, and the next ten are
measured.

From the trace, each of the app's frames on its window's layer (the layer
with the most frames) is its expected present time and when the app had it
ready for SurfaceFlinger, the end of its slice on the app's side of the
frame timeline (`expected_frame_timeline_slice` and
`actual_frame_timeline_slice`, joined by their token), not when the screen
showed it: it measures the app's frames against their deadlines, which is
where the apps differ, as both share the phone's SurfaceFlinger. A frame
SurfaceFlinger dropped for a newer one was never shown, and isn't counted. The frames are split into motions where nothing is
presented for over 250 ms; a motion under 150 ms or 15 frames is dropped
(a caret, the status bar). A swipe that reaches the end of the rows loaded
so far stops there, so its row is short: it's kept, as the same swipe is in
every app. For each swipe's motion:

- scroll_ms: from when the app had its first frame ready to its last, the
  drag and the fling until the list stops drawing.
- fps: the app's frames per second over scroll_ms, as XCTest's scroll
  metric counts the whole drag and deceleration.
- fast_fps: its frames per second over the first 400 ms from the drag's
  start, the part of a swipe where the list moves fast. A display with a
  variable rate lowers it as the fling slows, so fps measures the
  deceleration's curve as much as the app; fast_fps doesn't.
- median_instant_fps: the median of 1 / the interval between the app's
  frames over the same 400 ms, which one long frame doesn't move.
- hitches: how many frames the app had ready after their expected present
  time; hitch_ms their total lateness, and hitch_ratio that per second of
  scroll_ms, after Apple's measure (under 5 ms/s is good, over 10 is bad).
  A miss on SurfaceFlinger's side, after the app's frame was ready, isn't
  in them.

memory_mb is `dumpsys meminfo`'s total PSS after the last swipe. There's no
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

# Nothing presented for longer than this ends a motion: a fling's frames come
# back to back, and a list at rest draws none.
MOTION_GAP_NS = 250_000_000
# A motion shorter than this, or with fewer frames, isn't a swipe (a caret,
# the status bar, a row's pressed state). On a Pixel 9 Pro Fold a fling of
# the Lynx apps' list lasts about 1.5 s, but one that reaches the end of the
# rows loaded so far stops there after 250-300 ms, so iOS's floor of a
# second would drop it.
MIN_MOTION_NS = 150_000_000
MIN_MOTION_FRAMES = 15
FAST_WINDOW_NS = 400_000_000
# The drag starts at the first frame after the last gap over DRAG_GAP_NS in
# a motion's first DRAG_SEARCH_NS: frames drawn as the finger lands (a row's
# pressed state) aren't the drag's.
DRAG_GAP_NS = 100_000_000
DRAG_SEARCH_NS = 500_000_000

TRACE_CONFIG = """
buffers {{ size_kb: 65536 fill_policy: RING_BUFFER }}
data_sources {{ config {{ name: "android.surfaceflinger.frametimeline" }} }}
data_sources {{ config {{ name: "linux.process_stats" target_buffer: 0 process_stats_config {{ scan_all_processes_on_start: true }} }} }}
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


def motions(frames):
    """Splits frames, (expected_ns, actual_ns) pairs, into motions by their
    actual presents, keeping those of at least MIN_MOTION_NS and
    MIN_MOTION_FRAMES."""
    groups, current = [], []
    for frame in sorted(frames, key=lambda f: f[1]):
        if current and frame[1] - current[-1][1] > MOTION_GAP_NS:
            groups.append(current)
            current = []
        current.append(frame)
    if current:
        groups.append(current)
    return [g for g in groups if g[-1][1] - g[0][1] >= MIN_MOTION_NS and len(g) >= MIN_MOTION_FRAMES]


def drag_start(motion):
    """The present time the motion's drag starts at."""
    times = [actual for _, actual in motion]
    start = times[0]
    for previous, current in zip(times, times[1:]):
        if current - times[0] > DRAG_SEARCH_NS:
            break
        if current - previous > DRAG_GAP_NS:
            start = current
    return start


def measure(motion):
    """One motion's CSV cells."""
    first, last = motion[0][1], motion[-1][1]
    seconds = (last - first) / 1e9
    late = [actual - expected for expected, actual in motion if actual > expected]
    hitch_ms = sum(late) / 1e6
    drag = drag_start(motion)
    fast = [actual for _, actual in motion if drag <= actual <= drag + FAST_WINDOW_NS]
    fast_fps = (len(fast) - 1) / ((fast[-1] - fast[0]) / 1e9) if len(fast) > 1 and fast[-1] > fast[0] else 0.0
    intervals = [b - a for a, b in zip(fast, fast[1:]) if b > a]
    return {
        "scroll_ms": f"{seconds * 1000:.1f}",
        "fps": f"{(len(motion) - 1) / seconds:.1f}",
        "fast_fps": f"{fast_fps:.1f}",
        "median_instant_fps": f"{median(1e9 / i for i in intervals):.1f}" if intervals else "",
        "hitches": str(len(late)),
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


def read_frames(trace_processor, trace, package):
    output = subprocess.run(
        [trace_processor, "-Q", FRAMES_QUERY.format(package=package), trace],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    return app_frames(parse_query_output(output))


def screen_size(device):
    """The display's size in pixels, the override if one is set."""
    sizes = [line.split(":")[1].strip() for line in device.shell("wm", "size").splitlines() if ":" in line]
    width, height = sizes[-1].split("x")
    return int(width), int(height)


def run_once(device, trace_processor, package, activity, args, keep):
    """One launch's swipes, as CSV cells (warm-up left out), and the PSS
    after them."""
    device.shell("am", "start", "-S", "-W", "-n", activity)
    time.sleep(args.settle)
    width, height = screen_size(device)
    x = str(width // 2)
    swipes = args.swipes + 1
    duration = trace_duration_ms(swipes, args.gap, args.swipe_ms)
    device.shell("rm", "-f", DEVICE_TRACE, check=False)
    subprocess.run(
        [device.adb, "-s", device.serial, "shell", "perfetto", "--background", "--txt", "-c", "-", "-o", DEVICE_TRACE],
        input=TRACE_CONFIG.format(duration=duration),
        check=True,
        capture_output=True,
        text=True,
    )
    # Perfetto takes a moment to start its data sources.
    time.sleep(1.5)
    for _ in range(swipes):
        top = int(height * (0.5 - args.swipe_distance / 2))
        bottom = int(height * (0.5 + args.swipe_distance / 2))
        device.shell("input", "swipe", x, str(bottom), x, str(top), str(args.swipe_ms))
        time.sleep(args.gap)
    deadline = time.monotonic() + duration / 1000 + 30
    while device.shell("pidof", "perfetto", check=False).strip() and time.monotonic() < deadline:
        time.sleep(1)
    memory = device.memory(package)
    device.shell("am", "force-stop", package)
    local = os.path.join(keep, f"{package}-{time.time_ns()}.pftrace")
    device.run("pull", DEVICE_TRACE, local)
    device.shell("rm", "-f", DEVICE_TRACE, check=False)
    try:
        found = motions(read_frames(trace_processor, local, package))
    finally:
        if not args.keep_traces:
            os.remove(local)
    if len(found) < 2:
        raise RuntimeError(f"{len(found)} swipes found in the trace: is the app on its list?")
    if len(found) != swipes:
        print(f"  {len(found)} motions for {swipes} swipes", file=sys.stderr, flush=True)
    return [measure(m) for m in found[1:]], f"{memory[0] / 1024:.1f}" if memory else ""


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
                    swipes, memory = run_once(device, trace_processor, package, activities[package], args, keep)
                except (RuntimeError, subprocess.CalledProcessError) as error:
                    print(f"{app} run {run}: {error}", file=sys.stderr, flush=True)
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


if __name__ == "__main__":
    main()
