#!/usr/bin/env python3
"""Checks that every benchmark app loads its list's second page, on a booted
Simulator: it launches each app, swipes through its list as a scroll run does
(ios_scroll.py), and reads from the fixture server which pages the app asked
for.

    python3 ios_session.py build --simulator --no-rows --builds <folder>
    python3 ios_page_check.py --device <UDID> --builds <folder>

The list's first page is 50 rows, which ten swipes scroll past, so an app that
never asks for the second page spends the rest of the run bouncing at the end.
The Ionic app did, and two sessions' runs were published before anyone saw it
(#1687). Run this after changing an app's list, or its framework's version,
and before a session: ios_scroll.py refuses such a run too, but only once
it's on the phone.

It starts the fixture server itself, so that nothing else's requests are
counted: stop your own first. It exits with 1 if any app fails.
"""

import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import ios_scroll  # noqa: E402
import ios_session  # noqa: E402

SERVER = os.path.join(HERE, "..", "fixtures", "server.mjs")
# The page every app loads at a time (benchmarks/SPEC.md, "Screens").
PAGE = 50
# As many as a scroll run measures. One more comes first, unmeasured.
SWIPES = 10


def pages_asked(log):
    """The offsets of the list's pages in the fixture server's --log-pages output."""
    return [int(offset) for offset in re.findall(r"^page offset=(\d+)", log, re.MULTILINE)]


def verdict(offsets, ended=None):
    """What's wrong with an app that asked for these pages, or None. ended is
    why ios_scroll.py refused the run (its list stood at its end, or never
    scrolled), or None."""
    if 0 not in offsets:
        return "it never asked for its first page: is it built for this fixture server?"
    if PAGE not in offsets:
        return f"it never asked for its second page (offset={PAGE})" + (f": {ended}" if ended else "")
    # The page was asked for, but its rows never came, or a later page's.
    return ended


class FixtureServer:
    """The fixture server, logging the pages it's asked for."""

    def __init__(self, folder):
        self.path = os.path.join(folder, "server.log")

    def __enter__(self):
        # The server has its own copy of the file from here on.
        with open(self.path, "w") as log:
            self.process = subprocess.Popen(["node", SERVER, "--log-pages"], stdout=log, stderr=subprocess.STDOUT)
        deadline = time.monotonic() + 10
        while "Fixture server on" not in self.read():
            if self.process.poll() is not None or time.monotonic() > deadline:
                self.__exit__()
                raise SystemExit(f"the fixture server didn't start:\n{self.read().strip()[-800:]}")
            time.sleep(0.1)
        return self

    def __exit__(self, *_):
        self.process.terminate()
        self.process.wait()

    def read(self):
        with open(self.path) as file:
            return file.read()


def check(device, xctestrun, app, path, server, work):
    """Installs the app, scrolls it, and returns the pages it asked for and
    what's wrong, or None."""
    bundle_id = ios_session.bundle_id_for(app)
    before = len(pages_asked(server.read()))
    device.install(path)
    ended = None
    try:
        ios_scroll.run_once(device.udid, xctestrun, bundle_id, SWIPES, work, app)
    except ios_scroll.NoScroll as error:
        ended = str(error)
    finally:
        device.uninstall(bundle_id)
    offsets = pages_asked(server.read())[before:]
    return offsets, verdict(offsets, ended)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--device", required=True, help="a booted Simulator's UDID")
    parser.add_argument("--builds", required=True, help="the folder of ios_session.py build --simulator")
    parser.add_argument("--apps", default=",".join(ios_session.APPS), help="comma-separated (default: all eight)")
    args = parser.parse_args()

    apps = args.apps.split(",")
    unknown = [app for app in apps if app not in ios_session.APPS]
    if unknown:
        parser.error(f"unknown apps: {', '.join(unknown)} (one of {', '.join(ios_session.APPS)})")
    # An app with no build fails the check rather than being left out of it.
    builds = ios_session.find_builds(args.builds, apps)
    ios_session.check_builds(builds, apps, [ios_session.POKEDEX], simulator=True)
    device = ios_session.Simulator(args.device)
    device.info()  # Stops here if it isn't booted.

    work = tempfile.mkdtemp(prefix="ios-page-check-")
    failed = []
    try:
        with FixtureServer(work) as server:
            print("building the UI test runner", flush=True)
            xctestrun = ios_scroll.build_runner(args.device, "", os.path.join(work, "build"))
            for app in apps:
                try:
                    offsets, problem = check(
                        device, xctestrun, app, builds[app][ios_session.POKEDEX], server, work
                    )
                # One app that won't run shouldn't hide what's wrong with the next.
                except (RuntimeError, subprocess.SubprocessError) as error:
                    offsets, problem = [], str(error)
                pages = ", ".join(map(str, offsets)) or "none"
                print(f"{app}: {'FAILED, ' + problem if problem else 'ok'} (pages asked for: {pages})", flush=True)
                if problem:
                    failed.append(app)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    if failed:
        raise SystemExit(f"{len(failed)} of {len(apps)} apps failed: {', '.join(failed)}")


if __name__ == "__main__":
    main()
