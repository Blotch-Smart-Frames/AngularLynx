#!/usr/bin/env python3
"""Measures every benchmark app on an iPhone in one session: the Pokédex's
launch, the screens of many elements, Angular Native's 1,000-row benchmark
(the rows screen, AngularLynx and Angular Native only) and scrolling, the
apps taking turns round by round, each app timing its own launches.

    # Before the session, on the Mac: each app built for the phone into one
    # folder, and the rows screen's build of the two apps that have one (ten
    # builds, none of it phone time)
    python3 ios_session.py build --builds ~/bench-builds

    # The session (meant to take about two hours on the phone)
    python3 ios_session.py run --device <UDID> --builds ~/bench-builds

    # An Instruments recording of every process while the harness launches
    # each of a few apps, to check that the trace and the apps' own timing
    # agree
    python3 ios_session.py cross-check --device <UDID> --builds ~/bench-builds \\
        --apps angular-lynx,react-native --runs 5

It replaces a session per rival (ios_launch.py, ios_mount.py --rival and
ios_scroll.py, which still work, and reproduce November's method) in three
ways:

- **One session for every app.** AngularLynx is one app of the round, not
  half of every session: each round gives every app a turn, in an order that
  reverses and rotates from round to round (ios_launch.run_order), so battery,
  heat and the Mac's load fall on every app alike.
- **The app times itself.** Each launch is `devicectl device process launch`
  with BENCH_TIMING=<token> in its environment, which turns on the probe's
  timing (probe/BenchProbe.m, "Timing"): the app reads its process's start
  time from the kernel and takes the time of its first frame and of its
  marks, then writes them to a file in its container, which the harness
  copies off the phone. A launch takes about ten seconds, rather than an
  Instruments recording's half a minute or more, and can't hang the session
  on a recording that never ends.
- **Each measurement stops once it's stable**: once it has --*-runs' minimum
  and its median moved by at most --tolerance (2%) with the last turn's runs,
  or at the maximum, which is the old harness's fixed count. A steady app
  finishes sooner.

The phone holds one benchmark build at a time. A free Apple team can have
three of its apps on a phone, and two places are taken: by Blotch's console
app, and by the scroll test's runner (ios-scroll), which stays installed the
whole session, so iOS keeps trusting the team's developer and doesn't ask for
UI automation's approval again (#867). So an app's turn installs its build,
and the next turn's install replaces it.

Each launch names the screen the app opens on, with BENCH_SCREEN=<screen> in
its environment beside BENCH_TIMING (benchmarks/SPEC.md, "Benchmark
screens"), and none for the Pokédex, so one build of each app opens on the
Pokédex and on every mount screen: a turn installs it once. The rows screen
is a build of its own, installed for its turn: its steps are timed by the app
itself (benchmarks/SPEC.md, "Rows"), with an instrument only that build has,
which hands them to the probe once the last one is done: each launch of it
writes a row per step, in rows.csv.

Each install is followed by a launch that isn't measured: the runner's
testWarmUp for the Pokédex's build, whose Pokédex reaches the fixture server,
which allows the local network prompt each new install asks with (the image
screens reach it too, and the answer holds for them), and a plain launch for
the rows screen's. When the app still has scroll runs to make, the first of
them is that launch instead. Each other screen's first launch of a turn is
also preceded by one that isn't measured, on that screen. So none of the
measured launches is the first after an install, and each follows a launch of
the same app on the same screen: every launch is the "again" case the
Benchmarks page leads with (iOS has the app's files in memory). The "after
other" case, about 80 ms slower, would need a second app on the phone between
launches.

Each launch is ended after it's read (`devicectl device process terminate`),
so every launch is a new process with warm file caches, as xctrace's were.
The Pokédex's launches wait --memory-at seconds (7) from the process's start
for its memory, the physical footprint Activity Monitor read about then, at
the end of its 8 s recording; the mount screens are read as soon as they're
drawn.

CSVs:

- Each measurement's rows as they come, in <out-dir>/session-<date>/:
  launch.csv, mount-<kind>-<count>.csv, rows.csv and scroll.csv, every app
  in one.
- At the end (and if the session stops early), one per rival, beside the
  older sessions', with AngularLynx's rows from the same session in each, as
  the Benchmarks page reads them: launch-<date>-<rival>.csv,
  mount-<date>-<kind>-<count>-<rival>.csv, rows-<date>-<rival>.csv and
  scroll-<date>-<rival>.csv. The columns are the old harnesses'
  (ios_launch.FIELDS, ios_scroll.FIELDS), and ROWS_FIELDS for the rows. The
  busy Pokédex's scroll runs (--measures blank, left out by default as they
  heat the phone) go the same way: blank-<variant>.csv, exported as
  blank-<variant>-<date>-<rival>.csv.

With --simulator, --device is a booted Simulator: the builds are the
Simulator's (build --simulator), each launch is `simctl launch` (which hands
the app the environment as SIMCTL_CHILD_ variables), the report
is read from the app's container on the Mac, and a warm-up is a plain launch
(the Simulator asks for no local network access). Scrolling is left out
there by default. A Simulator's numbers aren't a phone's (README).
"""

import argparse
import csv
import datetime
import glob
import json
import math
import os
import plistlib
import shutil
import signal
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import ios_launch  # noqa: E402
import ios_mount  # noqa: E402
import ios_scroll  # noqa: E402
from xctrace_tables import tables  # noqa: E402

APPS = [
    "angular-lynx",
    "react-lynx",
    "react-native",
    "react-native-0.88",
    "angular-native",
    "nativescript-angular",
    "ionic-angular",
    "flutter",
]
OURS = "angular-lynx"
POKEDEX = "pokedex"
# Angular Native's renderer benchmark, which only the two Angular apps that
# share its renderer's model have a screen for (benchmarks/SPEC.md, "Rows").
ROWS = "rows"
ROWS_APPS = ["angular-lynx", "angular-native"]
# The rows screen's steps, in the order both apps run them (STEPS in each
# app's rows.ts). A launch counts only if its report has each of them once,
# in this order. Both apps' instruments keep one step open at a time: a step
# whose commit hasn't come when the next one starts is replaced by it, so the
# report leaves it out and gives its time to the next, and a step whose commit
# hasn't come when the screen reports is left out too.
ROWS_STEPS = ["mount", "replace", "update10th", "select", "label1", "swap", "remove", "append", "clear"]
# The rows screen's CSV: a row per step of each launch, with what the app
# measured (the step's time to its commit, and the part of it spent in the
# native calls), and the launch's own marks.
ROWS_FIELDS = [
    "timestamp",
    "device",
    "os_build",
    "app",
    "bundle_id",
    "run",
    "previous_app",
    "phase",
    "phase_ms",
    "renderer_ms",
    "native_ms",
    "gc_ms",
    "allocated_mb",
    "created",
    "cloned",
    "native_calls",
    "boot_ms",
    "fully_drawn_ms",
    "mount_ms",
    "thermal_state",
    "battery_percent",
    "charging",
    "host_load",
]
# The busy Pokédex's scroll runs (benchmarks/SPEC.md, "Busy Pokédex"), each a
# CSV of its own, blank-<variant>.csv: the BENCH_SCREEN each opens on. The
# slice is 100 ms, about what a big change detection or a JSON parse holds a
# phone's thread for.
BLANK_SCREENS = {
    # The same list with nothing busy: what each app leaves blank anyway.
    "idle": "pokedex",
    # Busy from fully drawn on, while the UI test swipes.
    "busy": "pokedex?busy=100",
    # Busy before the app renders anything, for the launch's first row.
    "busy-launch": "pokedex?busy=100&from=launch",
}
# How many swipes a run of each variant measures, whatever --swipes says:
# five, as a busy run heats the phone for as long as it lasts, and one for a
# busy launch, which has one first row however far it's swiped.
BLANK_SWIPES = {"idle": 5, "busy": 5, "busy-launch": 1}
# Seconds the runner waits after each variant's launch before it swipes, if
# not its own 3: a start with the thread busy takes longer to draw the list.
BLANK_SETTLE = {"busy-launch": 6}
# Flutter paints its rows into one Metal layer, so the probe sees none of
# them: its blank columns stay empty (benchmarks/SPEC.md, "Busy Pokédex").
NO_BLANK_APPS = ["flutter"]
# Seconds a run waits at most for the phone to cool to its nominal state
# before its app opens. Minutes of a busy thread warm a phone, and iOS slows a
# hot one's CPU: without the wait, each app would start on the heat of the one
# before. A session ends when the phone gets hot all the same.
BLANK_COOL = 1200
# Seconds the phone rests after a busy run, its app closed, before any other
# run: a phone that reads nominal again can still be warm inside.
BLANK_REST = 300
# How often Phone.close_benchmark() looks for the app and ends it before it
# gives up.
CLOSE_TRIES = 5
# The measures made with the scroll test, whose launch allows the local
# network prompt and so needs no warm-up before it.
SCROLL_KINDS = ("scroll", "blank")
# A plain scroll run's extra column: which scroll run it is since the app was
# installed, from 1. A run that failed counts, as the app may have opened in
# it, unless its UI test never started (ios_scroll.NotStarted). The first costs
# about 20% more CPU than the ones after it, and the run's number doesn't say which it is: an app
# whose next turn follows its last one keeps its install, and a session
# that's carried on installs again. ios_short.py compares the two apart.
INSTALL_RUN = "install_run"
# Where the probe writes its report, in the app's data container.
REPORT = "Library/Caches/bench-timing.json"
# A session whose launches fail this many times in a row measures nothing.
FAILURES_IN_A_ROW = 3


def mount_screen(kind, count):
    """A mount screen's name, as its CSV has it: mount-<kind>-<count>."""
    return f"mount-{kind}-{count}"


def screen_query(screen):
    """BENCH_SCREEN for a screen's name: empty for the Pokédex."""
    if screen == POKEDEX:
        return ""
    if screen == ROWS:
        return ROWS
    _, kind, count = screen.split("-")
    return f"mount?kind={kind}&count={count}"


def build_for(screen):
    """The build a screen opens in, as its .app in --builds is named. Each
    app opens on the screen its launch names (BENCH_SCREEN in its
    environment), so the Pokédex's build opens on every mount screen too. The
    rows screen has a build of its own: its instrument wraps the renderer's
    calls, and only a build made for it has it (benchmarks/SPEC.md, "Rows"),
    so nothing else pays for it."""
    return ROWS if screen == ROWS else POKEDEX


def bundle_id_for(app):
    """AngularLynx keeps its bundle ID and every other app takes the rival's,
    as in the older sessions: a free team registers only ten App IDs a week,
    and the Expo apps take theirs from `expo prebuild`."""
    return ios_mount.OURS if app == OURS else ios_mount.RIVAL


# MARK: - Measurements


class Measure:
    """One thing measured for one app: its Pokédex launches, one mount screen,
    the rows screen, scrolling, or one of the busy Pokédex's scroll runs.
    samples holds the value the stop rule watches, one per launch (fully
    drawn, or the rows screen's steps added up) or per swipe (CPU time, or
    what samples_of() says of a busy one); runs counts launches or scroll
    runs."""

    def __init__(self, app, kind, screen, minimum, maximum, per_turn, variant=None):
        self.app = app
        self.kind = kind  # "launch", "mount", "rows", "scroll" or "blank"
        self.screen = screen
        self.variant = variant  # a "blank" measure's, of BLANK_SCREENS
        self.minimum = minimum
        self.maximum = maximum
        self.per_turn = per_turn
        self.samples = []
        self.runs = 0
        self.done = False
        self.given_up = False  # done without its runs (run_scrolls)
        # A turn a stopped session cut short (resume_measure): the runs it
        # still has to make, and how many samples there were before it.
        self.pending = 0
        self.pending_before = 0
        # Scroll runs in a row that measured no swipe, or whose list stood at
        # its end (ios_scroll.NoScroll and ListEnded).
        self.no_scroll = 0

    @property
    def name(self):
        if self.kind == "blank":
            return f"blank-{self.variant}"
        return "scroll" if self.kind == "scroll" else self.screen

    @property
    def csv_name(self):
        """Its CSV in the session's folder: launch, scroll, rows,
        blank-<variant> or mount-<kind>-<count>."""
        return "launch" if self.kind == "launch" else self.name

    @property
    def fields(self):
        """Its CSV's columns."""
        return {
            "scroll": ios_scroll.FIELDS + [INSTALL_RUN],
            "blank": ios_scroll.FIELDS + ios_scroll.BLANK_FIELDS,
            "rows": ROWS_FIELDS,
        }.get(self.kind, ios_launch.FIELDS)

    def samples_of(self, rows):
        """What the stop rule watches in a scroll run's rows, a row per swipe.
        CPU time for plain scrolling, and for an idle Pokédex, whose list is
        never blank. A busy thread's CPU time is the busy work's, the same in
        every swipe, so a busy run watches what it's made for: how long the
        list was blank in each swipe, or a busy launch's first row, one a
        run. Flutter has neither (NO_BLANK_APPS), so its CPU time again."""
        if self.kind == "scroll" or self.variant == "idle" or self.app in NO_BLANK_APPS:
            return [float(row["cpu_ms"]) for row in rows if row.get("cpu_ms")]
        if self.variant == "busy-launch":
            return [float(row["first_row_ms"]) for row in rows if row["swipe"] in (1, "1") and row.get("first_row_ms")]
        return [float(row["blank_ms"]) for row in rows if row.get("blank_ms")]

    def turn_runs(self):
        """How many runs this turn makes: per_turn (or what's left of a turn
        cut short), but never past maximum."""
        return max(0, min(self.pending or self.per_turn, self.maximum - self.runs))

    def turn_start(self):
        """How many samples there were before this turn: before the turn a
        stopped session cut short, when this turn finishes it."""
        return self.pending_before if self.pending else len(self.samples)

    def finish_turn(self, before, tolerance):
        """After a turn: done once stable() says so. before is how many samples
        there were before the turn."""
        self.pending = 0
        self.done = stable(self.samples, before, self.runs, self.minimum, self.maximum, tolerance)


def measures_problem(measures):
    """Why a session can't make these measures together, or None."""
    unknown = set(measures) - {"launch", "mount", "rows", "scroll", "blank"}
    if unknown:
        return f"unknown measures: {', '.join(sorted(unknown))}"
    if "blank" in measures and set(measures) != {"blank"}:
        # Only the UI test can rest the phone (a phone left alone locks
        # itself), so a launch after a busy run would start on its heat.
        return "blank heats the phone, so it needs a session of its own: run it by itself"
    return None


def benchmark_processes(processes):
    """The benchmark apps' processes in devicectl's list: every build is a
    pokedex.app."""
    return [
        process["processIdentifier"]
        for process in processes["result"]["runningProcesses"]
        if "/pokedex.app/" in process.get("executable", "")
    ]


def stable(samples, before, runs, minimum, maximum, tolerance):
    """Whether a measurement can stop: at maximum runs, or with at least
    minimum runs and a median that moved by at most tolerance (a fraction of
    it) when the last turn's samples were added to the samples before it. A
    median of 0 that stayed 0 is steady too: a list that's never blank."""
    if runs >= maximum:
        return True
    if runs < minimum or before == 0 or len(samples) <= before:
        return False
    now = statistics.median(samples)
    then = statistics.median(samples[:before])
    return abs(now - then) <= tolerance * now


def resume_measure(measure, rows, tolerance):
    """Takes up a measurement from its rows in the session's CSV (the
    launches, or a scroll CSV's swipes, in the order they were made), so the
    stop rule judges it as an unbroken session would have. Every turn makes
    per_turn runs, so turns end at multiples of it: after a whole turn, the
    last per_turn runs are that turn, and a measurement whose median was
    still moving carries on rather than stopping at its minimum. A turn the
    stop cut short is finished first, and judged whole."""
    if measure.kind in SCROLL_KINDS:
        runs = list(dict.fromkeys(row["run"] for row in rows))
        measure.runs = len(runs)
        measure.samples = measure.samples_of(rows)

        def samples_before(count):
            earlier = set(runs[:count])
            return len(measure.samples_of([row for row in rows if row["run"] in earlier]))

    elif measure.kind == "rows":
        # A row per step: each launch's are added up, as run_rows does.
        totals = rows_totals(rows)
        measure.runs = len(totals)
        measure.samples = list(totals)

        def samples_before(count):
            return count

    else:
        measure.runs = len(rows)
        measure.samples = [float(row["fully_drawn_ms"]) for row in rows if row.get("fully_drawn_ms")]

        def samples_before(count):
            return sum(1 for row in rows[:count] if row.get("fully_drawn_ms"))

    cut_short = measure.runs % measure.per_turn
    if cut_short and measure.runs < measure.maximum:
        measure.pending = measure.per_turn - cut_short
        measure.pending_before = samples_before(measure.runs - cut_short)
        measure.done = False
        return
    measure.finish_turn(samples_before(max(0, measure.runs - measure.per_turn)), tolerance)


def rows_totals(rows):
    """Each launch's steps of the rows screen added up, in the order they were
    made, from rows.csv's rows (a row per step, a launch's sharing its run
    number and timestamp)."""
    totals = {}
    for row in rows:
        if row.get("phase_ms"):
            key = (row["run"], row["timestamp"])
            totals[key] = totals.get(key, 0.0) + float(row["phase_ms"])
    return list(totals.values())


def plan(apps, screens, measures, runs, per_turn):
    """Every app's measurements, in the order a turn makes them: scrolling
    first (its first run is the Pokédex's warm-up), then the busy Pokédex's
    scroll runs, then the Pokédex's launches, then each mount screen, then the
    rows screen, for the apps that have one. Every app scrolls, Flutter
    included: its list isn't a UIScrollView, so it signposts its own
    scrolling, which the scroll test measures in place of UIKit's
    (ios_scroll.py, #1624)."""
    plans = {}
    for app in apps:
        items = []
        if "scroll" in measures:
            items.append(Measure(app, "scroll", POKEDEX, *runs["scroll"], per_turn["scroll"]))
        if "blank" in measures:
            for variant, screen in BLANK_SCREENS.items():
                if variant == "busy-launch" and app in NO_BLANK_APPS:
                    # It's made for its first row, which the probe can't see
                    # in these apps, so it would only heat the phone.
                    continue
                items.append(Measure(app, "blank", screen, *runs["blank"], per_turn["blank"], variant))
        if "launch" in measures:
            items.append(Measure(app, "launch", POKEDEX, *runs["launch"], per_turn["launch"]))
        if "mount" in measures:
            for kind, count in screens:
                items.append(Measure(app, "mount", mount_screen(kind, count), *runs["mount"], per_turn["mount"]))
        if "rows" in measures and app in ROWS_APPS:
            items.append(Measure(app, "rows", ROWS, *runs["rows"], per_turn["rows"]))
        plans[app] = items
    return plans


def by_screen(items):
    """A turn's measurements still to make, grouped by the screen they launch
    on, in order: the Pokédex's scrolling and launches together."""
    groups = {}
    for item in items:
        if not item.done:
            groups.setdefault(item.screen, []).append(item)
    return list(groups.items())


def needs_network(screen):
    """Whether a screen reaches the fixture server, so the first launch of a
    new install on it asks for local network access: the Pokédex and the
    image screens. A new install is warmed up on its build's own screen (the
    Pokédex, or the rows screen, which never reaches the server), and the
    answer holds for every screen launched after it."""
    return screen == POKEDEX or "-image-" in screen


# MARK: - Reports


def report_values(report, token, memory, partial=False, app_report=False):
    """A launch's CSV cells from the app's report, or None when the report
    isn't this launch's or isn't complete yet: fully drawn, the first frame
    (which a Lynx app's engine thread can report drawn before the main
    thread's first pass commits) and, if memory, the memory reading. partial
    takes a report with fully drawn and without the rest, once waiting has
    run out. app_report waits for the app's own report too (the rows
    screen's steps), which partial doesn't excuse, and adds it, parsed, as
    "app_report". Raises ValueError for a prewarmed process, which iOS started
    before the launch, so its start says nothing of it."""
    if not report or report.get("token") != token:
        return None
    if report.get("prewarmed"):
        raise ValueError("iOS had prewarmed the process")
    start = report.get("start_ns")
    fully_drawn = report.get("fully_drawn_ns")
    if not start or fully_drawn is None:
        return None
    if app_report and not report.get("app_report"):
        return None
    if not partial and ("first_frame_ns" not in report or (memory and "memory_bytes" not in report)):
        return None
    ms = lambda ns: f"{(ns - start) / 1e6:.1f}" if ns else ""
    mb = lambda b: f"{b / 1048576:.1f}" if b else ""
    mount_start = report.get("mount_start_ns")
    values = {
        "first_frame_ms": ms(report.get("first_frame_ns")),
        "fully_drawn_ms": ms(fully_drawn),
        "mount_ms": ios_launch.mount_ms(fully_drawn, mount_start),
        "memory_mb": mb(report.get("memory_bytes")),
        "peak_memory_mb": mb(report.get("peak_memory_bytes")),
        "thermal_state": report.get("thermal_state", ""),
    }
    if app_report:
        values["app_report"] = json.loads(report["app_report"])
    return values


def rows_problem(steps):
    """Why a launch's rows (rows_rows) can't count, or None if they can: the
    app sent no report, or its steps aren't ROWS_STEPS."""
    if not steps:
        return "no report from the app"
    names = [step["phase"] for step in steps]
    if names != ROWS_STEPS:
        return f"the app reported the steps {', '.join(names)}, not {', '.join(ROWS_STEPS)}"
    return None


def rows_rows(values):
    """The rows CSV's cells for each step in a launch's report: what the app
    measured, and the launch's own marks. A column the app doesn't measure
    (AngularLynx's engine reports no collections; Lynx has nothing cloned) is
    left empty."""
    report = values["app_report"]
    cell = lambda value: "" if value is None else value
    return [
        {
            "phase": phase["name"],
            "phase_ms": cell(phase.get("ms")),
            "renderer_ms": cell(phase.get("renderer_ms")),
            "native_ms": cell(phase.get("native_ms")),
            "gc_ms": cell(phase.get("gc_ms")),
            "allocated_mb": cell(phase.get("allocated_mb")),
            "created": cell(phase.get("created")),
            "cloned": cell(phase.get("cloned")),
            "native_calls": cell(phase.get("native_calls")),
            "boot_ms": cell(report.get("boot_ms")),
            "fully_drawn_ms": values["fully_drawn_ms"],
            "mount_ms": values["mount_ms"],
            "thermal_state": values["thermal_state"],
        }
        for phase in report.get("phases", [])
    ]


# MARK: - Devices


class ToolError(subprocess.CalledProcessError):
    """A devicectl or simctl command that failed, with what it wrote to
    stderr in its message: the commands capture their output, and a
    traceback of a bare CalledProcessError says only "returned non-zero exit
    status 1", which leaves out why an install failed (#1523)."""

    def __str__(self):
        message = super().__str__()
        return f"{message}\n{self.stderr.strip()}" if self.stderr and self.stderr.strip() else message


def run_tool(command, timeout):
    try:
        return subprocess.run(command, check=True, capture_output=True, text=True, timeout=timeout)
    except subprocess.CalledProcessError as error:
        raise ToolError(error.returncode, error.cmd, error.output, error.stderr) from None


def clear_benchmark_apps(device):
    """Takes every benchmark build off the device before the first install:
    one an earlier session left behind (a failed or interrupted run, or a
    cross-check stopped partway) would make the first install a fourth app of
    a free team's three, and devicectl refuses it (#1523). Every benchmark
    app has one of these two bundle IDs (bundle_id_for), whichever apps this
    command measures. A build that isn't there is what's wanted."""
    for bundle_id in (ios_mount.OURS, ios_mount.RIVAL):
        try:
            device.uninstall(bundle_id)
        except subprocess.CalledProcessError:
            pass


class Phone:
    """An iPhone over USB, through devicectl and ideviceinfo."""

    simulator = False

    def __init__(self, udid, team):
        self.udid = udid
        self.team = team
        self.xctestrun = None
        self.work = tempfile.mkdtemp(prefix="ios-session-")

    def info(self):
        device = ios_launch.device_value(self.udid, "ProductType")
        version = ios_launch.device_value(self.udid, "ProductVersion")
        build = ios_launch.device_value(self.udid, "BuildVersion")
        return device, f"{version} ({build})"

    def conditions(self):
        battery = "com.apple.mobile.battery"
        return {
            "battery_percent": ios_launch.device_value(self.udid, "BatteryCurrentCapacity", battery),
            "charging": ios_launch.device_value(self.udid, "BatteryIsCharging", battery),
        }

    def devicectl(self, noun, verb, *args, timeout=120):
        # --device straight after the command: after a launch's bundle ID,
        # devicectl would hand it to the app as an argument.
        return run_tool(["xcrun", "devicectl", "device", noun, verb, "--device", self.udid, *args], timeout)

    def install(self, path):
        self.devicectl("install", "app", path, timeout=600)

    def uninstall(self, bundle_id):
        self.devicectl("uninstall", "app", bundle_id)

    def launch(self, bundle_id, env):
        output = os.path.join(self.work, "launch.json")
        self.devicectl(
            "process", "launch",
            "--terminate-existing",
            "--environment-variables", json.dumps(env),
            "--json-output", output,
            bundle_id,
        )
        with open(output) as file:
            return find_pid(json.load(file))

    def terminate(self, bundle_id, pid):
        if pid:
            # The process may have ended already: that's what's wanted.
            try:
                self.devicectl("process", "terminate", "--pid", str(pid), "--kill")
            except subprocess.CalledProcessError:
                pass

    def read_report(self, bundle_id, timeout):
        local = os.path.join(self.work, "bench-timing.json")
        if os.path.exists(local):
            os.remove(local)
        try:
            self.devicectl(
                "copy", "from",
                "--domain-type", "appDataContainer",
                "--domain-identifier", bundle_id,
                "--source", REPORT,
                "--destination", local,
                timeout=timeout,
            )
            with open(local) as file:
                return json.load(file)
        except (subprocess.SubprocessError, OSError, ValueError):
            # Not written yet, or a copy that didn't finish in time: either
            # way, no report this time (await_report tries again until its
            # deadline).
            return None

    def prepare_runner(self):
        """Builds the scroll test's runner and installs it before any
        benchmark app comes off, so the team's developer stays trusted (#867):
        its first test run would install it only after the first swap."""
        print("building the UI test runner", flush=True)
        self.xctestrun = ios_scroll.build_runner(self.udid, self.team, os.path.join(self.work, "build"))
        products = os.path.dirname(self.xctestrun)
        runners = glob.glob(os.path.join(products, "*-iphoneos", "*-Runner.app"))
        if not runners:
            raise SystemExit(f"no UI test runner app in {products}")
        self.install(runners[0])

    def warm_up(self, bundle_id, build):
        """The unmeasured launch after an install: the runner's testWarmUp,
        which allows the local network prompt, for a build that reaches the
        fixture server; a plain launch otherwise."""
        if not needs_network(build):
            return plain_warm_up(self, bundle_id)
        result_bundle = os.path.join(self.work, f"warm-up-{time.time_ns()}.xcresult")
        result = subprocess.run(
            [
                "xcodebuild", "test-without-building",
                "-xctestrun", self.xctestrun,
                "-destination", f"id={self.udid}",
                "-resultBundlePath", result_bundle,
                f"-only-testing:{ios_scroll.WARM_UP_TEST}",
            ],
            capture_output=True,
            text=True,
            env={**os.environ, "TEST_RUNNER_BENCH_BUNDLE_ID": bundle_id},
        )
        shutil.rmtree(result_bundle, ignore_errors=True)
        if result.returncode != 0:
            raise RuntimeError(f"the warm-up failed: {(result.stdout + result.stderr).strip()[-800:]}")

    def scroll(self, bundle_id, swipes, name, app_env=None, keep=None):
        return ios_scroll.run_once(self.udid, self.xctestrun, bundle_id, swipes, self.work, name, app_env, keep=keep)

    def blank_report(self, bundle_id):
        return ios_scroll.read_blank_report(self.udid, bundle_id, self.work)

    def close_benchmark(self):
        """Ends the benchmark app the UI test left open: a busy one would go
        on heating the phone until the next run. Found by its path, since
        XCTest launched it and only it knows the process. Returns once the
        phone lists none, as terminate() says nothing of a kill that failed,
        and raises RuntimeError if it can't be made sure of."""
        output = os.path.join(self.work, "processes.json")
        problem = "it's still running"
        for _ in range(CLOSE_TRIES):
            try:
                self.devicectl("info", "processes", "--json-output", output)
                with open(output) as file:
                    running = benchmark_processes(json.load(file))
            except (subprocess.SubprocessError, OSError, ValueError, KeyError) as error:
                problem = str(error)
                continue
            if not running:
                return
            for pid in running:
                self.terminate(None, pid)
            time.sleep(1)
        raise RuntimeError(problem)


class Simulator:
    """A booted iOS Simulator, through simctl."""

    simulator = True

    def __init__(self, udid):
        self.udid = udid

    def info(self):
        return ios_launch.simulator_info(self.udid)

    def conditions(self):
        return {}

    def simctl(self, *args, timeout=120):
        return run_tool(["xcrun", "simctl", *args], timeout)

    def install(self, path):
        self.simctl("install", self.udid, path)

    def uninstall(self, bundle_id):
        self.simctl("uninstall", self.udid, bundle_id)

    def launch(self, bundle_id, env):
        # simctl hands the app every SIMCTL_CHILD_-prefixed variable.
        child = {**os.environ, **{f"SIMCTL_CHILD_{key}": value for key, value in env.items()}}
        output = subprocess.run(
            ["xcrun", "simctl", "launch", "--terminate-running-process", self.udid, bundle_id],
            check=True,
            capture_output=True,
            text=True,
            env=child,
        ).stdout
        # "<bundle id>: <pid>"
        return int(output.strip().rsplit(":", 1)[1])

    def terminate(self, bundle_id, pid):
        subprocess.run(["xcrun", "simctl", "terminate", self.udid, bundle_id], capture_output=True)

    def read_report(self, bundle_id, timeout):
        try:
            container = self.simctl("get_app_container", self.udid, bundle_id, "data", timeout=timeout).stdout.strip()
            with open(os.path.join(container, REPORT)) as file:
                return json.load(file)
        except (subprocess.SubprocessError, OSError, ValueError):
            return None

    def prepare_runner(self):
        pass

    def warm_up(self, bundle_id, build):
        return plain_warm_up(self, bundle_id)

    def scroll(self, bundle_id, swipes, name, app_env=None, keep=None):
        raise SystemExit("scrolling runs on a phone: leave it out with --measures launch,mount,rows")


def find_pid(result):
    """The launched process's pid in devicectl's JSON output, wherever its
    version puts it (result.process.processIdentifier in Xcode 27)."""
    if isinstance(result, dict):
        if isinstance(result.get("processIdentifier"), int):
            return result["processIdentifier"]
        values = result.values()
    elif isinstance(result, list):
        values = result
    else:
        return None
    for value in values:
        pid = find_pid(value)
        if pid:
            return pid
    return None


def await_report(device, bundle_id, token, memory, timeout, first_wait, app_report=False):
    """Reads the app's report until it holds this launch's values, or until
    timeout seconds have passed. Returns its CSV cells, or None (and says
    what the report held last). app_report waits for the app's own report
    too (report_values)."""
    time.sleep(first_wait)
    deadline = time.monotonic() + timeout
    while True:
        # Each read gets what's left of the timeout (a second at least, for
        # the last one), so a copy that hangs can't hold the session past it.
        report = device.read_report(bundle_id, max(1.0, deadline - time.monotonic()))
        values = report_values(report, token, memory, app_report=app_report)
        if values is not None:
            return values
        if time.monotonic() > deadline:
            values = report_values(report, token, memory, partial=True, app_report=app_report)
            if values is not None:
                print(f"{bundle_id}: no first frame or memory by the deadline", file=sys.stderr, flush=True)
                return values
            if report is None:
                why = "no report in the app's container"
            elif report.get("token") != token:
                why = "only an earlier launch's report"
            else:
                why = f"an incomplete report: {', '.join(sorted(report))}"
            print(f"{bundle_id}: {why} after {first_wait + timeout:.0f} s", file=sys.stderr, flush=True)
            return None
        time.sleep(0.5)


def launch_env(token, screen):
    """A launch's environment: BENCH_TIMING turns on the probe's timing, and
    BENCH_SCREEN names the screen the app opens on, which each app reads
    before it renders anything (benchmarks/SPEC.md, "Benchmark screens")."""
    env = {"BENCH_TIMING": token}
    query = screen_query(screen)
    if query:
        env["BENCH_SCREEN"] = query
    return env


def plain_warm_up(device, bundle_id, screen=POKEDEX):
    """Launches the app on the screen once and ends it once it's drawn (or
    after 15 s)."""
    token = uuid.uuid4().hex
    pid = device.launch(bundle_id, launch_env(token, screen))
    try:
        await_report(device, bundle_id, token, False, 15, 1)
    finally:
        device.terminate(bundle_id, pid)


# MARK: - The session


class Session:
    def __init__(self, args, device, builds):
        self.args = args
        self.device = device
        self.builds = builds  # {app: {build: path}}
        self.installed = None  # (app, build)
        self.scrolls = 0  # scroll runs since that install (INSTALL_RUN)
        self.previous = ""  # (app, screen) launched last, or ""
        self.failures = 0
        self.date = args.date
        self.folder = os.path.join(args.out_dir, f"session-{self.date}")
        os.makedirs(self.folder, exist_ok=True)
        self.machine, self.os_build = device.info()
        self.writers = {}

    def writer(self, name, fields):
        """The session's CSV for a measurement (launch, mount-view-1500 or
        scroll), opened to append."""
        if name not in self.writers:
            path = os.path.join(self.folder, f"{name}.csv")
            ios_mount.check_outs([path], fields)
            new_file = not os.path.exists(path) or os.path.getsize(path) == 0
            file = open(path, "a", newline="")
            writer = csv.DictWriter(file, fieldnames=fields)
            if new_file:
                writer.writeheader()
            self.writers[name] = (file, writer)
        return self.writers[name][1]

    def write(self, name, fields, rows):
        writer = self.writer(name, fields)
        writer.writerows(rows)
        self.writers[name][0].flush()

    def close(self):
        for file, _ in self.writers.values():
            file.close()

    def swap_in(self, app, build):
        """Puts the build (build_for()) on the phone, in place of the one
        there. Returns whether it installed it, so turn() warms a new install
        up."""
        if self.installed == (app, build):
            return False
        if self.installed:
            self.device.uninstall(bundle_id_for(self.installed[0]))
        print(f"== {app} {build}: installing", flush=True)
        self.device.install(self.builds[app][build])
        self.installed = (app, build)
        self.scrolls = 0
        return True

    def previous_app(self, app, screen):
        """previous_app's value for a launch on the screen: the app's name
        when the process before was the same app on the same screen, so the
        Benchmarks page and summarize.py count the launch as "again";
        otherwise the other app, or app:screen for the same app's other
        screen, which was a different process (as ios_mount.split_session has
        it)."""
        if not self.previous:
            return ""
        before_app, before_screen = self.previous
        if (before_app, before_screen) == (app, screen):
            return app
        return before_app if before_app != app else f"{before_app}:{before_screen}"

    def base_row(self, app, run):
        return {
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
            "device": self.machine,
            "os_build": self.os_build,
            "app": app,
            "bundle_id": bundle_id_for(app),
            "run": run,
            **self.device.conditions(),
        }

    def launch_once(self, measure):
        """One measured launch: its row, or None if the app didn't report."""
        app, screen = measure.app, measure.screen
        bundle_id = bundle_id_for(app)
        row = self.base_row(app, measure.runs + 1)
        row["previous_app"] = self.previous_app(app, screen)
        row["host_load"] = f"{os.getloadavg()[0]:.1f}"
        token = uuid.uuid4().hex
        env = launch_env(token, screen)
        memory = measure.kind == "launch"
        rows = measure.kind == "rows"
        if memory:
            env["BENCH_MEMORY_AT"] = str(self.args.memory_at)
        # The rows screen reports once its last step is done, about 4 s after
        # it's drawn (data/rows.ts: STEP_MS a step).
        first_wait = self.args.memory_at if memory else self.args.rows_wait if rows else 1
        try:
            pid = self.device.launch(bundle_id, env)
        except subprocess.CalledProcessError as error:
            print(f"{app} {screen}: the launch failed: {error.stderr.strip()[-500:]}", file=sys.stderr, flush=True)
            return None
        finally:
            # A failed launch may still have started the app.
            self.previous = (app, screen)
        try:
            values = await_report(
                self.device,
                bundle_id,
                token,
                memory,
                self.args.report_timeout,
                first_wait,
                app_report=rows,
            )
        except ValueError as error:
            print(f"{app} {screen}: {error}, launching again", file=sys.stderr, flush=True)
            values = None
        finally:
            self.device.terminate(bundle_id, pid)
        time.sleep(self.args.rest)
        if values is None:
            return None
        return {**row, **values}

    def run_launches(self, measure):
        """A turn of launches of the Pokédex or a mount screen."""
        name = measure.csv_name
        before = measure.turn_start()
        turn, made = measure.turn_runs(), 0
        while made < turn:
            row = self.launch_once(measure)
            if row is None or not row["fully_drawn_ms"]:
                self.failures += 1
                print(f"{measure.app} {measure.screen}: no report from the app", file=sys.stderr, flush=True)
                if self.failures >= FAILURES_IN_A_ROW:
                    raise SystemExit(f"{self.failures} launches in a row didn't report: ending the session")
                continue
            self.failures = 0
            measure.runs += 1
            made += 1
            measure.samples.append(float(row["fully_drawn_ms"]))
            self.write(name, measure.fields, [row])
            print(
                f"{measure.app:>20} {measure.screen:<18} run {measure.runs:>2}: "
                f"first frame {row['first_frame_ms'] or '-':>7} ms, fully drawn {row['fully_drawn_ms']:>7} ms, "
                f"mount {row['mount_ms'] or '-':>7} ms, memory {row['memory_mb'] or '-'} MB, "
                f"{row['thermal_state']}, battery {row.get('battery_percent') or '-'}%",
                flush=True,
            )
        measure.finish_turn(before, self.args.tolerance)

    def run_rows(self, measure):
        """A turn of launches of the rows screen, each writing a row per step.
        The stop rule watches each launch's steps added up."""
        before = measure.turn_start()
        turn, made = measure.turn_runs(), 0
        while made < turn:
            row = self.launch_once(measure)
            steps = rows_rows(row) if row is not None else []
            problem = rows_problem(steps)
            if problem:
                self.failures += 1
                print(f"{measure.app} {measure.screen}: {problem}", file=sys.stderr, flush=True)
                if self.failures >= FAILURES_IN_A_ROW:
                    raise SystemExit(f"{self.failures} launches in a row didn't report: ending the session")
                continue
            self.failures = 0
            measure.runs += 1
            made += 1
            base = {key: row[key] for key in ROWS_FIELDS if key in row}
            self.write("rows", measure.fields, [{**base, **step} for step in steps])
            total = sum(float(step["phase_ms"]) for step in steps if step["phase_ms"] != "")
            measure.samples.append(total)
            print(
                f"{measure.app:>20} rows run {measure.runs:>2}: "
                + ", ".join(f"{step['phase']} {float(step['phase_ms']):.1f}" for step in steps)
                + f" ms, {row['thermal_state']}, battery {row.get('battery_percent') or '-'}%",
                flush=True,
            )
        measure.finish_turn(before, self.args.tolerance)

    def busy_ended(self):
        """What the session's folder says of the last busy run: when its app
        was closed, BUSY if that isn't sure, or None before the first."""
        try:
            with open(os.path.join(self.folder, BUSY_ENDED)) as file:
                return file.read().strip() or BUSY
        except FileNotFoundError:
            return None

    def note_busy(self, ended):
        with open(os.path.join(self.folder, BUSY_ENDED), "w") as file:
            file.write(f"{ended}\n")

    def start_rest(self):
        """The phone's rest counts from now: the busy app is known to have
        closed."""
        self.note_busy(f"{time.time():.0f}")

    def settle_busy(self):
        """Closes the busy app that an earlier session here may have left
        running (it was killed, or couldn't close it), so the rest after it
        can start."""
        if self.busy_ended() != BUSY:
            return
        try:
            self.device.close_benchmark()
        except (subprocess.SubprocessError, RuntimeError) as error:
            raise SystemExit(f"couldn't close the last session's busy app: {error}")
        self.start_rest()

    def rest_left(self):
        """Seconds of BLANK_REST still to go before the next run. Counted from
        the time in the session's folder, not one kept in memory, so a session
        that's stopped and started again can't cut the phone's rest short. All
        of it while a busy app may still be running (BUSY)."""
        ended = self.busy_ended()
        if ended is None:
            return 0
        if ended == BUSY:
            return BLANK_REST
        ended = float(ended)
        # At most the whole rest, should the Mac's clock have been set back.
        return min(BLANK_REST, max(0, math.ceil(ended + BLANK_REST - time.time())))

    def end_busy(self, measure):
        """Closes a busy Pokédex's app, and starts the phone's rest. After a
        run that failed too, whose app would stay busy through the rest. A
        busy app that can't be closed ends the session: a rest beside it would
        be none, so it starts once finish() has uninstalled the app, or the
        next session has closed it (settle_busy())."""
        problem = None
        try:
            self.device.close_benchmark()
        except (subprocess.SubprocessError, RuntimeError) as error:
            problem = f"{measure.app}: couldn't close the app: {error}"
        if measure.variant == "idle":
            if problem:
                # It does no work, and the next run's launch ends it.
                print(problem, file=sys.stderr, flush=True)
        elif problem:
            raise SystemExit(f"{problem}: ending the session")
        else:
            self.start_rest()

    def run_scrolls(self, measure):
        """A turn of scroll runs, each a launch and its swipes (ios_scroll):
        the plain Pokédex's, or a busy one's, whose rows also have what the
        probe saw of the list's blank space."""
        bundle_id = bundle_id_for(measure.app)
        blank = measure.kind == "blank"
        swiped = BLANK_SWIPES[measure.variant] if blank else self.args.swipes
        before = measure.turn_start()
        turn, made = measure.turn_runs(), 0
        while made < turn:
            row = self.base_row(measure.app, measure.runs + 1)
            row["host_load"] = f"{os.getloadavg()[0]:.1f}"
            app_env, token = {}, None
            if blank:
                token = uuid.uuid4().hex
                app_env = {"BENCH_SCREEN": measure.screen, "BENCH_BLANK": token, "BENCH_COOL": str(BLANK_COOL)}
                app_env["BENCH_REST"] = str(self.rest_left())
                if measure.variant in BLANK_SETTLE:
                    app_env["BENCH_SETTLE"] = str(BLANK_SETTLE[measure.variant])
                row["screen"] = measure.screen
                if measure.variant != "idle":
                    # Before the app opens, not after: however the session
                    # stops from here on, Ctrl+C at any point included, its
                    # folder says that the phone still needs its rest.
                    self.note_busy(BUSY)
            try:
                swipes, thermal = self.device.scroll(bundle_id, swiped, measure.app, app_env, keep=self.folder)
                self.scrolls += 1
                if not blank:
                    row[INSTALL_RUN] = self.scrolls
            except ios_scroll.NoScroll as error:
                self.scrolls += 1
                # Kept to this app's scrolling: a build that measures no
                # swipe (Flutter's from before it signposted its scrolling,
                # #1624), or whose list never gets past its first rows,
                # would otherwise end the session at its first turn, with the
                # other apps' and its own launches still to make.
                if blank:
                    self.end_busy(measure)
                measure.no_scroll += 1
                print(f"{measure.app} scroll: {error}", file=sys.stderr, flush=True)
                if measure.no_scroll >= ios_scroll.TRIES:
                    print(
                        f"{measure.app}: {measure.no_scroll} scroll runs in a row refused: leaving its scrolling out "
                        "(if they measured no swipe, rebuild it with `ios_session.py build --force`)",
                        file=sys.stderr,
                        flush=True,
                    )
                    measure.pending = 0
                    measure.done = measure.given_up = True
                    return
                continue
            except ios_scroll.TooHot as error:
                # Not tried again: the phone comes first, and what it would
                # measure while iOS slows it down isn't the app's. (The UI
                # test closes the app itself.)
                hot = f"{measure.app} {measure.name}: {error}: ending the session"
                try:
                    self.end_busy(measure)
                except SystemExit as closing:
                    # The heat is still what to say first.
                    hot += f" ({closing})"
                raise SystemExit(hot)
            except Exception as error:  # noqa: BLE001 - one bad run shouldn't end a session
                if not isinstance(error, ios_scroll.NotStarted):
                    self.scrolls += 1
                if blank:
                    self.end_busy(measure)
                self.failures += 1
                print(f"{measure.app} scroll: {error}", file=sys.stderr, flush=True)
                if self.failures >= FAILURES_IN_A_ROW:
                    raise SystemExit(f"{self.failures} runs in a row failed: ending the session")
                continue
            finally:
                self.previous = (measure.app, measure.screen)
            cells = [{} for _ in swipes]
            report = None
            if blank:
                if measure.app not in NO_BLANK_APPS:
                    report = self.device.blank_report(bundle_id)
                self.end_busy(measure)
            if blank and measure.app not in NO_BLANK_APPS:
                cells, run_cells, problem = ios_scroll.blank_values(report, token, len(swipes))
                row.update(run_cells)
                if problem:
                    # Made again, unlike ios_scroll.py's, which keeps it: a
                    # run without its blank columns has nothing for the stop
                    # rule, or for the page.
                    self.failures += 1
                    print(f"{measure.app} {measure.name}: {problem}", file=sys.stderr, flush=True)
                    if self.failures >= FAILURES_IN_A_ROW:
                        raise SystemExit(f"{self.failures} runs in a row failed: ending the session")
                    continue
            self.failures = 0
            measure.no_scroll = 0
            measure.runs += 1
            made += 1
            rows = [
                {**row, "swipe": i, "thermal_state": thermal, **values, **cells[i - 1]}
                for i, values in enumerate(swipes, 1)
            ]
            measure.samples += measure.samples_of(rows)
            self.write(measure.csv_name, measure.fields, rows)
            fps = sorted(float(s["fps"]) for s in swipes if s.get("fps"))
            print(
                f"{measure.app:>20} {measure.name} run {measure.runs:>2}: {len(swipes)} swipes, "
                f"fps median {fps[len(fps) // 2] if fps else '?'}, "
                + (
                    f"blank median {ios_scroll.middle(cells, 'blank_ms')} ms, first row {row.get('first_row_ms', '?')} ms, "
                    if blank
                    else ""
                )
                + thermal,
                flush=True,
            )
            time.sleep(self.args.rest)
        measure.finish_turn(before, self.args.tolerance)

    def turn(self, app, items):
        """An app's turn: each screen it still has to measure, in order, with
        one install for all those its build opens on (build_for())."""
        bundle_id = bundle_id_for(app)
        for screen, measures in by_screen(items):
            build = build_for(screen)
            installed = self.swap_in(app, build)
            if installed and measures[0].kind not in SCROLL_KINDS:
                print(f"== {app} {build}: warming up", flush=True)
                try:
                    self.device.warm_up(bundle_id, build)
                except (RuntimeError, subprocess.CalledProcessError) as error:
                    # Once more: a UI test run can fail to start, as one in
                    # each of #1454's scroll sessions did.
                    print(f"{app} {build}: {error}; warming up again", file=sys.stderr, flush=True)
                    self.device.warm_up(bundle_id, build)
                finally:
                    self.previous = (app, build)
            if self.previous != (app, screen) and measures[0].kind not in SCROLL_KINDS:
                # So the screen's first measured launch follows a launch of
                # the same screen, as each install's warm-up made it when each
                # screen was a build of its own: the files it reads are in
                # memory, and it's the "again" case like every other launch.
                print(f"== {app} {screen}: warming up", flush=True)
                try:
                    plain_warm_up(self.device, bundle_id, screen)
                except (subprocess.CalledProcessError, ValueError) as error:
                    # The measured launches say whether the app opens on it.
                    print(f"{app} {screen}: the warm-up failed: {error}", file=sys.stderr, flush=True)
                finally:
                    self.previous = (app, screen)
            for measure in measures:
                if measure.kind in SCROLL_KINDS:
                    self.run_scrolls(measure)
                elif measure.kind == "rows":
                    self.run_rows(measure)
                else:
                    self.run_launches(measure)

    def resume(self, plans):
        """Carries on a session that stopped: the runs already in the session's
        CSVs count, and a measurement is done if the stop rule would have
        ended it after its last turn there, or at its maximum."""
        # The CSVs hold the phone's model, which two phones can share, so
        # the session's folder keeps the UDID of the phone that started it:
        # runs on another phone of the same model aren't this session's.
        recorded = os.path.join(self.folder, DEVICE)
        if os.path.exists(recorded):
            with open(recorded) as file:
                udid = file.read().strip()
            if udid != self.device.udid:
                raise SystemExit(
                    f"{self.folder} is a session on {udid}, not {self.device.udid}: "
                    "give this session another --date or --out-dir"
                )
        for items in plans.values():
            for measure in items:
                path = os.path.join(self.folder, f"{measure.csv_name}.csv")
                if not os.path.exists(path):
                    continue
                with open(path, newline="") as file:
                    rows = [row for row in csv.DictReader(file) if row["app"] == measure.app]
                # Another phone's runs, or the same phone's on another iOS,
                # aren't this session's to carry on.
                other = {(row.get("device"), row.get("os_build")) for row in rows} - {(self.machine, self.os_build)}
                if other:
                    found = ", ".join(sorted(f"{d} {o}" for d, o in other))
                    raise SystemExit(
                        f"{path} holds runs on {found}, not {self.machine} {self.os_build}: "
                        "give this session another --date or --out-dir"
                    )
                resume_measure(measure, rows, self.args.tolerance)
                # A CSV with other columns, such as a scroll.csv from before
                # its `swiped` column (#1644), can't take this session's runs.
                # writer() refuses it too, but only once a run is made, which
                # would lose the run. One whose runs are all there is only
                # exported again, with its own columns, so it's fine as it is.
                if not measure.done:
                    ios_mount.check_outs([path], measure.fields)
                if measure.runs:
                    print(f"{measure.app} {measure.name}: {measure.runs} runs already", flush=True)
        # Only once the runs there are found to be this phone's, so a phone
        # refused above doesn't claim the session from the one that wrote them.
        if not os.path.exists(recorded):
            with open(recorded, "w") as file:
                file.write(self.device.udid + "\n")

    def run(self, plans):
        """Runs the session's rounds, after resume()."""
        apps = list(plans)
        round_number = 0
        while any(not m.done for items in plans.values() for m in items):
            round_number += 1
            print(f"=== round {round_number}", flush=True)
            for app in ios_launch.run_order(apps, round_number):
                self.turn(app, plans[app])
        print(f"=== done after {round_number} rounds", flush=True)

    def finish(self):
        """Uninstalls the last build, which leaves the runner (and the
        team's trust) on the phone, and splits the session's CSVs."""
        self.close()
        if self.installed:
            try:
                self.device.uninstall(bundle_id_for(self.installed[0]))
                if self.busy_ended() == BUSY:
                    # A session stopped in a busy run: uninstalling the app
                    # closed it.
                    self.start_rest()
            except subprocess.CalledProcessError as error:
                print(f"uninstalling {self.installed[0]} failed: {error.stderr}", file=sys.stderr, flush=True)
        if not self.args.no_export:
            split_for_website(self.folder, self.args.out_dir, self.date)


EXPORTED = "exported.txt"
DEVICE = "device.txt"
# When the last busy run's app was closed, in seconds since 1970, or BUSY from
# before the run until that's sure.
BUSY_ENDED = "busy-ended.txt"
BUSY = "running"


def split_for_website(folder, out_dir, date):
    """Writes each of the session's CSVs as one CSV per rival, holding the
    rival's rows and AngularLynx's, under the names the Benchmarks page
    reads (launch-<date>-<rival>.csv and so on). The session's own CSVs are
    the record: each per-rival CSV is written from them whole, replacing the
    one an earlier part of the session wrote (a session run again carries on,
    see resume()).

    It replaces only the files it wrote itself, which <folder>/exported.txt
    lists by their full path, so a session folder moved under another
    --out-dir owns nothing there yet: another session's file under the same name, such as one
    ios_launch.py wrote that day, may be the only copy of its rows, so it's
    left alone and named (move it, or the session's folder, and run again).
    Each file is written beside its name and then moved over it, so an
    interruption leaves the earlier export whole."""
    manifest = os.path.join(folder, EXPORTED)
    owned = set()
    if os.path.exists(manifest):
        with open(manifest) as file:
            owned = {line.strip() for line in file if line.strip()}
    refused = []
    for path in sorted(glob.glob(os.path.join(folder, "*.csv"))):
        name = os.path.splitext(os.path.basename(path))[0]
        with open(path, newline="") as file:
            reader = csv.DictReader(file)
            fields = reader.fieldnames or []
            rows = list(reader)
        for rival, rival_rows in by_rival(rows).items():
            if name.startswith("mount-"):
                out = os.path.join(out_dir, f"mount-{date}-{name[len('mount-'):]}-{rival}.csv")
            else:
                out = os.path.join(out_dir, f"{name}-{date}-{rival}.csv")
            key = os.path.realpath(out)
            if os.path.exists(out) and key not in owned:
                refused.append(out)
                continue
            if key not in owned:
                owned.add(key)
                with open(manifest, "a") as file:
                    file.write(key + "\n")
            partial = out + ".partial"
            with open(partial, "w", newline="") as file:
                writer = csv.DictWriter(file, fieldnames=fields)
                writer.writeheader()
                writer.writerows(rival_rows)
            os.replace(partial, out)
            print(f"wrote {out}", flush=True)
    if refused:
        print(
            "left alone, as this session didn't write them (move them and run the session again to export):\n  "
            + "\n  ".join(refused),
            file=sys.stderr,
            flush=True,
        )


def by_rival(rows):
    """Each rival's rows with AngularLynx's, in the session's order. Without
    AngularLynx in the session, each app's rows alone."""
    apps = list(dict.fromkeys(row["app"] for row in rows))
    rivals = [app for app in apps if app != OURS]
    return {rival: [row for row in rows if row["app"] in (rival, OURS)] for rival in rivals}


# MARK: - Builds


def find_builds(folder, apps):
    """{app: {build: path to its .app}} from a --builds folder."""
    builds = {}
    for app in apps:
        for path in sorted(glob.glob(os.path.join(folder, app, "*.app"))):
            builds.setdefault(app, {})[os.path.splitext(os.path.basename(path))[0]] = path
    return builds


def platform(simulator):
    """The CFBundleSupportedPlatforms a build for the phone or the Simulator has."""
    return "iPhoneSimulator" if simulator else "iPhoneOS"


def info_plist(path):
    with open(os.path.join(path, "Info.plist"), "rb") as file:
        return plistlib.load(file)


def built_for(path):
    """The platform the .app at path was built for (iPhoneOS or iPhoneSimulator)."""
    return (info_plist(path).get("CFBundleSupportedPlatforms") or ["?"])[0]


def check_builds(builds, apps, needed, simulator):
    """Stops before the session if a build it needs is missing, has the
    wrong bundle ID or was built for the other platform, rather than
    partway through."""
    missing = []
    for app in apps:
        for build in needed:
            if build == ROWS and app not in ROWS_APPS:
                continue
            path = builds.get(app, {}).get(build)
            if not path:
                missing.append(f"{app}/{build}.app")
                continue
            bundle_id = info_plist(path).get("CFBundleIdentifier")
            if bundle_id != bundle_id_for(app):
                missing.append(f"{app}/{build}.app is {bundle_id}, not {bundle_id_for(app)}")
            if built_for(path) != platform(simulator):
                missing.append(f"{app}/{build}.app is built for {built_for(path)}, not {platform(simulator)}")
    if missing:
        raise SystemExit("builds missing from --builds (run `ios_session.py build`):\n  " + "\n  ".join(missing))


def build(args):
    """Builds each app's one build, which opens on the Pokédex and on each
    mount screen (build_for()), and the rows screen's build of the apps that
    have one, into --builds, one .app per build: build_ios_app.sh writes each
    app's builds to one place, so each is copied out before the next."""
    for app in args.apps:
        for name in [POKEDEX] + ([ROWS] if app in ROWS_APPS and not args.no_rows else []):
            out = os.path.join(args.builds, app, f"{name}.app")
            if os.path.exists(out) and not args.force:
                # A folder of the phone's builds isn't one of the Simulator's:
                # stop rather than keep them, or replace an hour of builds.
                if built_for(out) != platform(args.simulator):
                    raise SystemExit(
                        f"{out} is built for {built_for(out)}: use another --builds folder for "
                        f"{platform(args.simulator)}, or --force to replace it"
                    )
                print(f"{app} {name}: already built", flush=True)
                continue
            print(f"{app} {name}: building", flush=True)
            command = ["sh", os.path.join(HERE, "build_ios_app.sh")]
            if args.simulator:
                command.append("--simulator")
            built = subprocess.run(
                [*command, app, bundle_id_for(app), screen_query(name)],
                check=True,
                stdout=subprocess.PIPE,
                text=True,
            ).stdout.strip().splitlines()[-1]
            os.makedirs(os.path.dirname(out), exist_ok=True)
            shutil.rmtree(out, ignore_errors=True)
            subprocess.run(["ditto", built, out], check=True)


def parse_screens(text, simulator):
    """--screens: kind:count,..., none for no mount screens, or the default."""
    if text == "none":
        return []
    if text:
        return [(s.split(":")[0], int(s.split(":")[1])) for s in text.split(",")]
    return ios_mount.SIMULATOR_SCREENS if simulator else ios_mount.SCREENS


def positive(text):
    """A count over zero: a turn of no runs would never reach a minimum, and
    the session would start round after round."""
    value = int(text)
    if value <= 0:
        raise argparse.ArgumentTypeError(f"{text}: has to be over 0")
    return value


def parse_runs(text):
    """--*-runs' MIN:MAX."""
    low, high = (int(part) for part in text.split(":"))
    if not 0 < low <= high:
        raise argparse.ArgumentTypeError(f"{text}: MIN:MAX, with 0 < MIN <= MAX")
    return low, high


# MARK: - The cross-check


class Recording:
    """One Instruments recording of every process on the device, Points of
    Interest and dyld Activity, from start() until stop(): the launches the
    harness makes meanwhile are its own, not xctrace's."""

    def __init__(self, udid, trace, limit):
        self.command = [
            "xcrun", "xctrace", "record",
            "--instrument", "Points of Interest",
            "--instrument", "dyld Activity",
            "--device", udid,
            "--all-processes",
            "--time-limit", f"{limit}s",
            "--output", trace,
            "--no-prompt",
        ]
        self.trace = trace
        self.process = None
        self.output = []

    def start(self):
        # In a session of its own, as ios_launch.record_simulator's, so a
        # Ctrl-C at the terminal doesn't reach it before stop() does.
        self.process = subprocess.Popen(
            self.command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True
        )
        started = threading.Event()

        def read():
            for line in self.process.stdout:
                self.output.append(line)
                if "Ctrl-C to stop" in line:
                    started.set()
            started.set()

        threading.Thread(target=read, daemon=True).start()
        try:
            ready = started.wait(ios_launch.RECORDING_START_TIMEOUT) and self.process.poll() is None
        except BaseException:
            # Ctrl-C while it starts: xctrace, in its own session, wouldn't
            # see it, and would record until --time-limit.
            self.kill()
            raise
        if not ready:
            self.kill()
            raise SystemExit(f"xctrace didn't start recording: {''.join(self.output)[-800:]}")

    def stop(self):
        """Ends the recording as Ctrl-C does, and waits for xctrace to save it."""
        self.process.send_signal(signal.SIGINT)
        try:
            self.process.wait(timeout=600)
        except subprocess.TimeoutExpired:
            self.kill()
            raise SystemExit("xctrace hadn't saved the recording 10 minutes after it was stopped")
        if not os.path.exists(self.trace):
            raise SystemExit(f"xctrace saved no trace: {''.join(self.output)[-800:]}")

    def kill(self):
        if self.process and self.process.poll() is None:
            os.killpg(self.process.pid, signal.SIGKILL)
            self.process.wait()


def traced_launch(dyld, events, pid):
    """A launch's fully drawn and mount_ms as the trace has them, from dyld's
    start of the process: ios_launch.measure_light's reading, for one pid of
    an all-processes recording. None without the process's launch."""
    launches = [r for r in dyld if r["type"][1] == "Launch Executable" and ios_launch.of_pid(r["process"], pid)]
    if not launches:
        return None
    start = min(int(r["start"][0]) for r in launches)
    fully_drawn, mount_start = ios_launch.marks(events, pid, start)
    return {
        "fully_drawn_ms": f"{fully_drawn / 1e6:.1f}" if fully_drawn is not None else "",
        "mount_ms": ios_launch.mount_ms(fully_drawn, mount_start),
    }


def differences(pairs, columns):
    """The app's value minus the trace's, per app and column, over the
    launches both have."""
    found = {}
    for app, own, traced in pairs:
        for column in columns:
            if own.get(column) and traced.get(column):
                found.setdefault((app, column), []).append(float(own[column]) - float(traced[column]))
    return found


def timed(screen, values, app_launch=False):
    """Whether one side of a launch (the app's report, or the trace) has what
    the check compares: fully drawn, and the mount on a mount screen, or with
    --app-launch fully drawn and the first frame. A launch the trace has
    without them (its dyld launch, but no FullyDrawn mark), or whose report
    didn't come, is in no median, so it isn't covered."""
    if not values or not values.get("fully_drawn_ms"):
        return False
    if app_launch:
        return bool(values.get("first_frame_ms"))
    return screen == POKEDEX or bool(values.get("mount_ms"))


def not_compared(launches, app_launch=False):
    """The launches the check can't compare, as (app, screen, run, whose
    timing is missing), and how many of each app and screen it can: both
    the app and the trace have to time a launch (timed()) for it to be in
    the medians. A trace that dropped its older events (#1525), or a report
    that timed out, would otherwise leave the check covering only what it
    kept, and saying nothing of the rest."""
    missing, made = [], {}
    for app, screen, run, _, own, traced in launches:
        app_side, trace_side = timed(screen, own, app_launch), timed(screen, traced, app_launch)
        if not (app_side and trace_side):
            whose = "the app's and the trace's" if not (app_side or trace_side) else ("the app's" if trace_side else "the trace's")
            missing.append((app, screen, run, whose))
        found, total = made.get((app, screen), (0, 0))
        made[(app, screen)] = (found + (app_side and trace_side), total + 1)
    return missing, made


def cross_check(args, device, builds):
    """Checks the apps' own timing against Instruments: a recording of every
    process while the harness launches an app's Pokédex (and, with --screens,
    its mount screens) as a session does, one recording per app, then each
    launch's fully drawn and mount_ms from the app beside the same launch's
    from the trace.

    A recording per app, rather than one for the whole check, because the
    phone keeps only the newest minute or two of a recording of every
    process (#1525): dyld Activity takes tens of thousands of rows a minute,
    mostly the phone's own processes, and xctrace drops the oldest without a
    word and has no option to keep more. One recording for three apps' 30
    launches kept only the last app's. Each app's recording starts after its
    install and warm-up and is saved before the next install, which keeps it
    to an app's launches. The summary says how many of the launches each
    trace has, and the check fails if any is missing, so a trace that lost
    some can't pass for one that agrees.

    The trace times a launch from dyld's start of the process, the app from
    the kernel's, which comes a little before it, so the app's numbers should
    be the larger by the same few milliseconds in every app.

    It doesn't let xctrace launch the apps (ios_launch.py's way): xctrace
    starts a process suspended while it attaches, so the kernel's start time
    comes hundreds of milliseconds before dyld's (600 to 800 ms on the
    Simulator). --app-launch does it that way all the same, to compare the
    first frame, which only the App Launch template records: it prints how
    long each launch took from its first frame to fully drawn, in the app
    and in the trace, which the start doesn't move."""
    screens = parse_screens(args.screens, args.simulator) if args.screens else []
    checked = [POKEDEX] + [mount_screen(kind, count) for kind, count in screens]
    check_builds(builds, args.apps, [POKEDEX], args.simulator)
    if not device.simulator:
        device.prepare_runner()
    # After the runner, which keeps the team trusted with no benchmark app
    # on the phone, and before the first install, so a phone that's full
    # doesn't refuse it.
    clear_benchmark_apps(device)
    work = tempfile.mkdtemp(prefix="ios-cross-check-")
    out = writer = None
    fields = ["app", "screen", "run", "pid", "source", "first_frame_ms", "fully_drawn_ms", "mount_ms", "drawn_after_first_frame_ms"]
    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        new_file = not os.path.exists(args.out) or os.path.getsize(args.out) == 0
        out = open(args.out, "a", newline="")
        writer = csv.DictWriter(out, fieldnames=fields)
        if new_file:
            writer.writeheader()
    installed = None
    launches = []  # (app, screen, run, pid, own values, traced values or None)
    finished = False
    try:
        for app in args.apps:
            bundle_id = bundle_id_for(app)
            if installed:
                device.uninstall(installed)
            device.install(builds[app][POKEDEX])
            installed = bundle_id
            device.warm_up(bundle_id, POKEDEX)
            launches += check_app(args, device, app, bundle_id, checked, work)
        finished = True
    finally:
        try:
            if installed:
                device.uninstall(installed)
        except subprocess.SubprocessError as error:
            print(f"uninstalling {installed} failed: {error}", file=sys.stderr, flush=True)
        finally:
            # A check that stopped partway keeps what it recorded: a trace
            # it couldn't export, or the recording of a launch that failed,
            # is all there is to look into (or export again with xcrun
            # xctrace export). They can be hundreds of megabytes, so it says
            # where; a check that finished needs none of them.
            if finished or not os.listdir(work):
                shutil.rmtree(work, ignore_errors=True)
            else:
                print(f"the check stopped partway, so its recordings are kept at {work}", file=sys.stderr, flush=True)

    gap = lambda values: (
        f"{float(values['fully_drawn_ms']) - float(values['first_frame_ms']):.1f}"
        if values.get("fully_drawn_ms") and values.get("first_frame_ms")
        else ""
    )
    for app, screen, run, pid, own, traced in launches:
        own = {**own, "drawn_after_first_frame_ms": gap(own)}
        traced = {**traced, "drawn_after_first_frame_ms": gap(traced)}
        line = f"{app:>20} {screen:<18} run {run:>2}: fully drawn {own.get('fully_drawn_ms') or '-'} in the app, {traced.get('fully_drawn_ms') or '-'} in the trace"
        if screen != POKEDEX:
            line += f"; mount {own.get('mount_ms') or '-'} / {traced.get('mount_ms') or '-'}"
        if args.app_launch:
            line += f"; first frame to fully drawn {own['drawn_after_first_frame_ms'] or '-'} / {traced['drawn_after_first_frame_ms'] or '-'}"
        print(line, flush=True)
        if writer:
            for source, values in (("app", own), ("instruments", traced)):
                writer.writerow({"app": app, "screen": screen, "run": run, "pid": pid, "source": source, **{f: values.get(f, "") for f in fields[5:]}})
    if out:
        out.close()
    columns = ["drawn_after_first_frame_ms"] if args.app_launch else ["fully_drawn_ms", "mount_ms"]
    pairs = [
        (f"{app} {screen}", {**own, "drawn_after_first_frame_ms": gap(own)}, {**traced, "drawn_after_first_frame_ms": gap(traced)})
        for app, screen, _, _, own, traced in launches
    ]
    print("median difference, the app's own minus the trace's:", flush=True)
    for (label, column), values in differences(pairs, columns).items():
        print(f"{label:>40} {column}: {statistics.median(values):+.1f} ms over {len(values)} launches", flush=True)
    missing, made = not_compared(launches, args.app_launch)
    print("launches both the app and the trace time:", flush=True)
    for (app, screen), (found, total) in made.items():
        print(f"{app + ' ' + screen:>40} {found} of {total}", flush=True)
    if missing:
        raise SystemExit(
            f"the check compares {len(launches) - len(missing)} of the {len(launches)} launches, so the medians cover only those: "
            + ", ".join(f"{app} {screen} run {run} (no timing in {whose})" for app, screen, run, whose in missing)
        )


def check_app(args, device, app, bundle_id, checked, work):
    """One app's launches for the cross-check, each with what the trace has
    of it ({} for a launch it has nothing of): under a recording of their own
    (#1525), or with --app-launch one per launch."""
    recording = None
    launches = []  # (app, screen, run, pid, own values, traced values or None)
    try:
        if not args.app_launch:
            print(f"recording every process while {app} launches", flush=True)
            recording = Recording(args.device, os.path.join(work, f"{app}.trace"), args.time_limit)
            recording.start()
            # A moment before the first launch: on the phone, the first
            # launch of the first recording wasn't in its trace (#1525),
            # though xctrace had said it was recording.
            time.sleep(args.rest)
        for screen in checked:
            if screen != POKEDEX:
                plain_warm_up(device, bundle_id, screen)
            memory = screen == POKEDEX
            for run in range(1, args.runs + 1):
                token = uuid.uuid4().hex
                env = launch_env(token, screen)
                if args.app_launch:
                    trace = os.path.join(work, f"{app}-{screen}-{run}.trace")
                    ios_launch.record(args.device, bundle_id, trace, args.seconds, [], env=env)
                    traced = ios_launch.measure(trace)
                    shutil.rmtree(trace, ignore_errors=True)
                    own = report_values(device.read_report(bundle_id, 30), token, False, partial=True) or {}
                    launches.append((app, screen, run, "", own, traced))
                else:
                    if memory:
                        env["BENCH_MEMORY_AT"] = str(args.memory_at)
                    pid = device.launch(bundle_id, env)
                    try:
                        own = await_report(device, bundle_id, token, memory, 20, args.memory_at if memory else 1)
                    finally:
                        device.terminate(bundle_id, pid)
                    launches.append((app, screen, run, pid, own or {}, None))
                print(f"{app:>20} {screen:<18} run {run:>2}: {launches[-1][4].get('fully_drawn_ms') or '-'} ms in the app", flush=True)
                time.sleep(args.rest)
    finally:
        # The recording ends whatever happened, so xctrace doesn't record on
        # until --time-limit, and it's saved before the next app's install.
        if recording and recording.process and recording.process.poll() is None:
            print(f"saving {app}'s recording", flush=True)
            recording.stop()
    if not recording:
        return launches
    try:
        data = tables(recording.trace, "dyld-activity-interval", "PointsOfInterestEvents")
    except Exception as error:  # noqa: BLE001 - xctrace's errors, and its XML's
        # The check stops here, and keeps its work folder with the trace.
        raise SystemExit(f"exporting {app}'s trace failed ({error}): it's kept at {recording.trace}") from error
    shutil.rmtree(recording.trace, ignore_errors=True)
    return [
        (app, screen, run, pid, own, traced_launch(data["dyld-activity-interval"], data["PointsOfInterestEvents"], str(pid)) or {})
        for app, screen, run, pid, own, _ in launches
    ]


# MARK: - Main


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)

    def apps_list(text):
        apps = [app for app in text.split(",") if app]
        unknown = [app for app in apps if app not in APPS]
        if unknown:
            raise argparse.ArgumentTypeError(f"unknown apps: {', '.join(unknown)} (one of {', '.join(APPS)})")
        return apps

    def common(command):
        command.add_argument("--builds", required=True, help="the folder of builds (ios_session.py build)")
        command.add_argument("--apps", type=apps_list, default=APPS, help="comma-separated (default: all eight)")
        command.add_argument("--simulator", action="store_true", help="a booted iOS Simulator, with its builds")

    building = commands.add_parser("build", help="build every app, and the rows screen's build, into --builds")
    common(building)
    building.add_argument("--no-rows", action="store_true", help="leave the rows screen out")
    building.add_argument("--force", action="store_true", help="build again what's already in --builds")

    running = commands.add_parser("run", help="the session")
    common(running)
    running.add_argument("--device", required=True, help="the iPhone's UDID, or with --simulator a booted Simulator's")
    running.add_argument("--screens", help="kind:count,..., or none (default: as ios_mount.py)")
    running.add_argument(
        "--measures",
        default=None,
        help="comma-separated: launch, mount, rows, scroll and blank, the busy Pokédex's scroll runs "
        "(default: the first four, or launch,mount,rows with --simulator)",
    )
    running.add_argument("--launch-runs", type=parse_runs, default=(10, 20), help="Pokédex launches per app, MIN:MAX")
    running.add_argument("--mount-runs", type=parse_runs, default=(5, 10), help="launches per mount screen, MIN:MAX")
    running.add_argument("--scroll-runs", type=parse_runs, default=(4, 10), help="scroll runs per app, MIN:MAX")
    running.add_argument(
        "--blank-runs",
        type=parse_runs,
        default=(4, 6),
        help="scroll runs of each of the busy Pokédex's screens per app, MIN:MAX",
    )
    running.add_argument("--rows-runs", type=parse_runs, default=(10, 20), help="launches of the rows screen per app, MIN:MAX")
    running.add_argument("--launch-turn", type=positive, default=5, help="Pokédex launches per turn")
    running.add_argument("--mount-turn", type=positive, default=5, help="launches per mount screen per turn")
    running.add_argument("--scroll-turn", type=positive, default=2, help="scroll runs per turn")
    running.add_argument("--blank-turn", type=positive, default=2, help="scroll runs of each busy Pokédex screen per turn")
    running.add_argument("--rows-turn", type=positive, default=5, help="launches of the rows screen per turn")
    running.add_argument(
        "--tolerance",
        type=float,
        default=0.02,
        help="stop a measurement once its median moves by at most this fraction with a turn's runs (default 0.02)",
    )
    running.add_argument("--swipes", type=int, default=10, help="swipes measured per scroll run")
    running.add_argument("--memory-at", type=float, default=7, help="seconds from the process's start to read memory")
    running.add_argument("--report-timeout", type=float, default=20, help="seconds to wait for a launch's report")
    running.add_argument(
        "--rows-wait",
        type=float,
        default=5,
        help="seconds before the first read of the rows screen's report, which comes once its steps are done",
    )
    running.add_argument("--rest", type=float, default=2, help="seconds between launches")
    running.add_argument("--team", default=os.environ.get("TEAM_ID", "F64LTK85F6"), help="the runner's signing team")
    running.add_argument("--out-dir", help="where the CSVs go (default ../results/ios, or ios-simulator)")
    running.add_argument(
        "--no-export",
        action="store_true",
        help="keep only the session's own CSVs, without the per-rival ones the Benchmarks page reads (ios_short.py)",
    )
    running.add_argument(
        "--date",
        default=datetime.date.today().isoformat(),
        help="the CSVs' date, and the session-<date> folder a session carries on from (default: today)",
    )

    checking = commands.add_parser("cross-check", help="the app's timing beside Instruments', launch by launch")
    common(checking)
    checking.add_argument("--device", required=True)
    checking.add_argument("--runs", type=positive, default=5, help="launches per app and build")
    checking.add_argument("--screens", help="kind:count,... of mount screens to check too (default: only the Pokédex)")
    checking.add_argument("--memory-at", type=float, default=7, help="as for run")
    checking.add_argument("--rest", type=float, default=3, help="seconds between launches")
    checking.add_argument("--time-limit", type=int, default=3600, help="each app's recording's limit in seconds, in case it isn't stopped")
    checking.add_argument(
        "--app-launch",
        action="store_true",
        help="let xctrace launch each app with the App Launch template instead, to compare first frame to fully drawn",
    )
    checking.add_argument("--seconds", type=int, default=10, help="with --app-launch, how long each recording lasts")
    checking.add_argument("--team", default=os.environ.get("TEAM_ID", "F64LTK85F6"), help="the runner's signing team")
    checking.add_argument("--out", help="a CSV to append both sources' values to")

    args = parser.parse_args(argv)
    if args.command == "build":
        build(args)
        return
    device = Simulator(args.device) if args.simulator else Phone(args.device, args.team)
    builds = find_builds(args.builds, args.apps)
    if args.command == "cross-check":
        if args.app_launch and args.simulator:
            parser.error("--app-launch needs a phone: on the Simulator, the App Launch template records no phases")
        cross_check(args, device, builds)
        return

    measures = (args.measures or ("launch,mount,rows" if args.simulator else "launch,mount,rows,scroll")).split(",")
    problem = measures_problem(measures)
    if problem:
        parser.error(problem)
    if not args.out_dir:
        args.out_dir = os.path.join(HERE, "..", "results", "ios-simulator" if args.simulator else "ios")
    screens = parse_screens(args.screens, args.simulator)
    plans = plan(
        args.apps,
        screens,
        measures,
        {
            "launch": args.launch_runs,
            "mount": args.mount_runs,
            "rows": args.rows_runs,
            "scroll": args.scroll_runs,
            "blank": args.blank_runs,
        },
        {
            "launch": args.launch_turn,
            "mount": args.mount_turn,
            "rows": args.rows_turn,
            "scroll": args.scroll_turn,
            "blank": args.blank_turn,
        },
    )
    needed = sorted({build_for(m.screen) for items in plans.values() for m in items})
    check_builds(builds, args.apps, needed, args.simulator)
    session = Session(args, device, builds)
    # Before anything changes the phone or the exports: a session that
    # isn't this phone's to carry on stops here, with both as they were.
    session.resume(plans)
    session.settle_busy()
    if "blank" not in measures and session.rest_left():
        raise SystemExit(f"the phone rests for {session.rest_left()} s more after its last busy run: start again then")
    started = time.monotonic()
    try:
        if set(SCROLL_KINDS) & set(measures) or not args.simulator:
            # On the phone the runner keeps the team trusted while no
            # benchmark app is installed (#867), and allows the local
            # network prompt after each install of a build that needs it
            # (every launch is Pokédex's), so a phone session needs it
            # whatever it measures.
            device.prepare_runner()
        # Room for the first build: none of the benchmark apps is on the
        # phone until its turn (the runner keeps the team trusted).
        clear_benchmark_apps(device)
        session.run(plans)
    finally:
        session.finish()
        print(f"the session took {(time.monotonic() - started) / 60:.0f} minutes", flush=True)
    return [m for items in plans.values() for m in items if m.given_up]


if __name__ == "__main__":
    main()
