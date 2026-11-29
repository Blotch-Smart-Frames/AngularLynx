#!/usr/bin/env python3
"""Checks the probe's frames against the frames iOS showed: for each tap in a
trace recorded with Instruments' Display and Hitches instruments as well
(ios_tap.py with `--instrument Display --instrument Hitches --keep-traces`),
when the display swapped in its first surface after the probe's commit, and
when Hitches' frame lifetime that ends after it ended, both against the
probe's Frame target time.

    python3 ios_probe_check.py traces/*.trace

The display swaps only when something on it changes. Shortly after launch it
swaps every refresh, so the first swap after a commit there isn't
necessarily the tap's; later, with the screen still between taps, it is.
"""

import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ios_tap import clock_offset, probe_events, taps_of  # noqa: E402
from xctrace_tables import tables  # noqa: E402


def check(trace):
    _start, _fully_drawn, events, _thermal = probe_events(trace)
    offset = clock_offset(events)
    # One table per export: xctrace names only the first table's columns.
    swaps = sorted(
        int(r["start"][0]) for r in tables(trace, "displayed-surfaces-interval")["displayed-surfaces-interval"]
    )
    lifetimes = sorted(
        int(r["start"][0]) + int(r["duration"][0])
        for r in tables(trace, "hitches-frame-lifetimes")["hitches-frame-lifetimes"]
    )
    # A trace whose screen never changed has no gaps; its taps still have
    # Hitches' lifetimes to compare.
    gaps = [(b - a) / 1e6 for a, b in zip(swaps, swaps[1:])]
    print(f"### {os.path.basename(trace)}\n")
    shortest = f"{min(gaps):.2f} ms" if gaps else "– (fewer than two swaps)"
    print(f"Shortest gap between two swaps (the display's fastest refresh): {shortest}\n")
    print("| tap | touch up to probe frame (ms) | commit to probe frame (ms) | swap − probe frame (ms) | frame lifetime end − probe frame (ms) |")
    print("|---|---|---|---|---|")
    after_swap, after_lifetime = [], []
    for i, tap in enumerate(taps_of(events)):
        if not tap["frames"]:
            print(f"| {i + 1} | no frame | | | |")
            continue
        frame = tap["frames"][-1]
        up = tap["up"]["now"] * 1e9 + offset
        commit = frame["commit"] * 1e9 + offset
        target = frame["target"] * 1e9 + offset
        swap = next((s for s in swaps if s >= commit), None)
        lifetime = next((end for end in lifetimes if end >= commit), None)
        cells = []
        for value, found in ((swap, after_swap), (lifetime, after_lifetime)):
            if value is None:
                cells.append("–")
                continue
            found.append((value - target) / 1e6)
            cells.append(f"{found[-1]:.2f}")
        print(f"| {i + 1} | {(target - up) / 1e6:.1f} | {(target - commit) / 1e6:.1f} | {cells[0]} | {cells[1]} |")
    print()
    for name, found in (("swap", after_swap), ("frame lifetime end", after_lifetime)):
        if found:
            print(f"{name} − probe frame: median {statistics.median(found):.2f} ms, "
                  f"from {min(found):.2f} to {max(found):.2f} ms, {len(found)} taps")
    print(f"median gap between swaps: {f'{statistics.median(gaps):.2f} ms' if gaps else '–'}\n")


if __name__ == "__main__":
    for path in sys.argv[1:]:
        check(path)
