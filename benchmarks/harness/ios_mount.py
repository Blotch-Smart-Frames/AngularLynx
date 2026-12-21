#!/usr/bin/env python3
"""Runs the mount benchmark: each app launched on a screen of N views,
texts or images under Instruments, and timed to the app reporting the screen
drawn: from the process starting (fully_drawn_ms), and from the screen's
MountStart mark (mount_ms, ios_launch.py).

    python3 ios_mount.py --device <UDID> --rival react-native --runs 10

It builds AngularLynx and the rival app once each, with no screen of their
own, installs both on the phone (AngularLynx as
com.angularlynx.bench.angularlynx, the rival as com.angularlynx.bench.rival)
and, for each screen, launches them in turn with ios_launch.py's light
recording, naming the screen in each launch's environment (BENCH_SCREEN,
benchmarks/SPEC.md, "Benchmark screens"), appending to
../results/ios/mount-<date>-<kind>-<count>-<rival>.csv. With --installed,
the apps on the device are launched as they are: built with no screen
(build_ios_app.sh without one), as for the Pokédex.

With --simulator, --device is a booted Simulator's UDID: the apps are built
for the Simulator, installed with simctl and launched with ios_launch.py's
--simulator mode, and the CSVs go in ../results/ios-simulator, which the
website doesn't chart. A Simulator's times aren't a phone's, but within a
session they compare: track.py works out each app's cost per element from
the 1,500- and 15,000-element screens.

The Simulator differs from a phone in two ways, both because each launch
there is mostly the Simulator's own launch, 1.6-2 s, which the host holds up
by as much as a second a few launches in ten (#882):

- Its large screens have 15,000 elements, not 5,000. On the Simulator, 3,500
  more views added less than its launches' noise, and their costs came out
  below zero; 13,500 more add from about 120 ms (ReactLynx's views) to a
  second (AngularLynx's texts).
- Each kind's screens run in one session, rather than a session each:
  ios_launch.py takes each app on each of the kind's screens in turn, as four
  apps (angular-lynx:1500, react-lynx:1500 and so on), each launch naming
  its screen. The host's drift then falls on both screens alike rather than
  on one session and not the other. The rows are then split into the same
  per-screen CSVs.

track.py then takes each screen's fastest mount_ms, which leaves out the
launch before the screen (its docstring says why).

A phone keeps one session per screen, as its earlier sessions ran, so its
CSVs compare with theirs.
"""

import argparse
import csv
import datetime
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import ios_launch  # noqa: E402

SCREENS = [(kind, count) for count in (1500, 5000) for kind in ("view", "text", "image")]
SIMULATOR_SCREENS = [(kind, count) for count in (1500, 15000) for kind in ("view", "text", "image")]
OURS = "com.angularlynx.bench.angularlynx"
RIVAL = "com.angularlynx.bench.rival"


def build_and_install(device, app, bundle_id, simulator):
    """Builds the app with no screen of its own, which opens on the screen
    each launch names, and installs it."""
    build = ["sh", os.path.join(HERE, "build_ios_app.sh")]
    if simulator:
        build.append("--simulator")
    # Only stdout, the .app's path: build_ios_app.sh prints why a build
    # failed on stderr, which goes to this script's.
    built = subprocess.run(
        [*build, app, bundle_id],
        check=True,
        stdout=subprocess.PIPE,
        text=True,
    ).stdout.strip().splitlines()[-1]
    install = (
        ["xcrun", "simctl", "install", device, built]
        if simulator
        else ["xcrun", "devicectl", "device", "install", "app", "--device", device, built]
    )
    subprocess.run(install, check=True, capture_output=True)


def screen_query(kind, count):
    """A mount screen's BENCH_SCREEN, as ios_session.screen_query() has it."""
    return f"mount?kind={kind}&count={count}"


def session_apps(rival, kind, counts, label):
    """A session's apps for ios_launch.py, as (name, bundle ID, screen): each
    count's AngularLynx, then its rival, so with four, ios_launch.py's order
    rotates as well as reversing, and each follows each of the others in
    turn. Every count is one build of each app, launched on its screen.
    With label, each name is app:count, which split_session() reads, for a
    session of more than one screen."""
    return [
        (f"{name}:{count}" if label else name, bundle_id, screen_query(kind, count))
        for count in counts
        for name, bundle_id in (("angular-lynx", OURS), (rival, RIVAL))
    ]


def split_session(combined, outs, labels):
    """Splits a session's CSV, whose app column is each app and screen's
    label (angular-lynx:5000), into the per-screen CSVs ios_launch.py would
    have written: outs maps a count to its CSV, labels a label to its (app,
    count). The app column goes back to the app's name, as the report and
    summarize.py read it: each CSV is then one screen's. android_mount.py
    splits android_launch.py's sessions with it too, each screen a build
    under a package of its own: it reads the columns from the session's own
    header. A previous_app that's the same label becomes its app's name, so
    summarize.py still counts that launch as following its own app on its
    own screen; any other, the same app's other screen included, stays a
    label, because that launch followed another process."""
    with open(combined, newline="") as file:
        reader = csv.DictReader(file)
        fields = reader.fieldnames or []
        rows = list(reader)
    by_count = {count: [] for count in outs}
    for row in rows:
        app, count = labels[row["app"]]
        previous = row.get("previous_app", "")
        by_count[count].append({**row, "app": app, "previous_app": app if previous == row["app"] else previous})
    # As the launch harnesses check before appending: a CSV with other
    # columns would get each value under the wrong heading. Before writing
    # any, so a refusal leaves every CSV as it was.
    check_outs(outs.values(), fields)
    for count, out in outs.items():
        new_file = not os.path.exists(out) or os.path.getsize(out) == 0
        with open(out, "a", newline="") as file:
            writer = csv.DictWriter(file, fieldnames=fields)
            if new_file:
                writer.writeheader()
            writer.writerows(by_count[count])


def check_outs(outs, fields):
    """Refuses a per-screen CSV that already has other columns than fields,
    as split_session() would. The mount harnesses call it before a session
    too: a launch harness checks its own --out before its first launch, but
    a session's goes to a new file, so a day's CSV from an older harness
    would otherwise be found only once the session is over."""
    for out in outs:
        if os.path.exists(out) and os.path.getsize(out) > 0:
            with open(out, newline="") as existing:
                header = next(csv.reader(existing), [])
            if header != list(fields):
                raise SystemExit(f"{out} has other columns than this session's: move it out of the way")


def split_or_keep(combined, outs, labels, keep):
    """split_session(), which, if it fails, first copies the session's CSV
    to keep and says so: the session's CSV is in a temporary folder, and its
    rows are the session's only copy. If keep is taken, by an earlier
    session that failed the same way, the copy goes to keep-2.csv (or -3,
    and so on) rather than replacing it."""
    try:
        split_session(combined, outs, labels)
    except BaseException:
        stem, extension = os.path.splitext(keep)
        number = 1
        while os.path.exists(keep):
            number += 1
            keep = f"{stem}-{number}{extension}"
        shutil.copyfile(combined, keep)
        print(f"The session's rows weren't split: they're kept in {keep}", file=sys.stderr, flush=True)
        raise


def launch_command(args, apps, out, mode):
    """ios_launch.py's command for a session of apps (session_apps())."""
    return [
        sys.executable, "-u", os.path.join(HERE, "ios_launch.py"),
        "--device", args.device,
        "--runs", str(args.runs),
        *mode,
        *[arg for name, bundle_id, _ in apps for arg in ("--app", f"{name}={bundle_id}")],
        *[arg for name, _, screen in apps for arg in ("--screen", f"{name}={screen}")],
        "--out", out,
    ]


def launch(args, apps, out, mode):
    subprocess.run(launch_command(args, apps, out, mode), check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--device", required=True)
    parser.add_argument("--rival", required=True, help="a folder in ../apps")
    parser.add_argument("--runs", type=int, default=10, help="launches per app and screen")
    parser.add_argument(
        "--screens",
        help="kind:count,... (default: each kind at 1,500 and 5,000, or with --simulator 1,500 and 15,000)",
    )
    parser.add_argument("--simulator", action="store_true", help="--device is a booted iOS Simulator")
    parser.add_argument(
        "--installed",
        action="store_true",
        help="launch the apps installed on the device, built with no screen, rather than build them",
    )
    parser.add_argument("--max-load", help="passed to ios_launch.py")
    parser.add_argument("--max-wait", help="passed to ios_launch.py")
    parser.add_argument("--no-thermal", action="store_true", help="passed to ios_launch.py")
    args = parser.parse_args()
    screens = (
        [(s.split(":")[0], int(s.split(":")[1])) for s in args.screens.split(",")]
        if args.screens
        else SIMULATOR_SCREENS if args.simulator else SCREENS
    )
    date = datetime.date.today().isoformat()
    results = "ios-simulator" if args.simulator else "ios"

    def csv_for(kind, count):
        return os.path.join(HERE, "..", "results", results, f"mount-{date}-{kind}-{count}-{args.rival}.csv")

    # The Simulator mode is always the light recording.
    mode = ["--simulator"] if args.simulator else ["--light"]
    if args.max_load:
        mode += ["--max-load", args.max_load]
    if args.max_wait:
        mode += ["--max-wait", args.max_wait]
    if args.no_thermal:
        mode.append("--no-thermal")
    if args.simulator:
        # Every kind's CSVs before the first build: a session's goes to a
        # new file, so ios_launch.py can't refuse one of the day's CSVs from
        # an older harness, and split_session() would only find it after
        # the runs.
        check_outs([csv_for(kind, count) for kind, count in screens], ios_launch.FIELDS)
    # One build of each app opens on every screen, named at launch.
    if not args.installed:
        for name, bundle_id in (("angular-lynx", OURS), (args.rival, RIVAL)):
            print(f"== {name}: building", flush=True)
            build_and_install(args.device, name, bundle_id, args.simulator)
    if not args.simulator:
        for kind, count in screens:
            print(f"== {screen_query(kind, count)}: launching", flush=True)
            launch(args, session_apps(args.rival, kind, [count], label=False), csv_for(kind, count), mode)
        return
    # One session per kind, in the order the kinds first come in --screens.
    kinds = list(dict.fromkeys(kind for kind, _ in screens))
    for kind in kinds:
        counts = [count for k, count in screens if k == kind]
        apps = session_apps(args.rival, kind, counts, label=True)
        labels = {name: (name.split(":")[0], int(name.split(":")[1])) for name, _, _ in apps}
        print(f"== {kind}: launching {', '.join(name for name, _, _ in apps)}", flush=True)
        folder = os.path.join(HERE, "..", "results", results)
        os.makedirs(folder, exist_ok=True)
        outs = {count: csv_for(kind, count) for count in counts}
        with tempfile.TemporaryDirectory() as work:
            combined = os.path.join(work, f"mount-{date}-{kind}-{args.rival}.csv")
            try:
                launch(args, apps, combined, mode)
            finally:
                # What a session measured before it failed is still kept,
                # as ios_launch.py's own rows are.
                if os.path.exists(combined):
                    # Not named mount-*, which track.py would read.
                    keep = os.path.join(folder, f"session-{date}-{kind}-{args.rival}.csv")
                    split_or_keep(combined, outs, labels, keep)


if __name__ == "__main__":
    main()
