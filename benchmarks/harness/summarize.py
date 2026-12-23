#!/usr/bin/env python3
"""Prints the median, p90 and run count of each metric per app, as a Markdown
table, from one or more of the harness's CSVs.

    python3 summarize.py ../results/ios/launch-*.csv
    python3 summarize.py ../results/ios/scroll-*.csv
    python3 summarize.py ../results/android-emulator/launch-*.csv
    python3 summarize.py ../results/android-pixel-9-pro-fold/scroll-*.csv

Each app's launches are split by what ran before: "again" right after its
own last launch (iOS still has its files in memory, about 80 ms faster) and
"after other" after the other app's. The harness alternates A B, B A, so each
app has about half of each. The order comes from each row's previous_app
column (android_launch.py, and ios_launch.py since it gained one), which also
counts the launches the CSV doesn't hold, or in an older CSV without it, from
each row's timestamp.

A scroll CSV (ios_scroll.py, a row per swipe) is summed per launch first,
as the website charts it: hitch milliseconds per second scrolled, frames
per second scrolled, CPU milliseconds per swipe, and the memory after the
last swipe. An iOS scroll CSV without a `swiped` column is from before the
UI test swiped the screen rather than the app in every run (#1644), so its
CPU and memory can count XCTest's own reads of the app: it gets a table of its
own, which says so, rather than being pooled with later ones. An Android scroll CSV
(android_scroll.py) has no CPU column and adds fast_fps, each launch's median
over its swipes. Its launches aren't split by what ran before: each run starts
a new process and measures only after the list has loaded.

A rows CSV (ios_session.py's rows screen, a row per step of each launch)
gets a table of its own: each step's median and p90 per app, with the
medians of its time in the renderer and in the native calls.

Percentiles use linear interpolation between the closest ranks, as numpy's
default does. Runs where a metric is missing (a failed recording) are left
out of that metric and counted in the "failed" column.
"""

import csv
import sys
from collections import defaultdict

# mount_ms is a mount screen's alone (ios_launch.py, android_launch.py), so a
# table without any, the Pokédex's, leaves its column out.
METRICS = ["first_frame_ms", "fully_drawn_ms", "mount_ms", "memory_mb", "peak_memory_mb"]


def percentile(values, p):
    values = sorted(values)
    if not values:
        return None
    rank = (len(values) - 1) * p
    low = int(rank)
    high = min(low + 1, len(values) - 1)
    return values[low] + (values[high] - values[low]) * (rank - low)


# fast_fps is android_scroll.py's (the first 400 ms of each swipe), and
# cpu_ms ios_scroll.py's: a table leaves out a column no run has.
# blank_ms_per_swipe, blank_max_pct (the most of the list blank at once in
# any of a launch's swipes) and first_row_ms are the busy Pokédex's
# (ios_scroll.py --blank, ios_session.py's blank).
SCROLL_METRICS = [
    "blank_ms_per_swipe",
    "blank_max_pct",
    "first_row_ms",
    "hitch_ratio",
    "fps",
    "fast_fps",
    "cpu_ms_per_swipe",
    "memory_mb",
]


# The busy Pokédex's alone, so another scroll table leaves them out.
BLANK_METRICS = ["blank_ms_per_swipe", "blank_max_pct", "first_row_ms"]

# The scroll tables' titles. The second is for iOS runs whose CPU time and
# memory don't compare with the others' (ios_scroll.FIELDS, "swiped"). It says
# "can": a plain screen's runs swiped the app then, but a busy screen's already
# swiped the screen (#1639), and those CSVs don't say which they are.
SCROLLING = "Scrolling"
UNTAGGED = "Scrolling, without a swiped column (its CPU and memory can count XCTest's reads of the app: don't compare them)"



def scroll_title(rows):
    """The table a scroll CSV's runs go in. Android's has no cpu_ms column,
    and its adb swipes read nothing from the app. A busy Pokédex's runs name
    their screen, and each screen measures something else, so each gets a
    table of its own."""
    screen = rows[0].get("screen")
    title = UNTAGGED if "cpu_ms" in rows[0] and not rows[0].get("swiped") else SCROLLING
    return title.replace(SCROLLING, f"{SCROLLING}, {screen}", 1) if screen else title


def scroll_runs(rows):
    """Each launch's swipes, added up as the website does, with the launch's
    run and timestamp, and the table it goes in."""
    runs = defaultdict(list)
    for row in rows:
        if row.get("scroll_ms"):
            # Run numbers start again at 1 each time ios_scroll.py appends to
            # a CSV; a launch's swipes all share its timestamp.
            runs[(row["app"], row["run"], row["timestamp"])].append(row)
    for launch, swipes in runs.items():
        # Each metric over the swipes that have it: a swipe the result bundle
        # gave no value for is left out of that metric, not counted as 0.
        def having(column):
            return [s for s in swipes if s.get(column)]

        def per_second(column, weight):
            measured = having(column)
            seconds = sum(float(s["scroll_ms"]) for s in measured) / 1000
            return sum(weight(s) for s in measured) / seconds if measured else None

        cpu = having("cpu_ms")
        blank = having("blank_ms")
        fast = sorted(float(s["fast_fps"]) for s in having("fast_fps"))
        last = max(swipes, key=lambda s: int(s["swipe"]))
        yield launch, scroll_title(swipes), {
            "blank_ms_per_swipe": sum(float(s["blank_ms"]) for s in blank) / len(blank) if blank else None,
            "blank_max_pct": max((float(s["blank_max_pct"]) for s in having("blank_max_pct")), default=None),
            "first_row_ms": float(last["first_row_ms"]) if last.get("first_row_ms") else None,
            "hitch_ratio": per_second("hitch_ms", lambda s: float(s["hitch_ms"])),
            "fps": per_second("fps", lambda s: float(s["fps"]) * float(s["scroll_ms"]) / 1000),
            "fast_fps": percentile(fast, 0.5) if fast else None,
            "cpu_ms_per_swipe": sum(float(s["cpu_ms"]) for s in cpu) / len(cpu) if cpu else None,
            "memory_mb": float(last["memory_mb"]) if last.get("memory_mb") else None,
        }


def rows_table(rows):
    """Each step of the rows screen, in the order the screen takes them, with
    each app's median and p90, and the medians of its parts."""
    apps = list(dict.fromkeys(row["app"] for row in rows))
    phases = list(dict.fromkeys(row["phase"] for row in rows))
    values = defaultdict(lambda: defaultdict(list))
    for row in rows:
        for column in ("phase_ms", "renderer_ms", "native_ms"):
            if row.get(column):
                values[(row["app"], row["phase"])][column].append(float(row[column]))
    header = ["step"] + [f"{app} median / p90 (renderer, native)" for app in apps]
    print("| " + " | ".join(header) + " |")
    print("|" + "---|" * len(header))
    for phase in phases:
        cells = [phase]
        for app in apps:
            step = values[(app, phase)]
            if not step["phase_ms"]:
                cells.append("–")
                continue
            median = lambda column: f"{percentile(step[column], 0.5):.1f}" if step[column] else "–"
            cells.append(
                f"{percentile(step['phase_ms'], 0.5):.1f} / {percentile(step['phase_ms'], 0.9):.1f} "
                f"({median('renderer_ms')}, {median('native_ms')})"
            )
        print("| " + " | ".join(cells) + " |")
    runs = {app: len({(r["run"], r["timestamp"]) for r in rows if r["app"] == app}) for app in apps}
    print("\nLaunches: " + ", ".join(f"{app} {count}" for app, count in runs.items()))


def table(order, samples, metrics, failed, runs=None):
    """A Markdown table of each app's median and p90 per metric. `runs` counts
    each app's launches; without it, the longest metric's samples do."""
    header = ["app", "runs"] + [f"{m} median / p90" for m in metrics] + ["failed"]
    print("| " + " | ".join(header) + " |")
    print("|" + "---|" * len(header))
    for app in order:
        count = runs[app] if runs is not None else max((len(v) for v in samples[app].values()), default=0)
        cells = [app, str(count)]
        for metric in metrics:
            values = samples[app][metric]
            cells.append(
                f"{percentile(values, 0.5):.1f} / {percentile(values, 0.9):.1f}" if values else "–"
            )
        cells.append(str(failed[app]))
        print("| " + " | ".join(cells) + " |")


def main(paths):
    # Launch and scroll CSVs measure different things, so each kind gets its
    # own table when both are given.
    launch = (defaultdict(lambda: defaultdict(list)), defaultdict(int), [])
    # Each scroll table's samples, apps' order and launches, by its title: a
    # scroll launch can lack a metric, so its metrics' samples don't count its
    # launches.
    scrolls = {
        title: (defaultdict(lambda: defaultdict(list)), [], defaultdict(int)) for title in (SCROLLING, UNTAGGED)
    }
    # A session of every app writes AngularLynx's launches in each other app's
    # CSV, so each is counted once.
    counted = set()
    for path in paths:
        with open(path, newline="") as file:
            rows = list(csv.DictReader(file))
        if rows and "phase" in rows[0]:
            rows_table(rows)
            continue
        if rows and "swipe" in rows[0]:
            # Each launch's own table: ios_scroll.py takes a --screen per app,
            # so one CSV can hold launches of two screens.
            for launched, title, values in scroll_runs(rows):
                if (title, launched) in counted:
                    continue
                samples, order, scroll_launches = scrolls.setdefault(
                    title, (defaultdict(lambda: defaultdict(list)), [], defaultdict(int))
                )
                counted.add((title, launched))
                app = launched[0]
                if app not in order:
                    order.append(app)
                scroll_launches[app] += 1
                for metric, value in values.items():
                    if value is not None:
                        samples[app][metric].append(value)
            continue
        samples, failed, order = launch
        ordered = sorted(rows, key=lambda row: row["timestamp"])
        previous = None
        for row in ordered:
            # The launch harnesses record the app launched before each run,
            # which may be a warm-up (android_launch.py) or a run dropped over
            # --max-load that the CSV doesn't hold. Older CSVs only have the
            # row before.
            if "previous_app" in row:
                before = row["previous_app"] or None
            else:
                before = previous
            condition = "again" if row["app"] == before else "after other"
            previous = row["app"]
            if before is None:
                continue
            app = f"{row['app']} ({condition})"
            if app not in order:
                order.append(app)
            if not row.get("fully_drawn_ms"):
                failed[app] += 1
            for metric in METRICS:
                if row.get(metric):
                    samples[app][metric].append(float(row[metric]))
    several = sum(bool(order) for order in (launch[2], *(order for _, order, _ in scrolls.values()))) > 1
    for title, (samples, failed, order), metrics, runs in (
        ("Launches", launch, METRICS, None),
        *(
            (title, (samples, defaultdict(int), order), SCROLL_METRICS, launches)
            for title, (samples, order, launches) in scrolls.items()
        ),
    ):
        if not order:
            continue
        metrics = [
            m
            for m in metrics
            if m not in ("mount_ms", "fast_fps", "cpu_ms_per_swipe", *BLANK_METRICS)
            or any(samples[app][m] for app in order)
        ]
        # The app-swiped table and a busy screen's say what they are even
        # alone, since their numbers may be read beside another run's.
        if several or title not in ("Launches", SCROLLING):
            print(f"\n{title}\n")
        table(order, samples, metrics, failed, runs)


if __name__ == "__main__":
    main(sys.argv[1:])
