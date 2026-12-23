#!/usr/bin/env python3
"""Splits the scroll metric's frame rate into the app's frames and the
screen's: for each swipe in a trace recorded with Instruments' Display and
Hitches instruments (README step 9), how many frames a second the app
sent the screen, and how many times a second the screen swapped in a frame.

    python3 ios_frame_check.py traces/*.trace

The scroll benchmark's frame rate (XCTest's scroll metric) follows the
screen's swaps. A swap usually shows a new frame of the app, but not always:
React Native 0.88's screen swaps at 120 Hz through a swipe's deceleration,
where its list, like every other app's, draws 60 new frames a second (#996).

An app that draws itself into a Metal layer (Flutter) sends its frames
straight to that layer, past Core Animation's commits, so Hitches lists next to
none of them. Its frames are the ones it painted: its GPU writes to its
full-screen surfaces, one a command buffer (#1631). That counts what it
painted, not whether each frame differs from the last.

A swipe is a run of the app's frames with no gap over 300 ms, lasting at
least a second: the launch and the rows' images arriving draw shorter runs.
"""

import collections
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from xctrace_tables import tables  # noqa: E402

# The longest gap between two of a swipe's frames, and its shortest length.
GAP_NS = 300e6
MIN_SWIPE_NS = 1e9
# The fast start of a swipe, as android_scroll.py's fast_fps measures it.
FAST_NS = 400e6
# Where the deceleration has slowed the list enough for UIKit to ask for
# fewer frames: from about a second into a swipe, on the iPhone 14 Pro.
SLOW_NS = 1e9


def swipes(updates):
    """The app's frame times, grouped into swipes."""
    runs, run = [], []
    for time in updates:
        if run and time - run[-1] > GAP_NS:
            runs.append(run)
            run = []
        run.append(time)
    if run:
        runs.append(run)
    return [run for run in runs if run[-1] - run[0] >= MIN_SWIPE_NS]


def painted(accesses, app):
    """When the app painted each of its frames: the first write of each
    command buffer to a surface of the largest size the app writes, its
    screen. Smaller surfaces hold parts of a frame (a blur, a cached image),
    and reads are of frames already painted."""
    writes = [
        (int(row["width"][0]) * int(row["height"][0]), row["cmdbuffer-id"][0], int(row["timestamp"][0]))
        for row in accesses
        if row["process"][1] == app and row["access-type"][0] == "1"
    ]
    screen = max((area for area, _, _ in writes), default=0)
    frames = {}
    for area, buffer, time in writes:
        if area == screen:
            frames[buffer] = min(time, frames.get(buffer, time))
    return sorted(frames.values())


def per_second(times, start, end):
    """How many of times fall in [start, end], per second."""
    return sum(start <= time <= end for time in times) / ((end - start) / 1e9)


def check(trace):
    updates = tables(trace, "hitches-updates")["hitches-updates"]
    # Hitches' updates are each process's frames sent to the render server.
    # The app's are those of the process with the most of them.
    processes = collections.Counter(row["process"][1] for row in updates)
    if not processes:
        print(f"### {os.path.basename(trace)}\n\nNo frames in this trace.\n")
        return
    app = processes.most_common(1)[0][0]
    frames = sorted(int(row["start"][0]) for row in updates if row["process"][1] == app)
    if not swipes(frames):
        # Its own table and export: only an app like Flutter needs it, and
        # every other app's trace has thousands of the render server's rows.
        accesses = tables(trace, "metal-io-surface-access")["metal-io-surface-access"]
        frames = painted(accesses, app)
    swaps = sorted(
        int(row["start"][0])
        for row in tables(trace, "displayed-surfaces-interval")["displayed-surfaces-interval"]
    )
    print(f"### {os.path.basename(trace)}\n\n{app}\n")
    print(
        "| swipe | from (s) | length (s) | app's frames/s | screen's swaps/s "
        "| first 400 ms: app's | first 400 ms: screen's | after 1 s: app's | after 1 s: screen's |"
    )
    print("| ----: | -------: | ---------: | ----: | ----: | ----: | ----: | ----: | ----: |")
    whole_app, whole_screen = [], []
    for i, run in enumerate(swipes(frames)):
        start, end = run[0], run[-1]
        whole_app.append(per_second(run, start, end))
        whole_screen.append(per_second(swaps, start, end))
        fast_app = per_second(run, start, start + FAST_NS)
        fast_screen = per_second(swaps, start, start + FAST_NS)
        slow_app = per_second(run, start + SLOW_NS, end)
        slow_screen = per_second(swaps, start + SLOW_NS, end)
        print(
            f"| {i + 1} | {start / 1e9:.2f} | {(end - start) / 1e9:.2f} | {whole_app[-1]:.1f} "
            f"| {whole_screen[-1]:.1f} | {fast_app:.1f} | {fast_screen:.1f} | {slow_app:.1f} | {slow_screen:.1f} |"
        )
    print()
    if whole_app:
        print(
            f"Median over the whole swipe: the app's {statistics.median(whole_app):.1f} frames a second, "
            f"the screen's {statistics.median(whole_screen):.1f} swaps a second, {len(whole_app)} swipes\n"
        )


if __name__ == "__main__":
    for path in sys.argv[1:]:
        check(path)
