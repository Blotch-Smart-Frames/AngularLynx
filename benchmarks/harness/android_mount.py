#!/usr/bin/env python3
"""Runs the mount benchmark on an Android emulator (or a phone): each app
launched with adb on a screen of N views, texts or images, and timed to the
app reporting the screen drawn: from the launch starting (fully_drawn_ms),
and from the screen's MountStart mark (mount_ms, android_launch.py). The
Android counterpart of ios_mount.py.

    python3 android_mount.py --device emulator-5554 --rival react-lynx --runs 10

AngularLynx and each --rival (a folder in ../apps; name several with commas)
are built once (build_android_app.sh) and installed under the application
IDs of APP_IDS, the same builds as the Pokédex's, unless --no-build says
they're installed already. Each launch names the screen it opens on
(android_launch.py --screen).

Each kind's screens run in one session, as on the iOS Simulator (#882):
android_launch.py launches every app on both counts in turn, so the host's
or the phone's drift falls on every app and both screens alike, rather than
on one session and not the other. The session's rows are split into one CSV
per screen, ../results/android-emulator/mount-<date>-<kind>-<count>-<rival>.csv,
or ../results/android/... with --phone (or --out-dir), with the app column
back to the app's name. With several rivals, one CSV holds them all and is
named -all.

On the emulator, the large screens have 15,000 elements, not 5,000 (#904).
With 3,500 elements between the two screens, ReactLynx's took only
88-164 ms there, so a few milliseconds of the emulator's scheduling were
several percent of a cost, and its costs spread over ±13-22% where
AngularLynx's came within ±4%. A phone keeps 5,000, as the iPhone does.

Each app's cost per element is (fastest large mount - fastest 1,500-element
mount) / the elements between them, from mount_ms, which leaves out the
emulator's launch before the screen, as track.py works it out on the
Simulator (#892): the difference of two whole launches is mostly the
emulator's own start, which the host holds up by different amounts. The
fastest rather than the median, because the host only ever adds time. It
prints them at the end.
"""

import argparse
import csv
import datetime
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from android_launch import FIELDS, find_adb  # noqa: E402
from ios_mount import check_outs, split_or_keep, split_session  # noqa: E402,F401
from track import app_fastest  # noqa: E402

KINDS = ("view", "text", "image")
EMULATOR_SCREENS = [(kind, count) for count in (1500, 15000) for kind in KINDS]
PHONE_SCREENS = [(kind, count) for count in (1500, 5000) for kind in KINDS]
OURS = "angular-lynx"
# Each app's application ID on a device, one per app, so every app stays
# installed beside the others.
APP_IDS = {
    app: f"com.angularlynx.bench.{suffix}"
    for app, suffix in {
        OURS: "angularlynx",
        "react-lynx": "reactlynx",
        "react-native": "reactnative",
        "react-native-0.88": "reactnative88",
        "angular-native": "angularnative",
        "nativescript-angular": "nativescript",
        "ionic-angular": "ionic",
        "flutter": "flutter",
    }.items()
}


def build_and_install(adb, device, app, app_id):
    built = subprocess.run(
        ["sh", os.path.join(HERE, "build_android_app.sh"), app, app_id],
        check=True,
        # Only stdout, the .apk's path: a failed build says where its log is
        # on stderr, which has to reach the terminal.
        stdout=subprocess.PIPE,
        text=True,
    ).stdout.strip().splitlines()[-1]
    subprocess.run([adb, "-s", device, "install", "-r", built], check=True, capture_output=True)


def session_apps(rivals, kind, counts):
    """A kind's session: every app on every count, as (label, application ID)
    in the order android_launch.py takes them, each label's screen, and each
    label's (app, count), for split_session. All the apps on one count and
    then on the next, so no app is launched twice in a row; and
    android_launch.py's order rotates as well as reversing, so each launch
    follows different ones from run to run."""
    apps, screens, labels = [], {}, {}
    for count in counts:
        for name in (OURS, *rivals):
            label = f"{name}:{count}"
            apps.append((label, APP_IDS[name]))
            screens[label] = f"mount?kind={kind}&count={count}"
            labels[label] = (name, count)
    return apps, screens, labels


def costs(rows_by_screen, apps):
    """Each kind's cost per element for each app, in microseconds, from the
    fastest mount_ms of the kind's smallest and largest screens
    (rows_by_screen maps (kind, count) to their CSV rows), or None where
    either has no mount."""
    result = {}
    for kind in sorted({kind for kind, _ in rows_by_screen}):
        sizes = sorted(count for k, count in rows_by_screen if k == kind)
        if len(sizes) < 2:
            continue
        small, large = sizes[0], sizes[-1]
        for app in apps:
            a = app_fastest(rows_by_screen[(kind, small)], app, "mount_ms")
            b = app_fastest(rows_by_screen[(kind, large)], app, "mount_ms")
            result[(kind, app)] = (b - a) / (large - small) * 1000 if a is not None and b is not None else None
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--device", required=True, help="the emulator's or phone's serial (adb devices)")
    parser.add_argument(
        "--rival",
        required=True,
        help="a folder in ../apps that build_android_app.sh builds, or several with commas between them",
    )
    parser.add_argument(
        "--no-build",
        action="store_true",
        help="the apps are installed already, under APP_IDS' application IDs",
    )
    parser.add_argument("--runs", type=int, default=10, help="launches per app and screen")
    parser.add_argument(
        "--screens",
        help="kind:count,... (default: each kind at 1,500 and 15,000, or with --phone 1,500 and 5,000)",
    )
    parser.add_argument("--phone", action="store_true", help="write to ../results/android, not android-emulator")
    parser.add_argument("--max-load", help="passed to android_launch.py")
    parser.add_argument("--drawn-within", help="passed to android_launch.py")
    parser.add_argument(
        "--out-dir",
        help="where the CSVs go (default ../results/android-emulator, or ../results/android with --phone): "
        "another folder for a second session on the same day, whose CSVs would otherwise be appended to",
    )
    args = parser.parse_args()
    screens = (
        [(s.split(":")[0], int(s.split(":")[1])) for s in args.screens.split(",")]
        if args.screens
        else PHONE_SCREENS if args.phone else EMULATOR_SCREENS
    )
    rivals = args.rival.split(",")
    unknown = [name for name in rivals if name not in APP_IDS or name == OURS]
    if unknown:
        parser.error(f"--rival takes {', '.join(name for name in APP_IDS if name != OURS)}, not {', '.join(unknown)}")
    named = rivals[0] if len(rivals) == 1 else "all"
    adb = find_adb()
    date = datetime.date.today().isoformat()
    folder = args.out_dir or os.path.join(HERE, "..", "results", "android" if args.phone else "android-emulator")
    os.makedirs(folder, exist_ok=True)
    extra = ["--max-load", args.max_load] if args.max_load else []
    if args.drawn_within:
        extra += ["--drawn-within", args.drawn_within]
    outs = {}
    kinds = list(dict.fromkeys(kind for kind, _ in screens))

    def csv_for(kind, count):
        return os.path.join(folder, f"mount-{date}-{kind}-{count}-{named}.csv")

    # Every CSV before the first build: a session's goes to a new
    # file, so android_launch.py can't refuse one of the day's CSVs from an
    # older harness, and split_session() would only find it after the runs.
    check_outs([csv_for(kind, count) for kind, count in screens], FIELDS)
    if not args.no_build:
        for name in (OURS, *rivals):
            print(f"== building {name}", flush=True)
            build_and_install(adb, args.device, name, APP_IDS[name])
    # One session per kind, in the order the kinds first come in --screens.
    for kind in kinds:
        counts = [count for k, count in screens if k == kind]
        apps, opens_on, labels = session_apps(rivals, kind, counts)
        print(f"== {kind}: {', '.join(str(count) for count in counts)} elements", flush=True)
        kind_outs = {count: csv_for(kind, count) for count in counts}
        outs.update({(kind, count): out for count, out in kind_outs.items()})
        with tempfile.TemporaryDirectory() as work:
            combined = os.path.join(work, f"mount-{date}-{kind}-{named}.csv")
            try:
                subprocess.run(
                    [
                        sys.executable, "-u", os.path.join(HERE, "android_launch.py"),
                        "--device", args.device,
                        "--runs", str(args.runs),
                        *extra,
                        *[arg for label, app_id in apps for arg in ("--app", f"{label}={app_id}")],
                        *[arg for label, screen in opens_on.items() for arg in ("--screen", f"{label}={screen}")],
                        "--out", combined,
                    ],
                    check=True,
                )
            finally:
                # What a session measured before it failed is still kept,
                # as android_launch.py's own rows are.
                if os.path.exists(combined):
                    # Not named mount-*, which track.py reads.
                    keep = os.path.join(folder, f"session-{date}-{kind}-{named}.csv")
                    split_or_keep(combined, kind_outs, labels, keep)
    rows = {}
    for screen, out in outs.items():
        with open(out, newline="") as file:
            rows[screen] = list(csv.DictReader(file))
    for (kind, app), cost in costs(rows, (OURS, *rivals)).items():
        print(f"{app:>20} per {kind}: {f'{cost:.1f} µs' if cost is not None else 'no mount_ms'}", flush=True)


if __name__ == "__main__":
    main()
