#!/usr/bin/env python3
"""Scrolls benchmark apps on an iPhone with a UI test, one launch per run,
and appends what each swipe measured to a CSV.

    python3 ios_scroll.py --device <UDID> --runs 10 \\
        --app angular-lynx=com.angularlynx.bench.angularlynx=path/to/LaunchPerfAL.app \\
        --app react-native=com.angularlynx.bench.rival=path/to/LaunchPerfRN.app \\
        --out ../results/ios/scroll-<date>-react-native.csv

Each run launches the app with the UI test in `ios-scroll/` (one runner for
every framework: it drives the app by its bundle ID), waits for the list,
then swipes up through it, always further, eleven times. XCTest runs a
measure block once before the runs it reports, so the first swipe is a
warm-up and the next ten are measured, each from the finger landing until
four seconds later (eight on a busy screen, below), when every app's list
has come to rest:

- XCTOSSignpostMetric.scrollingAndDecelerationMetric: UIKit's own signposts
  for a scroll view's drag and deceleration, as Xcode's scroll performance
  tests read them. scroll_ms is how long the list moved, fps the frames it
  drew per second meanwhile, hitches how many frames came late to the
  screen, hitch_ms their total lateness and hitch_ratio that per second of
  scrolling, Apple's measure of smoothness (under 5 ms/s is good, over 10 is
  bad).
- The same metric over the app's own "Scroll" signpost, for an app whose
  list isn't a UIScrollView, so UIKit signposts nothing (Flutter's draws
  itself in one FlutterView): the app begins an animation interval as the
  drag starts and ends it when the list is at rest, and iOS counts its
  frames and hitches as it does for UIKit's interval (SPEC.md, "Scrolling").
  A swipe UIKit didn't measure takes these, in the same columns.
- XCTCPUMetric: the app's CPU time and instructions over the swipe, on every
  thread. The test swipes the screen (SpringBoard, whose frame is the app's),
  not the app, so XCTest never asks the app for its accessibility tree inside
  the window. A CSV without the `swiped` column is from before that (#1644):
  its cpu_ms and memory_mb count the app's answers too, and don't compare.
- XCTMemoryMetric: the app's physical footprint at the end of the swipe.

The runner is an app of its own. A free Apple team can have three apps on a
phone, so with any other app of the team installed, the two benchmark apps
can't both be: give each `--app` its .app as a third field, and the script
keeps one of them installed at a time, reinstalling it when it's its turn.
The UI test allows the local network prompt a new install asks for. The
apps alternate run by run (ABBA order), as in ios_launch.py, which with one
app installed at a time reinstalls every other run.

A run whose list stood at its end isn't counted: each swipe only bounces
there, at next to no CPU, so the app would look faster than it is (#1673).
Two swipes in a row of under 1.5 s say so. That run, and one that measured no
swipe at all, is made again, and its screenshots from before and after the
swipes are kept beside the CSV. After three such runs with none measured
between them, the app is left out of the rest. A busy screen's run (below)
isn't made again: the phone needs its rest first.

Battery level, charging, thermal state, the OS build and the Mac's load
average (the fixture server runs on it) are recorded with every run.

With --check, the probe in each app (probe/BenchProbe.m, "Scroll check")
signposts a UIScrollView's scrolling as Flutter's app signposts its own, and
the CSV gets the app signpost's metric in CHECK_FIELDS beside UIKit's, for
each swipe: run it on a UIScrollView app to see that the two measure the same
before Flutter's numbers are charted beside the others'.

The busy Pokédex (benchmarks/SPEC.md, "Busy Pokédex") is the same run with
the app's own thread busy while it scrolls: --screen names the screen each
app opens on, such as angular-lynx=pokedex?busy=100, and --blank has the
probe measure how much of the list is blank in each swipe (BenchProbe.m,
"Blank"), as the CSV's BLANK_FIELDS:

    python3 ios_scroll.py --device <UDID> --runs 10 --blank \
        --app angular-lynx=com.angularlynx.bench.angularlynx=path/to/LaunchPerfAL.app \
        --app react-lynx=com.angularlynx.bench.rival=path/to/LaunchPerfRL.app \
        --screen 'angular-lynx=pokedex?busy=100' --screen 'react-lynx=pokedex?busy=100' \
        --out ../results/ios/blank-busy-<date>-react-lynx.csv

- screen: the BENCH_SCREEN the run opened on.
- first_row_ms: from the process starting to the first frame with a row of
  the list in the window (after the commit that carries it): the launch's
  first frame of the list, which a launch busy from the start
  (pokedex?busy=100&from=launch) holds up.
- blank_ms: the time in the swipe some of the list was blank (a stretch of
  at least 16 pt with no row drawn), blank_max_pct the most of the list's
  height blank at once and blank_mean_pct the share blank over the swipe.
- probe_scroll_ms: how long the probe saw the list move in the swipe, which
  should be about scroll_ms, UIKit's own signposts' time.

Every app has the `pokedex` screens. Flutter's rows aren't layers the probe
can see, and its list isn't a UIScrollView, so its blank columns stay
empty. NativeScript and Flutter run the app's code on the main thread, which
their busy screens never let go to sleep, so on a busy screen (busy=<ms>
over 0) the UI test skips XCTest's waits for the app to idle and waits 8 s
after each swipe rather than 4, in every app: a busy run's cpu_ms and
memory_mb cover the longer window, so they don't compare with a plain run's
(SPEC.md, "Busy Pokédex").

--simulator runs it on a booted Simulator instead, with --device its UDID,
for checking the apps and the harness: the Simulator's numbers aren't the
benchmark's.
"""

import argparse
import csv
import datetime
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.parse
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import ios_launch  # noqa: E402

PROJECT = os.path.join(HERE, "ios-scroll", "ScrollBench.xcodeproj")
# The UI test bundle's tests, as xcodebuild's -only-testing names them.
SCROLL_TEST = "ScrollBench/ScrollBench/testScroll"
WARM_UP_TEST = "ScrollBench/ScrollBench/testWarmUp"
FIELDS = [
    "timestamp",
    "device",
    "os_build",
    "app",
    "bundle_id",
    "run",
    "swipe",
    "scroll_ms",
    "fps",
    "hitches",
    "hitch_ms",
    "hitch_ratio",
    "cpu_ms",
    "instructions_m",
    "memory_mb",
    "thermal_state",
    "battery_percent",
    "charging",
    "host_load",
    # What the UI test swiped, as it says itself: screen (SpringBoard) since
    # #1644. A CSV without the column swiped the app (or, on a busy screen
    # since #1639, the screen), and its cpu_ms and memory_mb count what
    # XCTest's reads of the app's accessibility tree took, so the two don't
    # compare: summarize.py tables them apart, check_header() refuses to
    # append one to the other, and the Benchmarks page refuses to chart both.
    "swiped",
]
# --check's columns: the app's own scroll signpost's metric, beside UIKit's.
CHECK_FIELDS = ["app_scroll_ms", "app_fps", "app_hitches", "app_hitch_ms", "app_hitch_ratio"]
# The columns the app's signpost fills when UIKit's didn't measure a swipe.
SCROLL_FIELDS = ["scroll_ms", "fps", "hitches", "hitch_ms", "hitch_ratio"]

# The columns --screen and --blank add, after FIELDS: the screen and what the
# probe measured of the list's blank space (BenchProbe.m, "Blank").
BLANK_FIELDS = [
    "screen",
    "first_row_ms",
    "probe_scroll_ms",
    "blank_ms",
    "blank_max_pct",
    "blank_mean_pct",
]
# Where the probe writes its blank report, in the app's data container.
BLANK_REPORT = "Library/Caches/bench-blank.json"

# The end of each XCTest metric's identifier, the CSV column it goes in, and
# the factor from XCTest's unit to the column's. The identifiers hold the
# app's bundle ID (the CPU and memory metrics) or UIKit's interval's name
# (Scroll_DraggingAndDeceleration), so they're matched by their ending.
# XCTest also reports the scroll's frame count, but on iOS 27 it reads 0
# beside a real frame rate, so the CSV leaves it out.
METRICS = {
    "Scroll_DraggingAndDeceleration.duration": ("scroll_ms", 1000),  # s
    "Scroll_DraggingAndDeceleration.animation.frame.rate": ("fps", 1),
    "Scroll_DraggingAndDeceleration.animation.hitch.number": ("hitches", 1),
    "Scroll_DraggingAndDeceleration.animation.hitches.total.duration": ("hitch_ms", 1),
    "Scroll_DraggingAndDeceleration.animation.hitch.time.ratio": ("hitch_ratio", 1),  # ms per s
    # The app's own signpost (ScrollBench.swift): XCTest names a custom
    # signpost metric for the signpost's name alone, "Scroll".
    "OSSignpost-Scroll.duration": ("app_scroll_ms", 1000),  # s
    "OSSignpost-Scroll.animation.frame.rate": ("app_fps", 1),
    "OSSignpost-Scroll.animation.hitch.number": ("app_hitches", 1),
    "OSSignpost-Scroll.animation.hitches.total.duration": ("app_hitch_ms", 1),
    "OSSignpost-Scroll.animation.hitch.time.ratio": ("app_hitch_ratio", 1),  # ms per s
    ".time": ("cpu_ms", 1000),  # s
    ".instructions_retired": ("instructions_m", 1e-3),  # thousands
    ".physical_absolute": ("memory_mb", 1 / 1024),  # kB
}


def device_value(udid, key, domain=None):
    command = ["ideviceinfo", "-u", udid, "-k", key]
    if domain:
        command += ["-q", domain]
    result = subprocess.run(command, capture_output=True, text=True)
    return result.stdout.strip()


def build_runner(udid, team, work):
    """Builds the UI test runner once, and returns its .xctestrun file."""
    subprocess.run(
        [
            "xcodebuild", "build-for-testing",
            "-project", PROJECT,
            "-scheme", "ScrollBench",
            "-destination", f"id={udid}",
            "-derivedDataPath", work,
            f"DEVELOPMENT_TEAM={team}",
            "-allowProvisioningUpdates",
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    products = os.path.join(work, "Build", "Products")
    runs = [f for f in os.listdir(products) if f.endswith(".xctestrun")]
    if not runs:
        raise RuntimeError(f"no .xctestrun in {products}")
    return os.path.join(products, runs[0])


def read_metrics(result_bundle, check=False):
    """Each swipe's metrics, from the result bundle, as CSV cells: UIKit's
    scroll signposts', or the app's own where UIKit measured none, and with
    check both, the app's in CHECK_FIELDS."""
    output = subprocess.run(
        ["xcrun", "xcresulttool", "get", "test-results", "metrics", "--path", result_bundle],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    return swipe_metrics(json.loads(output), check)


def swipe_metrics(tests, check=False):
    """read_metrics' rows, from xcresulttool's metrics."""
    swipes = {}
    for test in tests:
        for run in test.get("testRuns", []):
            for metric in run.get("metrics", []):
                identifier = metric.get("identifier", "")
                for ending, (column, factor) in METRICS.items():
                    if identifier.endswith(ending):
                        for i, value in enumerate(metric.get("measurements", [])):
                            swipes.setdefault(i + 1, {})[column] = f"{value * factor:.1f}"
    rows = []
    for i in sorted(swipes):
        row = swipes[i]
        app = {field: row.pop(f"app_{field}") for field in SCROLL_FIELDS if f"app_{field}" in row}
        if check:
            # The check compares the two, so the usual columns stay UIKit's
            # alone: a swipe UIKit missed shows as one, not as agreement.
            row.update({f"app_{field}": value for field, value in app.items()})
        elif not row.get("scroll_ms"):
            # The app's list isn't a UIScrollView (Flutter's): its own
            # signpost measured the swipe, as UIKit's measure the others'.
            # All of it, so no UIKit value without its duration is left
            # beside the app's.
            for field in SCROLL_FIELDS:
                row.pop(field, None)
            row.update(app)
        rows.append(row)
    return rows


class NoScroll(RuntimeError):
    """A run that measured no swipe: the app isn't on its list, or (for an
    app that signposts its own scrolling) a build from before it did, which
    measures none however often it runs. Made again, up to TRIES in a row."""


class ListEnded(NoScroll):
    """A run whose list stood at its end, so its swipes only bounced (#1673)."""


# How many runs an app may have refused (NoScroll), with none measured between
# them, before it's left out: a list that never scrolls, however often it's launched, won't start to.
TRIES = 3

# A swipe that scrolled for less than this bounced off the list's end. The
# test's fast swipe scrolls for as long as the phone's own deceleration takes,
# whatever the app: 2,458 ms or more in every idle run in results/ios. One at
# the end of its list bounces for 749 to 926 ms.
BOUNCE_MS = 1500


def list_ended(rows):
    """Whether the run's list stopped at its end: two swipes in a row only
    bounced. One alone counts, as the app's own doing: its next page wasn't
    there yet when the swipe reached the end, which is what a scroll
    benchmark is there to show. By the next swipe, at least four seconds
    later, the page should have come."""
    bounced = [
        0 < float(row.get("scroll_ms") or row.get("app_scroll_ms") or 0) < BOUNCE_MS
        for row in rows
    ]
    return any(one and other for one, other in zip(bounced, bounced[1:]))


def is_busy(screen):
    """Whether a BENCH_SCREEN keeps the app's thread busy, as the UI test
    reads it (ScrollBench.swift, isBusy)."""
    values = urllib.parse.parse_qs(urllib.parse.urlsplit(screen).query).get("busy", ["0"])
    try:
        return 0 < float(values[-1]) < math.inf
    except ValueError:
        return False


def keep_screenshots(result_bundle, folder, name):
    """Copies the run's screenshots (ScrollBench.swift's before and after)
    out of its result bundle, which is deleted, into folder. If it can't, it
    moves the whole bundle there instead: an Xcode that names them another
    way would otherwise lose what the run looked like. Returns what to say of
    them, never raising: the run's own problem matters more."""
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H%M%SZ")
    kept, problem = [], "it has none"
    try:
        with tempfile.TemporaryDirectory() as exported:
            subprocess.run(
                [
                    "xcrun", "xcresulttool", "export", "attachments",
                    "--path", result_bundle, "--output-path", exported,
                ],
                check=True,
                capture_output=True,
                text=True,
                # The app is still open meanwhile, and a busy one heats the
                # phone until ios_session.py closes it (end_busy).
                timeout=60,
            )
            with open(os.path.join(exported, "manifest.json")) as file:
                tests = json.load(file)
            for attachment in (a for test in tests for a in test.get("attachments", [])):
                # XCTest adds an index and a UUID to the name: before_0_<UUID>.png.
                moment = attachment.get("suggestedHumanReadableName", "").split("_")[0]
                if moment not in ("before", "after"):
                    continue
                path = os.path.join(folder, f"refused-{name}-{stamp}-{moment}.png")
                shutil.copyfile(os.path.join(exported, attachment["exportedFileName"]), path)
                kept.append(path)
    except (subprocess.SubprocessError, OSError, ValueError, KeyError) as error:
        problem = str(error)
    if len(kept) == 2:
        return f"its screenshots: {', '.join(kept)}"
    path = os.path.join(folder, f"refused-{name}-{stamp}.xcresult")
    try:
        shutil.move(result_bundle, path)
    except OSError as error:
        return f"couldn't keep its screenshots ({problem}) or its result bundle ({error})"
    return f"couldn't read its screenshots ({problem}), so its result bundle is kept: {path}"


# The launch settings run_once() owns: the app's screen and the probe's
# blank token, which the runner passes on to the app and which change what a
# row measures. BENCH_SETTLE, the runner's wait before the swipes, isn't
# one: a TEST_RUNNER_BENCH_SETTLE exported in the shell still reaches it, as
# the only way to lengthen an ios_session.py run's wait.
RUN_ENV = ["BENCH_SCREEN", "BENCH_BLANK", "BENCH_COOL", "BENCH_REST"]


class NotStarted(RuntimeError):
    """The UI test's runner never started, as when iOS waits for the phone's
    passcode, so it hasn't opened the app: a retry is still the app's first
    run after its install (ios_session.INSTALL_RUN). Any other failure can
    come after it opened."""


class TooHot(RuntimeError):
    """The phone was too hot to start a run, or got hot during one
    (ScrollBench.swift, BENCH_COOL)."""


def failure_reason(output):
    """Why a UI test failed, from xcodebuild's output: the test's own failures
    ("ScrollBench.swift:119: error: -[ScrollBench.ScrollBench testScroll] :
    failed - … can't take the swipe: a notification banner is showing"), or
    without any, such as a runner that never started, the end of the output.
    The end alone doesn't say: xcodebuild follows a failed test with the
    diagnostics it collected, which push the failure out of it."""
    failures = [line.strip() for line in output.splitlines() if re.search(r"error: -\[", line)]
    return "\n".join(dict.fromkeys(failures)) or output.strip()[-800:]


def run_once(udid, xctestrun, bundle_id, swipes, work, name, app_env=None, check=False, keep=None):
    """One launch's swipes. app_env is what the runner hands the app's
    environment (BENCH_SCREEN, BENCH_BLANK), and BENCH_SETTLE for the runner
    itself; check turns the probe's scroll check on (--check); keep is the
    folder for the screenshots of a run that's refused (NoScroll)."""
    result_bundle = os.path.join(work, f"{name}-{time.time_ns()}.xcresult")
    env = {
        **os.environ,
        # xcodebuild hands TEST_RUNNER_-prefixed variables to the runner.
        "TEST_RUNNER_BENCH_BUNDLE_ID": bundle_id,
        "TEST_RUNNER_BENCH_SWIPES": str(swipes),
        # Empty unless this run names them (the runner skips an empty one),
        # so a value left in the shell can't open a busy screen or turn the
        # probe on in a run whose CSV doesn't say so (ios_session.py's too).
        **{f"TEST_RUNNER_{key}": "" for key in RUN_ENV},
        **{f"TEST_RUNNER_{key}": value for key, value in (app_env or {}).items()},
        # Set either way, so a value left in the shell can't turn the
        # probe's signpost on in a run whose CSV has no columns for it.
        "TEST_RUNNER_BENCH_SCROLL_CHECK": "1" if check else "0",
    }
    result = subprocess.run(
        [
            "xcodebuild", "test-without-building",
            "-xctestrun", xctestrun,
            "-destination", f"id={udid}",
            "-resultBundlePath", result_bundle,
            # The bundle also holds testWarmUp, for ios_session.py.
            f"-only-testing:{SCROLL_TEST}",
        ],
        capture_output=True,
        text=True,
        env=env,
    )
    try:
        if result.returncode != 0:
            hot = re.search(r"BENCH_TOO_HOT (.*)", result.stdout + result.stderr)
            if hot:
                raise TooHot(hot.group(1))
            output = result.stdout + result.stderr
            # XCTest's own words for it.
            failure = NotStarted if "failed to initialize for UI testing" in output else RuntimeError
            raise failure(f"the UI test failed: {failure_reason(output)}")
        rows = read_metrics(result_bundle, check)
        # In a check, a run whose swipes only the app's signpost measured is
        # kept: UIKit missing them is what the check is there to show.
        measured = ["scroll_ms", "app_scroll_ms"] if check else ["scroll_ms"]
        refused = None
        if not any(row.get(column) for row in rows for column in measured):
            refused = NoScroll("no scroll measured: is the app on its list?")
        elif list_ended(rows):
            times = ", ".join(row.get("scroll_ms") or row.get("app_scroll_ms") or "-" for row in rows)
            refused = ListEnded(f"the list stopped at its end, so its swipes only bounced (ms: {times})")
        if refused:
            # Before the bundle goes: they show what the list was at.
            raise type(refused)(f"{refused}; {keep_screenshots(result_bundle, keep, name)}") if keep else refused
    finally:
        shutil.rmtree(result_bundle, ignore_errors=True)
    # From the runner itself, not assumed: it's what decides whether the
    # CPU time counts XCTest's own reads of the app (FIELDS). A run that
    # doesn't say can't be compared with any other, so it's no result:
    # summarize.py and the Benchmarks page can rely on every row of a CSV with
    # the column having it.
    conditions = re.search(r"BENCH_CONDITIONS thermal=(\w+) swiped=(\w+)", result.stdout)
    if not conditions:
        raise RuntimeError("the UI test runner didn't say what it swiped: was it built before #1644?")
    thermal, swiped = conditions.groups()
    return [{**row, "swiped": swiped} for row in rows], thermal


def devicectl(*args):
    subprocess.run(["xcrun", "devicectl", "device", *args], check=True, capture_output=True, text=True)


def read_blank_report(udid, bundle_id, work, simulator=False):
    """The probe's blank report from the app's container, or None."""
    try:
        if simulator:
            container = subprocess.run(
                ["xcrun", "simctl", "get_app_container", udid, bundle_id, "data"],
                check=True,
                capture_output=True,
                text=True,
            ).stdout.strip()
            path = os.path.join(container, BLANK_REPORT)
        else:
            path = os.path.join(work, "bench-blank.json")
            if os.path.exists(path):
                os.remove(path)
            subprocess.run(
                [
                    "xcrun", "devicectl", "device", "copy", "from",
                    "--device", udid,
                    "--domain-type", "appDataContainer",
                    "--domain-identifier", bundle_id,
                    "--source", BLANK_REPORT,
                    "--destination", path,
                ],
                check=True,
                capture_output=True,
                text=True,
                timeout=60,
            )
        with open(path) as file:
            return json.load(file)
    except (subprocess.SubprocessError, OSError, ValueError):
        return None


def blank_values(report, token, swipes):
    """The blank columns for each of the run's swipes measured, from the
    probe's report, and the run's first_row_ms. The probe sees every swipe,
    and XCTest leaves the first out of its results (its warm-up), so the
    report's swipes after the first are the measured ones, in order. A report
    that isn't this launch's, or whose swipes don't line up with XCTest's,
    gives empty cells, and why, rather than numbers for the wrong swipes."""
    empty = [{} for _ in range(swipes)]
    if not report or report.get("token") != token:
        return empty, {}, "no blank report from this launch"
    run = {}
    if report.get("first_row_ns") and report.get("start_ns"):
        run["first_row_ms"] = f"{(report['first_row_ns'] - report['start_ns']) / 1e6:.1f}"
    seen = report.get("swipes") or []
    if not seen:
        # The app drew no row: it has no row markers (a plain Pokédex).
        return empty, run, "no row of the list on screen: does the app have the pokedex screen?"
    if len(seen) != swipes + 1:
        return empty, run, f"the probe saw {len(seen)} swipes where XCTest made {swipes + 1}"
    cells = [
        {
            "probe_scroll_ms": f"{swipe['duration_ms']:.1f}",
            "blank_ms": f"{swipe['blank_ms']:.1f}",
            "blank_max_pct": f"{swipe['blank_max_pct']:.1f}",
            "blank_mean_pct": f"{swipe['blank_mean_pct']:.1f}",
        }
        for swipe in seen[1:]
    ]
    return cells, run, None


def middle(rows, column):
    """The median of a column's cells in the progress line, or ? when none
    has one: a run whose blank report was missing has none, and its rows
    still count, so the line mustn't end the session."""
    values = sorted(float(row[column]) for row in rows if row.get(column))
    return values[len(values) // 2] if values else "?"


def parse_screens(screens, apps):
    """--screen's name=screen values, as each app's BENCH_SCREEN, as
    ios_launch.py takes them."""
    return {
        name: env["BENCH_SCREEN"]
        for name, env in ios_launch.parse_screens(screens, [app[:2] for app in apps]).items()
    }


def check_header(path, fields):
    """Whether the CSV is new (or empty), so its header still has to be
    written. Refuses to append to one with other columns, such as a --check
    run's after a plain one's: rows go by fields' order, so each value would
    land under the wrong heading (as ios_launch.py refuses)."""
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        return True
    with open(path, newline="") as existing:
        header = next(csv.reader(existing), [])
    if header != fields:
        raise SystemExit(
            f"{path} has other columns than this run writes: name a new --out\n"
            f"  its columns: {','.join(header)}\n  these: {','.join(fields)}"
        )
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--device", required=True, help="the iPhone's UDID")
    parser.add_argument(
        "--app",
        action="append",
        required=True,
        help="name=bundle.id, or name=bundle.id=path/to/App.app to keep one app installed at a time; two or more",
    )
    parser.add_argument("--runs", type=int, default=10, help="launches per app")
    parser.add_argument("--swipes", type=int, default=10, help="swipes measured per launch")
    parser.add_argument("--team", default=os.environ.get("TEAM_ID", "F64LTK85F6"), help="the signing team")
    parser.add_argument("--out", required=True, help="the CSV to append to")
    parser.add_argument("--rest", type=float, default=3, help="seconds between runs")
    parser.add_argument(
        "--screen",
        action="append",
        help="name=screen: open the app named in --app on this benchmark screen (BENCH_SCREEN), such as "
        "angular-lynx=pokedex?busy=100 for the busy Pokédex; once per app",
    )
    parser.add_argument(
        "--blank",
        action="store_true",
        help="measure how much of the list is blank in each swipe, with the probe (BENCH_BLANK)",
    )
    parser.add_argument("--settle", type=float, help="seconds the runner waits after the launch (default 3)")
    parser.add_argument(
        "--simulator",
        action="store_true",
        help="run on a booted Simulator (--device is its UDID), to check the apps and the harness",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="measure each swipe with the app's own scroll signpost too, from the probe, in CHECK_FIELDS (a new --out: one with the other columns is refused)",
    )
    args = parser.parse_args()

    apps = [tuple(app.split("=", 2)) for app in args.app]
    screens = parse_screens(args.screen, apps)
    # The check's columns, then the blank ones, after the usual ones.
    fields = FIELDS + (CHECK_FIELDS if args.check else []) + (BLANK_FIELDS if screens or args.blank else [])
    # Before anything is installed or built, so a wrong --out costs nothing.
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    new_file = check_header(args.out, fields)
    swap = all(len(app) == 3 for app in apps)
    if args.simulator:
        device, os_build = ios_launch.simulator_info(args.device)
    else:
        device = device_value(args.device, "ProductType")
        os_build = f"{device_value(args.device, 'ProductVersion')} ({device_value(args.device, 'BuildVersion')})"

    def install(path):
        if args.simulator:
            subprocess.run(["xcrun", "simctl", "install", args.device, path], check=True, capture_output=True)
        else:
            devicectl("install", "app", "--device", args.device, path)

    def uninstall(bundle_id, check=True):
        if args.simulator:
            command = ["xcrun", "simctl", "uninstall", args.device, bundle_id]
        else:
            command = ["xcrun", "devicectl", "device", "uninstall", "app", "--device", args.device, bundle_id]
        subprocess.run(command, check=check, capture_output=True)

    work = tempfile.mkdtemp(prefix="ios-scroll-")
    if swap:
        # Room for the runner: none of the benchmark apps is installed until
        # its turn.
        for _, bundle_id, _ in apps:
            uninstall(bundle_id, check=False)
    print("building the UI test runner", flush=True)
    xctestrun = build_runner(args.device, args.team, os.path.join(work, "build"))

    installed = None
    # Each app's refused runs (NoScroll) since its last measured one. A run
    # that failed another way, such as under a banner, doesn't start the count
    # over: it says nothing of the list. ios_session.py counts them so too.
    refused = {app[0]: 0 for app in apps}
    with open(args.out, "a", newline="") as out:
        writer = csv.DictWriter(out, fieldnames=fields)
        if new_file:
            writer.writeheader()
        for run in range(1, args.runs + 1):
            # ABBA: A B, B A, A B, ...
            turns = [app for app in (apps if run % 2 else reversed(apps)) if refused[app[0]] < TRIES]
            while turns:
                app = turns.pop(0)
                name, bundle_id = app[0], app[1]
                if swap and installed != bundle_id:
                    if installed:
                        uninstall(installed)
                    install(app[2])
                    installed = bundle_id
                app_env = {}
                if name in screens:
                    app_env["BENCH_SCREEN"] = screens[name]
                token = uuid.uuid4().hex if args.blank else None
                if token:
                    app_env["BENCH_BLANK"] = token
                if args.settle is not None:
                    app_env["BENCH_SETTLE"] = str(args.settle)
                row = {
                    "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
                    "device": device,
                    "os_build": os_build,
                    "app": name,
                    "bundle_id": bundle_id,
                    "run": run,
                    "host_load": f"{os.getloadavg()[0]:.1f}",
                }
                if not args.simulator:
                    row["battery_percent"] = device_value(
                        args.device, "BatteryCurrentCapacity", "com.apple.mobile.battery"
                    )
                    row["charging"] = device_value(args.device, "BatteryIsCharging", "com.apple.mobile.battery")
                if screens or args.blank:
                    row["screen"] = screens.get(name, "")
                try:
                    swipes, thermal = run_once(
                        args.device, xctestrun, bundle_id, args.swipes, work, name, app_env, args.check,
                        keep=os.path.dirname(os.path.abspath(args.out)),
                    )
                except NoScroll as error:
                    print(f"{name} run {run}: {error}", file=sys.stderr, flush=True)
                    refused[name] += 1
                    if refused[name] >= TRIES:
                        print(f"{name}: {TRIES} runs refused and none measured since: leaving it out", file=sys.stderr, flush=True)
                    elif is_busy(screens.get(name, "")):
                        # A busy run heats the phone, and this script can't
                        # rest it: whoever runs it does (README.md, "By hand").
                        print(f"{name} run {run}: not made again, as the phone needs a rest first", file=sys.stderr, flush=True)
                    else:
                        # Again at once, while the app is still installed.
                        turns.insert(0, app)
                    continue
                except Exception as error:  # noqa: BLE001 - one bad run shouldn't end a session
                    print(f"{name} run {run}: {error}", file=sys.stderr, flush=True)
                    continue
                refused[name] = 0
                blank = [{} for _ in swipes]
                if token:
                    report = read_blank_report(args.device, bundle_id, work, args.simulator)
                    blank, run_cells, problem = blank_values(report, token, len(swipes))
                    row.update(run_cells)
                    if problem:
                        print(f"{name} run {run}: {problem}", file=sys.stderr, flush=True)
                for i, values in enumerate(swipes, start=1):
                    writer.writerow({**row, "swipe": i, "thermal_state": thermal, **values, **blank[i - 1]})
                out.flush()
                hitches = sum(float(s.get("hitches") or 0) for s in swipes)
                print(
                    f"{name:>18} run {run:>2}: {len(swipes)} swipes, {hitches:.0f} hitches, "
                    f"fps median {middle(swipes, 'fps')}, "
                    f"CPU median {middle(swipes, 'cpu_ms')} ms, "
                    + (
                        f"blank median {middle(blank, 'blank_ms')} ms, first row {row.get('first_row_ms', '?')} ms, "
                        if token
                        else ""
                    )
                    + f"{thermal}, battery {row.get('battery_percent') or '-'}%",
                    flush=True,
                )
                time.sleep(args.rest)
    shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
