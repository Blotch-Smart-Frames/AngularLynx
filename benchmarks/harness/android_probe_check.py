#!/usr/bin/env python3
"""Checks the Android tap probe's frames against the frames the system showed:
one launch on the tap screen, tapped as android_tap.py taps it with a Perfetto
trace recorded at the same time, and for each tap when the frame timeline says
its frame was really presented, against the probe's Frame target time.

    python3 android_probe_check.py --device <serial> --app angular-lynx=com.angularlynx.bench.angularlynx

The two are matched by the frame's vsync ID (its surface_frame_token in the
trace), so no other frame is taken for the tap's. The trace's clock is put on
the app's with the probe's Start line, which has both.
"""

import argparse
import csv
import io
import os
import statistics
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from android_launch import Device, find_adb  # noqa: E402
from android_scroll import DEVICE_TRACE, find_trace_processor, query, screen_size, trace_config  # noqa: E402
from android_tap import PROBE_LINE, clear_properties, probe_log, set_property, tap_script, PROBE_PROPERTY  # noqa: E402
from ios_tap import PLANS, POINTS, message_values, taps_of  # noqa: E402

# An app's own slice ends when it had its frame ready, not when the screen
# showed it. That's the end of SurfaceFlinger's slice for the display frame the
# app's frame went into, the one with no surface frame of its own. A frame the
# system dropped for a newer one is in the display frame that took the newer,
# so it's left out here: it was never shown, whenever that one was.
PRESENTS_QUERY = """
select app.surface_frame_token as vsync, display.ts + display.dur as present, display.present_type as type
from actual_frame_timeline_slice app
join process p on app.upid = p.upid
join actual_frame_timeline_slice display
  on display.display_frame_token = app.display_frame_token and display.surface_frame_token is null
where p.name = '{package}' and app.present_type != 'Dropped Frame'
"""


def presents(text):
    """PRESENTS_QUERY's CSV output: when each vsync ID's frame was presented,
    in ns, leaving out frames that never were."""
    return {
        int(row["vsync"]): int(row["present"])
        for row in csv.DictReader(io.StringIO(text))
        if row["type"] not in ("Dropped Frame", "Unspecified Present", "Unknown Present")
    }


def boot_offset(log, pid):
    """The trace's clock (which runs in sleep) minus the app's, in seconds,
    from the probe's Start line."""
    for line in log.splitlines():
        match = PROBE_LINE.search(line)
        if match and match.group(1) == pid and match.group(2) == "Start":
            values = message_values(match.group(3))
            return values["boot"] - values["now"]
    raise RuntimeError("the probe logged no Start")


def compare(events, offset, shown):
    """Each tap's (touch up to probe frame, present - probe frame) in ms, the
    second None for a frame the trace doesn't have."""
    rows = []
    for tap in taps_of(events):
        if not tap["frames"]:
            continue
        frame = tap["frames"][-1]
        # message_values() reads every number but a count as microseconds.
        present = shown.get(round(frame["preferred"] * 1e6))
        rows.append((
            (frame["target"] - tap["up"]["now"]) * 1e3,
            None if present is None else (present / 1e9 - offset - frame["target"]) * 1e3,
        ))
    return rows


def check(device, trace_processor, package):
    start_wait, count, interval, _seconds = PLANS["tap"]
    size = screen_size(device)
    try:
        device.open_on("tap")
        set_property(device, PROBE_PROPERTY, "tap")
        device.run("logcat", "-c", check=False)
        device.shell("am", "start", "-S", "-W", "-n", device.activity(package))
        pid = device.shell("pidof", package).strip()
        time.sleep(start_wait)
        duration = round((count * interval + 3) * 1000)
        ends = time.monotonic() + duration / 1000
        subprocess.run(
            [device.adb, "-s", device.serial, "shell", "perfetto", "--background", "--txt", "-c", "-", "-o",
             DEVICE_TRACE],
            input=trace_config(duration, False), check=True, capture_output=True, text=True,
        )
        time.sleep(1.5)
        device.shell(tap_script(POINTS["tap"], count, interval, *size))
        # The trace is only written to its file once it has ended.
        time.sleep(max(ends - time.monotonic(), 0) + 2)
        log = device.run("logcat", "-d", "-v", "brief", "-s", "TapProbe:I")
        with tempfile.TemporaryDirectory() as folder:
            local = os.path.join(folder, "check.pftrace")
            device.run("pull", DEVICE_TRACE, local)
            shown = presents(query(trace_processor, local, PRESENTS_QUERY.format(package=package)))
    finally:
        device.shell("am", "force-stop", package, check=False)
        device.shell("rm", "-f", DEVICE_TRACE, check=False)
        clear_properties(device)
    _start, _drawn, events = probe_log(log, pid)
    return compare(events, boot_offset(log, pid), shown)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--device", required=True, help="the phone's serial (adb devices)")
    parser.add_argument("--app", action="append", required=True, help="name=application.id")
    parser.add_argument("--trace-processor", help="trace_processor_shell (found on PATH or in Perfetto's cache)")
    args = parser.parse_args()
    device = Device(find_adb(), args.device)
    trace_processor = find_trace_processor(args.trace_processor)
    for app in args.app:
        name, package = app.split("=", 1)
        rows = check(device, trace_processor, package)
        print(f"### {name}\n\n| tap | touch up to probe frame (ms) | presented - probe frame (ms) |\n|---|---|---|")
        for i, (frame, late) in enumerate(rows, 1):
            print(f"| {i} | {frame:.1f} | {'not in the trace' if late is None else f'{late:.2f}'} |")
        found = [late for _, late in rows if late is not None]
        if found:
            print(f"\npresented - probe frame: median {statistics.median(found):.2f} ms, "
                  f"from {min(found):.2f} to {max(found):.2f} ms, {len(found)} taps\n")


if __name__ == "__main__":
    main()
