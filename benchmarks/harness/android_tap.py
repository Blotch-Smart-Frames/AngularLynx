#!/usr/bin/env python3
"""Runs the tap benchmarks on an Android phone with adb: each app launched
with its probe on, tapped, and timed from the touch reaching the app to the
frame that shows what the tap changed. The Android counterpart of ios_tap.py,
with the same benchmarks, apps' screens and CSV columns, so summarize_taps.py
reads both.

    python3 android_tap.py --device <serial> --bench tap --runs 10 \\
        --app angular-lynx=com.angularlynx.bench.angularlynx \\
        --app react-lynx=com.angularlynx.bench.reactlynx \\
        --out ../results/android-<phone>/tap-<date>-react-lynx.csv

Each launch names the benchmark's screen (debug.bench.screen) and turns the
probe on (debug.bench.probe; probe/TapProbe.java) with system properties set
just before it, so one build of each app runs every benchmark, and the other
benchmarks run without the probe. `--screen name=screen` launches that app on
another, such as ReactLynx's `tap?handler=main-thread`.

- tap, update, busy: `input swipe` puts a finger down at one point for 60 ms
  and lifts it, once a second (every 1.37 s on the busy screen, out of step
  with its box), where ios_tap.py's tapper taps. The system hands it to the
  app as it does a finger's touch.
- first-tap: the probe taps the first row's heart itself every 50 ms from the
  app's first window on, as on iOS: `input` starts a process on the phone for
  every tap, which is too slow to tap that often.

The probe logs what it sees, and the times come from its lines in logcat:
"Touch" as it reaches the app's window, "Commit" at the end of the UI
thread's work on the frame that changed the screen, "Frame" for when
Choreographer expects that frame to be shown, and "Stall" for the vsyncs the
busy screen's box stood still. A phone at 120 Hz has a vsync every 8.3 ms, so
its stalled_frames are half as long as those of an app at 60.

- changes is how many of the boxes on screen changed, where iOS counts every
  box the app set, seen or not.

android_probe_check.py compares each Frame with when the system really
presented it.

The apps alternate run by run, and battery, charging, thermal status, the OS
build and the Mac's load are recorded with every run, as in the other
harnesses.
"""

import argparse
import csv
import datetime
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ElementTree
from statistics import median

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from android_launch import SCREEN_PROPERTY, Device, find_adb, run_order, starts_new_csv  # noqa: E402
from ios_tap import FIRST_TAP_FIELDS, PLANS, POINTS, SCREENS, TAP_FIELDS, first_tap_row, message_values, tap_rows  # noqa: E402

PROBE_PROPERTY = "debug.bench.probe"
TAP_PROPERTY = "debug.bench.tap"
# How long a tap's finger stays down, about what a quick finger's does.
HOLD_MS = 60
HEART = ("Add to favorites", "Remove from favorites")
# "I/TapProbe( 1234): Touch phase=down now=5 hid=4", in logcat's brief format,
# and the marks of BenchProbe.java and the Lynx shells (ShellModule.kt).
PROBE_LINE = re.compile(r"/TapProbe\s*\(\s*(\d+)\): (\w+) (.+)")
DRAWN_LINE = re.compile(r"/(?:AngularLynxShell|LaunchPerf)\s*\(\s*(\d+)\): Fully Drawn at (\d+) ns")


def probe_log(text, pid):
    """The process's probe lines: (start, fully drawn, events), the times in
    seconds on the app's clock, each event as ios_tap.py's probe_events()
    gives it, without its trace time. Fully drawn is on the clock that runs in
    sleep, which the probe's Start line puts beside the app's."""
    start = drawn = None
    events = []
    offset = 0
    for line in text.splitlines():
        match = PROBE_LINE.search(line)
        if match and match.group(1) == pid:
            values = message_values(match.group(3))
            if match.group(2) == "Start":
                start = values["start"]
                offset = values["boot"] - values["now"]
            elif match.group(2) in ("Touch", "Commit", "Frame", "Stall"):
                events.append({"name": match.group(2), **values})
            continue
        match = DRAWN_LINE.search(line)
        if match and match.group(1) == pid and drawn is None:
            drawn = int(match.group(2)) / 1e9 - offset
    if start is None:
        raise RuntimeError("the probe logged nothing: was the app built with it?")
    return start, drawn, events


def heart_point(dump, width, height):
    """The first heart's middle in a `uiautomator dump`, as fractions of the
    screen: the topmost element with one of its two labels. Lynx gives its
    labels to a screen reader alone, so a Lynx app's tree has none: there it's
    the topmost image in the last 15% of the screen's width, where every
    app's rows end in their heart (benchmarks/SPEC.md)."""
    found = []
    for node in ElementTree.fromstring(dump).iter("node"):
        bounds = [int(edge) for edge in re.findall(r"\d+", node.get("bounds", ""))]
        if len(bounds) != 4:
            continue
        left, top, right, bottom = bounds
        labeled = node.get("content-desc") in HEART or node.get("text") in HEART
        if labeled or (node.get("class") == "android.widget.ImageView" and left > width * 0.85):
            found.append((top, (left + right) / 2, (top + bottom) / 2))
    if not found:
        raise RuntimeError("no heart on the screen")
    _, x, y = min(found)
    return f"{x / width:.4f},{y / height:.4f}"


def tap_script(points, count, interval, width, height):
    """The device's shell script that taps: one adb command for the whole
    run, so the Mac's load doesn't space the taps. Each tap waits for a time
    from the first's rather than for the last tap to end, as `input` itself
    takes a while."""
    places = [tuple(float(v) for v in point.split(",")) for point in points.split(";")]
    lines = ["start=$(date +%s%N)"]
    for i in range(count):
        x, y = places[i % len(places)]
        at = f"{round(x * width)} {round(y * height)}"
        if i:
            lines.append(f"left=$(( (start + {round(i * interval * 1e9)} - $(date +%s%N)) / 1000 ))")
            lines.append("[ $left -gt 0 ] && usleep $left")
        lines.append(f"input swipe {at} {at} {HOLD_MS}")
    return "\n".join(lines)


def set_property(device, name, value):
    device.shell(f"setprop {name} '{value}'")


def clear_properties(device):
    """The launch's screen, probe and tap point, which outlive a session and
    would turn the probe on in a launch by hand until the phone restarts. In
    one command, so that none is left when clearing another fails."""
    device.shell("; ".join(f"setprop {name} ''" for name in (SCREEN_PROPERTY, PROBE_PROPERTY, TAP_PROPERTY)))


def locate_heart(device, activity, width, height):
    """Opens the app without its probe and finds the first row's heart."""
    clear_properties(device)
    device.shell("am", "start", "-S", "-W", "-n", activity)
    path = "/data/local/tmp/bench-hearts.xml"
    try:
        for tries_left in reversed(range(5)):
            time.sleep(2)
            device.shell("uiautomator", "dump", path, check=False)
            try:
                return heart_point(device.shell("cat", path, check=False), width, height)
            except (RuntimeError, ElementTree.ParseError):
                # The list hasn't loaded yet, or the dump hasn't been written.
                if not tries_left:
                    raise
    finally:
        device.shell("rm", "-f", path, check=False)


def run_once(device, bench, package, activity, screen, point, size):
    """One launch, tapped, and its rows."""
    start_wait, count, interval, seconds = PLANS[bench]
    device.open_on(screen)
    set_property(device, PROBE_PROPERTY, bench)
    set_property(device, TAP_PROPERTY, point if bench == "first-tap" else "")
    if bench == "first-tap":
        # The favorites are kept between launches, and a run can end on an
        # odd number of taps: every one starts with none.
        device.shell("pm", "clear", package)
    device.run("logcat", "-c", check=False)
    began = time.monotonic()
    try:
        device.shell("am", "start", "-S", "-W", "-n", activity)
        pid = device.shell("pidof", package, check=False).strip()
        if bench == "first-tap":
            # The probe taps by itself, for count * interval seconds.
            time.sleep(max(0, began + count * interval + 4 - time.monotonic()))
        else:
            time.sleep(start_wait)
            device.shell(tap_script(point, count, interval, *size))
            time.sleep(1)
        log = device.run("logcat", "-d", "-v", "brief", "-s", "TapProbe:I", "LaunchPerf:I", "AngularLynxShell:I")
    finally:
        # A run that failed or was stopped too: the probe is on until the app
        # ends. Unchecked, so the run's own error is the one that's reported.
        device.shell("am", "force-stop", package, check=False)
    start, drawn, events = probe_log(log, pid)
    thermal = device.thermal()
    if bench == "first-tap":
        return [first_tap_row(start, drawn, events, thermal)], events
    return tap_rows(events, thermal, len(point.split(";")), count, busy=bench == "busy"), events


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--device", required=True, help="the phone's serial (adb devices)")
    parser.add_argument("--bench", required=True, choices=sorted(PLANS))
    parser.add_argument("--app", action="append", required=True, help="name=application.id, two or more")
    parser.add_argument("--screen", action="append", default=[], help="name=screen, instead of the benchmark's own")
    parser.add_argument("--runs", type=int, default=10, help="launches per app")
    parser.add_argument("--rest", type=float, default=3, help="seconds between launches")
    parser.add_argument("--fixture-port", type=int, default=8787, help="the fixture server's port on the Mac")
    parser.add_argument("--out", required=True, help="the CSV to append to")
    args = parser.parse_args()

    apps = [tuple(app.split("=", 1)) for app in args.app]
    screens = dict(screen.split("=", 1) for screen in args.screen)
    # Before the phone is touched: a session's CSV can't be another benchmark's.
    fields = FIRST_TAP_FIELDS if args.bench == "first-tap" else TAP_FIELDS
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    new_file = starts_new_csv(args.out, fields)
    device = Device(find_adb(), args.device)
    name, os_build = device.info()
    device.run("reverse", f"tcp:{args.fixture_port}", f"tcp:{args.fixture_port}")
    sizes = [line.split(":")[1].strip() for line in device.shell("wm", "size").splitlines() if ":" in line]
    size = tuple(int(v) for v in sizes[-1].split("x"))
    activities = {package: device.activity(package) for _, package in apps}
    points = {}
    for app, package in apps:
        points[app] = POINTS.get(args.bench) or locate_heart(device, activities[package], *size)

    try:
        with open(args.out, "a", newline="") as out:
            writer = csv.DictWriter(out, fieldnames=fields)
            if new_file:
                writer.writeheader()
            for run in range(1, args.runs + 1):
                for app, package in run_order(apps, run):
                    battery, charging = device.battery()
                    base = {
                        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
                        "device": name, "os_build": os_build, "app": app, "bundle_id": package,
                        "bench": args.bench, "run": run, "battery_percent": battery, "charging": charging,
                        "host_load": f"{os.getloadavg()[0]:.1f}",
                    }
                    try:
                        rows, _ = run_once(
                            device, args.bench, package, activities[package],
                            screens.get(app, SCREENS[args.bench]), points[app], size,
                        )
                    except (RuntimeError, subprocess.CalledProcessError) as error:
                        # Recorded, so every run is in the CSV, and left out
                        # of the medians (summarize_taps.py).
                        print(f"{app} run {run}: {error}", file=sys.stderr, flush=True)
                        rows = [{"error": str(error).splitlines()[0]}]
                    for row in rows:
                        writer.writerow({**base, **row})
                    out.flush()
                    if args.bench == "first-tap":
                        print(
                            f"{app:>18} run {run:>2}: fully drawn {rows[0].get('fully_drawn_ms', '?'):>7} ms, "
                            f"first change {rows[0].get('first_change_ms', '?'):>7} ms "
                            f"({rows[0].get('taps_before', '?')} taps before it)", flush=True,
                        )
                    else:
                        frames = [float(row["frame_ms"]) for row in rows if row.get("frame_ms")]
                        print(
                            f"{app:>18} run {run:>2}: {len(frames)}/{len(rows)} taps drawn, "
                            f"median {f'{median(frames):.1f}' if frames else '?'} ms to the frame", flush=True,
                        )
                    time.sleep(args.rest)
    finally:
        clear_properties(device)


if __name__ == "__main__":
    main()
