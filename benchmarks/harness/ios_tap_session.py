#!/usr/bin/env python3
"""Runs the tap benchmarks for AngularLynx and one other app: builds both
apps once, with no screen of their own, and for each benchmark runs
ios_tap.py, which installs them one at a time beside the tapper's runner (a
free Apple team can have three apps on a phone) and launches each on the
benchmark's screen, named in its environment (BENCH_SCREEN).

    python3 ios_tap_session.py --device <UDID> --rival react-lynx --runs 10
    python3 ios_tap_session.py --device <UDID> --rival react-lynx --handler main-thread

- tap, update and busy: the apps launched on that screen.
- first-tap: the Pokédex, a launch that names no screen.

`--handler main-thread` launches ReactLynx's screens with its main-thread
handlers (`tap?handler=main-thread`, SPEC.md), and its Pokédex with a
main-thread heart (`?handler=main-thread`) for the first tap. AngularLynx is
installed as com.angularlynx.bench.angularlynx and the rival as
com.angularlynx.bench.rival, as for the mount benchmark, and the results are appended to
../results/ios/<bench>-<date>-<rival>[-main-thread].csv.
"""

import argparse
import datetime
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ios_mount import HERE, OURS, RIVAL  # noqa: E402
from ios_tap import SCREENS as BENCHES  # noqa: E402


def build(app, bundle_id):
    """Builds the app for the phone with no screen of its own, which opens on
    the screen each launch names, and returns its .app."""
    return subprocess.run(
        ["sh", os.path.join(HERE, "build_ios_app.sh"), app, bundle_id],
        check=True, capture_output=True, text=True,
    ).stdout.strip().splitlines()[-1]


def plan(benches, handler):
    """Each benchmark to run, as (bench, the rival's --screen or None): with a
    handler other than the default, the rival opens each screen with it. The
    Pokédex, a launch that names no screen, takes it too, as `?handler=...`:
    ReactLynx's has a main-thread heart, which the first tap taps."""
    if handler == "default":
        return [(bench, None) for bench in benches]
    return [(bench, f"{BENCHES[bench]}?handler={handler}") for bench in benches]


def tap_command(args, bench, ours, theirs, rival, rival_screen, out):
    """ios_tap.py's command for one benchmark, with each app's .app."""
    return [
        sys.executable, "-u", os.path.join(HERE, "ios_tap.py"),
        "--device", args.device,
        "--bench", bench,
        "--runs", str(args.runs),
        "--app", f"angular-lynx={OURS}={ours}",
        "--app", f"{rival}={RIVAL}={theirs}",
        *(["--screen", f"{rival}={rival_screen}"] if rival_screen else []),
        "--out", out,
    ]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--device", required=True)
    parser.add_argument("--rival", required=True, help="a folder in ../apps")
    parser.add_argument("--handler", choices=["default", "main-thread"], default="default",
                        help="ReactLynx's handlers (SPEC.md, \"Benchmark screens\")")
    parser.add_argument("--runs", type=int, default=10, help="launches per app and benchmark")
    parser.add_argument("--benches", default=",".join(BENCHES), help="which, comma-separated")
    args = parser.parse_args()
    # Only ReactLynx builds its screens with other handlers: another rival
    # would open its ordinary screens, and its results be labeled with the
    # handler all the same.
    if args.handler != "default" and args.rival != "react-lynx":
        parser.error(f"--handler {args.handler} is only built for react-lynx")
    date = datetime.date.today().isoformat()
    rival = args.rival if args.handler == "default" else f"{args.rival}-{args.handler}"
    runs = plan(args.benches.split(","), args.handler)
    # One build of each app runs every benchmark, each launch naming its
    # screen.
    print("== building", flush=True)
    ours = build("angular-lynx", OURS)
    theirs = build(args.rival, RIVAL)
    for bench, rival_screen in runs:
        print(f"== {bench}", flush=True)
        out = os.path.join(HERE, "..", "results", "ios", f"{bench}-{date}-{rival}.csv")
        subprocess.run(tap_command(args, bench, ours, theirs, rival, rival_screen, out), check=True)


if __name__ == "__main__":
    main()
