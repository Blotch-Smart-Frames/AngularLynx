#!/usr/bin/env python3
"""Splits the scroll metric's frame rate into the app's frames and the
screen's: for each swipe in a trace recorded with Instruments' Display and
Hitches instruments (README step 9), how many new frames a second the app
sent the screen, and how many times a second the screen swapped in a frame.

    python3 ios_frame_check.py traces/*.trace

The scroll benchmark's frame rate (XCTest's scroll metric) follows the
screen's swaps. A swap usually shows a new frame of the app, but not always:
React Native 0.88's screen swaps at 120 Hz through a swipe's deceleration,
where its list, like every other app's, draws 60 new frames a second (#996).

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
