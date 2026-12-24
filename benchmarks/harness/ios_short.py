#!/usr/bin/env python3
"""A short session on the iPhone, to see whether AngularLynx got slower since
the last one (issue #1670): AngularLynx and ReactLynx only, their launches,
the six mount screens and scrolling, then a comparison with the last short
session.

    python3 ios_short.py run --device <UDID> --builds <folder>
    python3 ios_short.py compare
    python3 ios_short.py compare --full

`run` is ios_session.py's session with fewer apps and measures, so it takes
turns, stops early and carries on after an interruption as that does (run it
again with the same --date). `compare` prints the comparison again, from the
CSVs, with no phone. With --full, each row is compared with the last full
session that measured both apps, from the Benchmarks page's CSVs.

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

**Rows timed by different methods aren't judged.** Instruments slows the apps
it records, so a launch it timed doesn't compare with one the app timed
itself, and a scroll test that swiped the app's list counted some of XCTest's
own work. Such a row says so in place of a verdict.

**Only a finished session is compared with.** `run` marks one (FINISHED) once
every measurement has had its runs, so one that stopped halfway and was never
carried on doesn't become the next session's baseline.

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
FULL_DIR = os.path.join(HERE, "..", "results", "ios")
# How a session timed its launches and mounts: ios_session.py has each app do
# it, and the scripts before it (ios_launch.py, ios_mount.py) record with
# Instruments. Their CSVs have the same columns, so it's told from where the
# CSV is (last_full).
ITSELF, INSTRUMENTS = "by the app itself", "with Instruments"
APP, CONTROL = "angular-lynx", "react-lynx"
# Not blank (the busy scroll runs), which heats the phone, nor rows, which
# ReactLynx's app doesn't have.
MEASURES = "launch,mount,scroll"
# The file in a session's folder that says it ran to its end.
FINISHED = "finished.txt"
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


def stopped_runs(rows):
    """The scroll runs whose list hardly moved, as (app, run): it stood at its
    end, so its swipes only bounced and cost next to nothing (#1673). A run's
    scroll time is the phone's own deceleration, about 2.5 s in both apps, so
    half of the usual is far from any real one."""
    times = {}
    for row in rows:
        value = number(row.get("scroll_ms"))
        if value is not None:
            times.setdefault((row["app"], row["run"]), []).append(value)
    medians = {run: statistics.median(values) for run, values in times.items()}
    usual = statistics.median(medians.values()) if medians else 0
    return {run for run, value in medians.items() if value < usual / 2}


def records_installs(rows):
    """Whether every scroll run says where it comes after its install."""
    return all(row.get(ios_session.INSTALL_RUN) for row in rows)


def runs_of(path, column):
    """Each app's values in one of a session's CSVs, one per run, in groups of
    runs that are alike.

    Launches are one group. A scroll run's value is the median of its swipes:
    they share a launch, so they're one sample of how the app scrolls, not
    ten. And scroll runs are two groups, the first after each install and the
    ones after it, since the first costs about 20% more CPU, in both apps: a
    median over both jumps from one to the other with the number of runs. A CSV
    from before ios_session.py recorded which is which (INSTALL_RUN) has them
    in one group, and report() doesn't judge it."""
    with open(path, newline="") as file:
        rows = [row for row in csv.DictReader(file) if row["app"] in (APP, CONTROL)]
    scrolls = bool(rows) and "swipe" in rows[0]
    stopped = stopped_runs(rows) if scrolls else set()
    split = scrolls and records_installs(rows)
    runs = {APP: {}, CONTROL: {}}
    for row in rows:
        value = number(row.get(column))
        if value is not None and (row["app"], row["run"]) not in stopped:
            runs[row["app"]].setdefault((row["run"], split and row[ios_session.INSTALL_RUN] == "1"), []).append(value)
    groups = {}
    for app, by_run in runs.items():
        values = [(first, statistics.median(swipes)) for (_, first), swipes in by_run.items()]
        groups[app] = [[value for is_first, value in values if is_first == first] for first in ((True, False) if split else (False,))]
    return groups


def center(groups):
    """An app's value: its median, or the mean of its groups' medians. None if
    a group is empty, as the others alone would be another measurement."""
    if not all(groups):
        return None
    return statistics.mean(statistics.median(group) for group in groups)


def change_of(last, now, draws=DRAWS):
    """How AngularLynx's ratio to ReactLynx moved between two sessions' runs
    (runs_of), as a fraction, with the ends of its 95% interval. None if a
    value is missing or isn't above zero, which has no ratio."""
    samples = [session[app] for session in (now, last) for app in (APP, CONTROL)]
    if any(not group or min(group) <= 0 for groups in samples for group in groups):
        return None

    def change(values):
        return (values[0] / values[1]) / (values[2] / values[3]) - 1

    # Seeded, so the same CSVs always give the same answer.
    generator = random.Random(1670)
    drawn = sorted(
        change([center([generator.choices(group, k=len(group)) for group in groups]) for groups in samples])
        for _ in range(draws)
    )
    return (
        change([center(groups) for groups in samples]),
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


def finished(folder):
    return os.path.exists(os.path.join(folder, FINISHED))


def previous(folder, out_dir):
    """The last finished short session before this one, or None."""
    here = os.path.basename(os.path.normpath(folder))
    earlier = [path for path in sessions(out_dir) if os.path.basename(path) < here and finished(path)]
    return earlier[-1] if earlier else None


def cells(values, column):
    """A session's three cells: each app's value, and their ratio."""
    ours, control = center(values[APP]), center(values[CONTROL])
    if ours is None or control is None:
        return ["-" if value is None else f"{value:.1f}" for value in (ours, control)] + ["-"]
    ratio = "-" if column in AS_THEY_ARE or control <= 0 else f"{ours / control:.2f}"
    return [f"{ours:.1f}", f"{control:.1f}", ratio]


def left_out(path, session):
    """A line for each run of a scroll CSV that the comparison leaves out."""
    if not os.path.exists(path):
        return []
    with open(path, newline="") as file:
        stopped = stopped_runs([row for row in csv.DictReader(file) if row["app"] in (APP, CONTROL)])
    return [
        f"Left out of {session}: {app}'s scroll run {run}, whose list stopped at its end (#1673)."
        for app, run in sorted(stopped)
    ]


def both_apps_runs(path):
    """The runs in a CSV that has both apps, as (app, run, timestamp), or an
    empty set: ios_session.py exports a session without AngularLynx too."""
    if not os.path.exists(path):
        return set()
    with open(path, newline="") as file:
        runs = {(row["app"], row["run"], row.get("timestamp")) for row in csv.DictReader(file)}
    runs = {run for run in runs if run[0] in (APP, CONTROL)}
    return runs if {app for app, _, _ in runs} == {APP, CONTROL} else set()


def method_of(path, csv_name, timed_by):
    """How a CSV's numbers were measured, in words that differ if the
    methods do."""
    if csv_name != "scroll":
        return f"measured {timed_by}"
    with open(path, newline="") as file:
        first = next(csv.DictReader(file), {})
    # The column came with #1644: every run before it swiped the list.
    return f"measured swiping the {first.get('swiped') or 'list'}"


def marks_installs(path):
    """Whether a scroll CSV's runs can be compared by their place after an
    install (runs_of)."""
    with open(path, newline="") as file:
        return records_installs([row for row in csv.DictReader(file) if row["app"] in (APP, CONTROL)])


def last_short(folder):
    """Finds each measurement in the short session before: (path, its
    session's name, how it was timed), or None."""

    def find(csv_name):
        path = os.path.join(folder, f"{csv_name}.csv")
        return (path, os.path.basename(os.path.normpath(folder)), ITSELF) if os.path.exists(path) else None

    return find


def last_full(full_dir):
    """Finds each measurement in the last full session that made it with both
    apps, as last_short does. The page's CSVs are named after the rival, and
    each measurement can come from another day."""

    def find(csv_name):
        kind, _, screen = csv_name.partition("-")
        # mount-<date>-<screen>-react-lynx.csv, launch-<date>-react-lynx.csv
        ending = f"-{screen}-{CONTROL}.csv" if screen else f"-{CONTROL}.csv"
        pattern = os.path.join(full_dir, f"{kind}-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]{ending}")
        found = sorted(path for path in glob.glob(pattern) if both_apps_runs(path))
        if not found:
            return None
        date = os.path.basename(found[-1])[len(kind) + 1 :][:10]
        # A CSV that ios_session.py made has its runs in that day's session
        # folder too. The runs, not only a CSV of that name: split_for_website
        # leaves an older script's CSV from the same day alone.
        by_session = both_apps_runs(found[-1]) <= both_apps_runs(
            os.path.join(full_dir, f"session-{date}", f"{csv_name}.csv")
        )
        return found[-1], f"full session {date}", ITSELF if by_session else INSTRUMENTS

    return find


def report(folder, find=None):
    """The comparison as Markdown: a row per measurement. find gives the last
    session's CSV of each (last_short, last_full); without it there's nothing
    to compare with."""
    name = os.path.basename(os.path.normpath(folder))
    if find is None:
        lines = [
            f"No short session before {name} to compare it with: the next one is compared with it. "
            "`compare --full` compares it with the last full session.",
            "",
            "| Measurement | AngularLynx | ReactLynx | Ratio |",
            "| --- | ---: | ---: | ---: |",
        ]
    else:
        lines = [
            f"{name}, compared with the last session that made each measurement. A ratio is AngularLynx's value "
            "divided by ReactLynx's, so it also moves when only ReactLynx's does: look at both apps' values.",
            "",
            "| Measurement | AngularLynx | ReactLynx | Ratio | Last AngularLynx | Last ReactLynx | Last ratio "
            "| Change | 95% interval | More than the spread | Last session |",
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |",
        ]
    notes = left_out(os.path.join(folder, "scroll.csv"), name)
    if not finished(folder):
        notes.insert(0, f"{name} isn't finished: run it again with its --date to carry it on.")
    differ = False
    for csv_name, label, column, unit in measurements(folder):
        path = os.path.join(folder, f"{csv_name}.csv")
        now = runs_of(path, column)
        row = [f"{csv_name}: {label} ({unit})", *cells(now, column)]
        if find is not None:
            last = find(csv_name)
            if last is None:
                row += ["-"] * 7
            else:
                last_path, session, timed_by = last
                before = runs_of(last_path, column)
                row += cells(before, column)
                moved = None if column in AS_THEY_ARE else change_of(before, now)
                methods = method_of(last_path, csv_name, timed_by), method_of(path, csv_name, ITSELF)
                change, interval, verdict = "-", "-", "-"
                if moved is not None:
                    middle, low, high = moved
                    change, interval = f"{middle:+.1%}", f"{low:+.1%} to {high:+.1%}"
                    verdict = ("yes, up" if middle > 0 else "yes, down") if low > 0 or high < 0 else "no"
                if methods[0] != methods[1]:
                    differ = True
                    verdict = f"not judged: {methods[0]} then, {methods[1]} now"
                elif csv_name == "scroll" and not (marks_installs(last_path) and marks_installs(path)):
                    verdict = "not judged: the first runs after an install aren't marked"
                row += [change, interval, verdict, session]
                if csv_name == "scroll":
                    notes += [note for note in left_out(last_path, session) if note not in notes]
        lines.append("| " + " | ".join(row) + " |")
    if differ:
        notes.insert(
            0,
            "Some rows' two sessions were measured by different methods, so their change can come from the method "
            "alone. They aren't judged.",
        )
    return "\n".join(lines + ([""] + notes if notes else []))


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
    comparing.add_argument(
        "--full",
        action="store_true",
        help="compare each row with the last full session that measured both apps, not with the last short one",
    )
    comparing.add_argument("--full-dir", default=FULL_DIR, help="where the full sessions are (default ../results/ios)")
    args = parser.parse_args(argv)

    if args.command == "run":
        given_up = ios_session.main([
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
        # Only reached at the session's end: ios_session.py raises when it
        # stops before that. A session can also end without an app's scrolling,
        # when its build measures none.
        if not given_up:
            with open(os.path.join(folder, FINISHED), "w") as file:
                file.write(
                    "Every measurement had its runs. ios_short.py compares only with sessions that have this file.\n"
                )
    elif args.date:
        folder = folder_of(args.out_dir, args.date)
    else:
        found = sessions(args.out_dir)
        if not found:
            raise SystemExit(f"no short session in {args.out_dir} yet")
        folder = found[-1]
    if not measurements(folder):
        raise SystemExit(f"{folder} holds no measurements")
    if args.command == "compare" and args.full:
        find = last_full(args.full_dir)
    else:
        last = previous(folder, args.out_dir)
        find = last_short(last) if last else None
    print(report(folder, find))


if __name__ == "__main__":
    main()
