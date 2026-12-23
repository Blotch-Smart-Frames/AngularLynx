#!/usr/bin/env python3
"""A short session on the iPhone, to see whether AngularLynx got slower since
the last one (issue #1670): AngularLynx and ReactLynx only, their launches,
the six mount screens and scrolling, then a comparison with the last short
session.

    python3 ios_short.py run --device <UDID> --builds <folder>
    python3 ios_short.py compare

`run` is ios_session.py's session with fewer apps and measures, so it takes
turns, stops early and carries on after an interruption as that does (run it
again with the same --date). `compare` prints the comparison again, from the
CSVs, with no phone.

Run it by hand only. It needs somebody's own phone, plugged in, unlocked and
left alone, so a person decides when: don't put it in CI, a schedule or a
release check.

**ReactLynx is the control.** The phone varies from one sitting to the next,
and AngularLynx's times with it, so what's compared is AngularLynx's median
divided by ReactLynx's, which the same sitting moves alike.

**What counts as a change.** Each session's ratio comes from a handful of
runs, so it would move a little if the session were made again. The runs are
drawn again at random, a few thousand times (a bootstrap), and the middle 95%
of what the ratio's change comes to is its spread. A change is called one only
when that interval leaves out zero. With about 17 rows, one of them will do so
by chance in most comparisons, so take a single small change as a reason to
measure again, not as a finding.

The results go to results/ios-short, not results/ios: the Benchmarks page and
summarize.py's examples read that one, and a short session must never replace
a full one's numbers there.
"""

import argparse
import csv
import datetime
import glob
import os
import random
import statistics
import sys

import ios_session

HERE = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(HERE, "..", "results", "ios-short")
APP, CONTROL = "angular-lynx", "react-lynx"
# Not blank (the busy scroll runs), which heats the phone, nor rows, which
# ReactLynx's app doesn't have.
MEASURES = "launch,mount,scroll"
# Enough for the interval's ends to stay put to about a tenth of a percent.
DRAWS = 4000

# What each measure's CSV is compared on: the label, the column and its unit.
# Not the frame rate or the hitches: both apps scroll at the phone's own rate
# with next to no hitches, so their ratio would only show noise, or divide by
# zero. They're printed beside, as they are.
LAUNCH = [
    ("first frame", "first_frame_ms", "ms"),
    ("fully drawn", "fully_drawn_ms", "ms"),
    ("memory", "memory_mb", "MB"),
]
MOUNT = [("mount", "mount_ms", "ms")]
SCROLL = [
    ("CPU per swipe", "cpu_ms", "ms"),
    ("memory", "memory_mb", "MB"),
    ("frames per second", "fps", "fps"),
    ("hitches", "hitch_ratio", "ms/s"),
]
AS_THEY_ARE = {"fps", "hitch_ratio"}


def number(text):
    try:
        return float(text)
    except (TypeError, ValueError):
        return None


def runs_of(path, column):
    """Each app's values in one of a session's CSVs, one per run. A scroll
    run's is the median of its swipes: they share a launch, so they're one
    sample of how the app scrolls, not ten."""
    runs = {APP: {}, CONTROL: {}}
    with open(path, newline="") as file:
        for row in csv.DictReader(file):
            value = number(row.get(column))
            if row["app"] in runs and value is not None:
                runs[row["app"]].setdefault(row["run"], []).append(value)
    return {app: [statistics.median(values) for values in by_run.values()] for app, by_run in runs.items()}


def change_of(last, now, draws=DRAWS):
    """How AngularLynx's ratio to ReactLynx moved between two sessions' runs
    (runs_of), as a fraction, with the ends of its 95% interval. None if a
    value isn't above zero, which has no ratio."""
    samples = [session[app] for session in (now, last) for app in (APP, CONTROL)]
    if any(not values or min(values) <= 0 for values in samples):
        return None

    def change(medians):
        return (medians[0] / medians[1]) / (medians[2] / medians[3]) - 1

    # Seeded, so the same CSVs always give the same answer.
    generator = random.Random(1670)
    drawn = sorted(
        change([statistics.median(generator.choices(values, k=len(values))) for values in samples])
        for _ in range(draws)
    )
    return (
        change([statistics.median(values) for values in samples]),
        drawn[int(draws * 0.025)],
        drawn[int(draws * 0.975)],
    )


def measurements(folder):
    """What a session's folder holds: (CSV name, label, column, unit)."""
    names = [os.path.splitext(os.path.basename(path))[0] for path in glob.glob(os.path.join(folder, "*.csv"))]
    mounts = sorted(
        (name for name in names if name.startswith("mount-")),
        key=lambda name: (name.split("-")[1], int(name.split("-")[2])),
    )
    listed = [("launch", LAUNCH)] + [(name, MOUNT) for name in mounts] + [("scroll", SCROLL)]
    return [(name, *metric) for name, metrics in listed if name in names for metric in metrics]


def sessions(out_dir):
    """The short sessions' folders, oldest first."""
    return sorted(
        path for path in glob.glob(os.path.join(out_dir, "session-*")) if glob.glob(os.path.join(path, "*.csv"))
    )


def previous(folder, out_dir):
    """The last short session before this one, or None."""
    here = os.path.basename(os.path.normpath(folder))
    earlier = [path for path in sessions(out_dir) if os.path.basename(path) < here]
    return earlier[-1] if earlier else None


def cells(values, column):
    """A session's three cells: each app's median, and their ratio."""
    if not values[APP] or not values[CONTROL]:
        return ["-", "-", "-"]
    ours, control = statistics.median(values[APP]), statistics.median(values[CONTROL])
    ratio = "-" if column in AS_THEY_ARE or control <= 0 else f"{ours / control:.2f}"
    return [f"{ours:.1f}", f"{control:.1f}", ratio]


def report(folder, last):
    """The comparison as Markdown: a row per measurement."""
    name = os.path.basename(os.path.normpath(folder))
    if last is None:
        lines = [
            f"No short session before {name} to compare it with: the next one is compared with it.",
            "",
            "| Measurement | AngularLynx | ReactLynx | Ratio |",
            "| --- | ---: | ---: | ---: |",
        ]
    else:
        lines = [
            f"{name}, compared with {os.path.basename(os.path.normpath(last))}. A ratio is AngularLynx's median "
            "divided by ReactLynx's, so a larger one is slower, or more memory.",
            "",
            "| Measurement | AngularLynx | ReactLynx | Ratio | Last ratio | Change | 95% interval | More than the spread |",
            "| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |",
        ]
    for csv_name, label, column, unit in measurements(folder):
        now = runs_of(os.path.join(folder, f"{csv_name}.csv"), column)
        row = [f"{csv_name}: {label} ({unit})", *cells(now, column)]
        if last is not None:
            path = os.path.join(last, f"{csv_name}.csv")
            before = runs_of(path, column) if os.path.exists(path) else {APP: [], CONTROL: []}
            row.append(cells(before, column)[2])
            moved = None if column in AS_THEY_ARE else change_of(before, now)
            if moved is None:
                row += ["-", "-", "-"]
            else:
                change, low, high = moved
                sure = low > 0 or high < 0
                verdict = ("yes, slower" if change > 0 else "yes, faster") if unit == "ms" else "yes"
                row += [f"{change:+.1%}", f"{low:+.1%} to {high:+.1%}", verdict if sure else "no"]
        lines.append("| " + " | ".join(row) + " |")
    return "\n".join(lines)


def folder_of(out_dir, date):
    return os.path.join(out_dir, f"session-{date}")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    running = commands.add_parser("run", help="the session, then the comparison")
    running.add_argument("--device", required=True, help="the iPhone's UDID")
    running.add_argument("--builds", required=True, help="the folder of builds (ios_session.py build)")
    comparing = commands.add_parser("compare", help="the comparison alone, from the CSVs")
    for command in (running, comparing):
        command.add_argument("--out-dir", default=OUT_DIR, help="where the sessions are (default ../results/ios-short)")
    running.add_argument(
        "--date",
        default=datetime.date.today().isoformat(),
        help="the session's folder, session-<date>, which it carries on from (default: today)",
    )
    comparing.add_argument("--date", help="the session to compare (default: the last one)")
    args = parser.parse_args(argv)

    if args.command == "run":
        ios_session.main([
            "run",
            "--device", args.device,
            "--builds", args.builds,
            "--apps", f"{APP},{CONTROL}",
            "--measures", MEASURES,
            "--out-dir", args.out_dir,
            "--date", args.date,
            "--no-export",
        ])
        folder = folder_of(args.out_dir, args.date)
    elif args.date:
        folder = folder_of(args.out_dir, args.date)
    else:
        found = sessions(args.out_dir)
        if not found:
            raise SystemExit(f"no short session in {args.out_dir} yet")
        folder = found[-1]
    if not measurements(folder):
        raise SystemExit(f"{folder} holds no measurements")
    print(report(folder, previous(folder, args.out_dir)))


if __name__ == "__main__":
    main()
