"""Tests for ios_session.py's stop rule, its turns and how it reads the apps'
reports (python3 -m unittest discover -s benchmarks/harness -p '*_test.py')."""

import csv
import json
import os
import plistlib
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ios_launch  # noqa: E402
import ios_scroll  # noqa: E402
import ios_session  # noqa: E402

MS = 1_000_000


def report(token="t", **values):
    """A probe report, its times in ns from a start at 1 s."""
    return {"token": token, "pid": 42, "start_ns": 1_000 * MS, "prewarmed": False, "thermal_state": "Nominal", **values}


class StableTest(unittest.TestCase):
    def test_runs_on_below_the_minimum(self):
        self.assertFalse(ios_session.stable([200] * 5, 0, 5, 10, 20, 0.02))

    def test_stops_at_the_maximum_however_the_median_moves(self):
        self.assertTrue(ios_session.stable([100] * 10 + [300] * 10, 10, 20, 10, 20, 0.02))

    def test_stops_once_a_turn_moves_the_median_by_little(self):
        samples = [200, 202, 198, 201, 199, 200, 203, 197, 201, 199]
        self.assertTrue(ios_session.stable(samples, 5, 10, 10, 20, 0.02))

    def test_runs_on_while_a_turn_moves_the_median(self):
        samples = [200, 201, 199, 200, 202, 240, 245, 238, 241, 250]
        self.assertFalse(ios_session.stable(samples, 5, 10, 10, 20, 0.02))

    def test_a_turn_that_measured_nothing_is_never_stable(self):
        self.assertFalse(ios_session.stable([200] * 10, 10, 10, 10, 20, 0.02))


class PlanTest(unittest.TestCase):
    def plans(self, measures=("launch", "mount", "scroll")):
        return ios_session.plan(
            ["angular-lynx", "react-native"],
            [("view", 1500), ("image", 5000)],
            measures,
            {"launch": (10, 20), "mount": (5, 10), "scroll": (4, 10)},
            {"launch": 5, "mount": 5, "scroll": 2},
        )

    def test_the_pokedex_scrolling_first_then_each_screen(self):
        groups = ios_session.by_screen(self.plans()["react-native"])
        self.assertEqual([screen for screen, _ in groups], ["pokedex", "mount-view-1500", "mount-image-5000"])
        self.assertEqual([m.kind for m in groups[0][1]], ["scroll", "launch"])

    def test_a_finished_measurement_is_left_out(self):
        items = self.plans()["react-native"]
        for measure in items:
            if measure.screen == "pokedex":
                measure.done = True
        self.assertEqual([screen for screen, _ in ios_session.by_screen(items)], ["mount-view-1500", "mount-image-5000"])

    def test_the_mount_screens_open_in_the_pokedex_build(self):
        self.assertEqual(ios_session.build_for("pokedex"), "pokedex")
        self.assertEqual(ios_session.build_for("mount-image-5000"), "pokedex")
        self.assertEqual(ios_session.build_for("rows"), "rows")

    def test_a_turn_never_goes_past_the_maximum(self):
        measure = self.plans(("launch",))["angular-lynx"][0]
        measure.runs = 18
        self.assertEqual(measure.turn_runs(), 2)

    def test_csv_names(self):
        names = [m.csv_name for m in self.plans()["angular-lynx"]]
        self.assertEqual(names, ["scroll", "launch", "mount-view-1500", "mount-image-5000"])

    def test_the_builds_that_ask_for_local_network_access(self):
        self.assertTrue(ios_session.needs_network("pokedex"))
        self.assertTrue(ios_session.needs_network("mount-image-1500"))
        self.assertFalse(ios_session.needs_network("mount-view-5000"))

    def test_a_screens_query(self):
        self.assertEqual(ios_session.screen_query("pokedex"), "")
        self.assertEqual(ios_session.screen_query("mount-text-5000"), "mount?kind=text&count=5000")
        self.assertEqual(ios_session.screen_query("rows"), "rows")

    def test_a_launch_names_its_screen_in_the_environment(self):
        self.assertEqual(ios_session.launch_env("t", "pokedex"), {"BENCH_TIMING": "t"})
        self.assertEqual(
            ios_session.launch_env("t", "mount-view-1500"),
            {"BENCH_TIMING": "t", "BENCH_SCREEN": "mount?kind=view&count=1500"},
        )

    def test_only_the_apps_with_a_rows_screen_measure_it(self):
        plans = ios_session.plan(
            ["angular-lynx", "angular-native", "react-native"],
            [("view", 1500)],
            ("launch", "rows"),
            {"launch": (10, 20), "rows": (10, 20)},
            {"launch": 5, "rows": 5},
        )
        self.assertEqual([m.csv_name for m in plans["angular-lynx"]], ["launch", "rows"])
        self.assertEqual([m.csv_name for m in plans["angular-native"]], ["launch", "rows"])
        self.assertEqual([m.csv_name for m in plans["react-native"]], ["launch"])
        self.assertFalse(ios_session.needs_network("rows"))

    def test_flutter_scrolls_too(self):
        # Its ListView isn't a UIScrollView, but it signposts its own
        # scrolling, which the scroll test measures in place of UIKit's
        # (#1624), so its turns scroll as every other app's do.
        plans = ios_session.plan(
            ["angular-lynx", "flutter"],
            [("view", 1500)],
            ("launch", "mount", "scroll"),
            {"launch": (10, 20), "mount": (5, 10), "scroll": (4, 10)},
            {"launch": 5, "mount": 5, "scroll": 2},
        )
        self.assertEqual([m.csv_name for m in plans["angular-lynx"]], ["scroll", "launch", "mount-view-1500"])
        self.assertEqual([m.csv_name for m in plans["flutter"]], ["scroll", "launch", "mount-view-1500"])


class ReportTest(unittest.TestCase):
    def test_waits_for_the_first_frame_unless_partial(self):
        drawn = report(fully_drawn_ns=1_190 * MS)
        self.assertIsNone(ios_session.report_values(drawn, "t", False))
        self.assertEqual(ios_session.report_values(drawn, "t", False, partial=True)["first_frame_ms"], "")

    def test_times_from_the_process_start(self):
        values = ios_session.report_values(
            report(first_frame_ns=1_120 * MS, fully_drawn_ns=1_190_500_000, mount_start_ns=1_100 * MS),
            "t",
            False,
        )
        self.assertEqual(values["first_frame_ms"], "120.0")
        self.assertEqual(values["fully_drawn_ms"], "190.5")
        self.assertEqual(values["mount_ms"], "90.5")
        self.assertEqual(values["memory_mb"], "")
        self.assertEqual(values["thermal_state"], "Nominal")

    def test_a_report_from_another_launch_is_ignored(self):
        self.assertIsNone(ios_session.report_values(report("old", fully_drawn_ns=1_190 * MS), "t", False))

    def test_waits_for_fully_drawn(self):
        self.assertIsNone(ios_session.report_values(report(first_frame_ns=1_120 * MS), "t", False))

    def test_waits_for_the_memory_when_asked(self):
        drawn = report(first_frame_ns=1_120 * MS, fully_drawn_ns=1_190 * MS)
        self.assertIsNone(ios_session.report_values(drawn, "t", True))
        values = ios_session.report_values(
            {**drawn, "memory_bytes": 52_428_800, "peak_memory_bytes": 62_914_560}, "t", True
        )
        self.assertEqual((values["memory_mb"], values["peak_memory_mb"]), ("50.0", "60.0"))

    def test_a_prewarmed_process_is_refused(self):
        with self.assertRaises(ValueError):
            ios_session.report_values({**report(fully_drawn_ns=1_190 * MS), "prewarmed": True}, "t", False)

    def test_waits_for_the_apps_own_report_when_asked(self):
        drawn = report(first_frame_ns=1_120 * MS, fully_drawn_ns=1_190 * MS, mount_start_ns=1_100 * MS)
        self.assertIsNone(ios_session.report_values(drawn, "t", False, app_report=True))
        # Running out of time doesn't excuse it: the steps are the measurement.
        self.assertIsNone(ios_session.report_values(drawn, "t", False, partial=True, app_report=True))
        steps = '{"boot_ms": 30.1, "phases": [{"name": "mount", "ms": 421.7, "native_ms": 294.8}]}'
        values = ios_session.report_values({**drawn, "app_report": steps}, "t", False, app_report=True)
        self.assertEqual(values["app_report"]["phases"][0]["name"], "mount")

    def test_a_row_per_step(self):
        values = {
            "fully_drawn_ms": "190.0",
            "mount_ms": "90.0",
            "thermal_state": "Nominal",
            "app_report": {
                "boot_ms": 30.1,
                "phases": [
                    {"name": "mount", "ms": 421.7, "renderer_ms": 126.9, "native_ms": 294.8, "created": 2003},
                    {"name": "select", "ms": 3.7, "gc_ms": 0.0, "cloned": 4},
                ],
            },
        }
        rows = ios_session.rows_rows(values)
        self.assertEqual([row["phase"] for row in rows], ["mount", "select"])
        self.assertEqual((rows[0]["phase_ms"], rows[0]["created"], rows[0]["gc_ms"]), (421.7, 2003, ""))
        self.assertEqual((rows[1]["gc_ms"], rows[1]["cloned"], rows[1]["boot_ms"]), (0.0, 4, 30.1))
        self.assertEqual((rows[1]["fully_drawn_ms"], rows[1]["mount_ms"]), ("190.0", "90.0"))

    def test_a_launch_counts_only_with_every_step_once_in_order(self):
        steps = lambda names: [{"phase": name} for name in names]
        self.assertIsNone(ios_session.rows_problem(steps(ios_session.ROWS_STEPS)))
        self.assertEqual(ios_session.rows_problem([]), "no report from the app")
        # A step replaced by the next before its commit, and one the report
        # came before.
        without_select = [name for name in ios_session.ROWS_STEPS if name != "select"]
        self.assertIn("the app reported the steps mount, replace, update10th, label1", ios_session.rows_problem(steps(without_select)))
        self.assertIsNotNone(ios_session.rows_problem(steps(ios_session.ROWS_STEPS[:-1])))
        self.assertIsNotNone(ios_session.rows_problem(steps(ios_session.ROWS_STEPS + ["clear"])))

    def test_finds_the_pid_in_devicectl_output(self):
        output = {"info": {"outcome": "success"}, "result": {"process": {"processIdentifier": 4242}}}
        self.assertEqual(ios_session.find_pid(output), 4242)


def dyld(start_ns, pid="42", kind="Launch Executable"):
    """A dyld-activity-interval row as xctrace_tables.tables() hands it back."""
    return {"type": (kind, kind, None), "start": (str(start_ns), None, None), "process": (None, f"App ({pid})", None)}


def event(time_ns, name, message=None, pid="42"):
    row = {"time": (str(time_ns), None, None), "process": (None, f"App ({pid})", None), "name": (name, name, None)}
    if message is not None:
        row["message"] = (message, message, None)
    return row


class TracedLaunchTest(unittest.TestCase):
    def test_times_each_pid_from_its_own_dyld_start(self):
        rows = [dyld(1_000 * MS, "42"), dyld(9_000 * MS, "43")]
        events = [
            event(1_100 * MS, "Mark", "MountStart", "42"),
            event(1_190 * MS, "Fully Drawn", pid="42"),
            event(9_205 * MS, "TTFD", pid="43"),
        ]
        self.assertEqual(ios_session.traced_launch(rows, events, "42"), {"fully_drawn_ms": "190.0", "mount_ms": "90.0"})
        self.assertEqual(ios_session.traced_launch(rows, events, "43"), {"fully_drawn_ms": "205.0", "mount_ms": ""})

    def test_a_pid_whose_launch_the_trace_missed(self):
        self.assertIsNone(ios_session.traced_launch([dyld(1_000 * MS, "42")], [], "7"))

    def test_differences_per_app_and_column(self):
        pairs = [
            ("flutter", {"fully_drawn_ms": "201.0", "mount_ms": ""}, {"fully_drawn_ms": "200.0", "mount_ms": "90"}),
            ("flutter", {"fully_drawn_ms": "203.0"}, {"fully_drawn_ms": "201.0"}),
        ]
        self.assertEqual(
            ios_session.differences(pairs, ["fully_drawn_ms", "mount_ms"]), {("flutter", "fully_drawn_ms"): [1.0, 2.0]}
        )


class ResumeTest(unittest.TestCase):
    def launches(self, *values):
        return [{"app": "flutter", "fully_drawn_ms": str(v)} for v in values]

    def test_a_measurement_still_moving_carries_on(self):
        measure = ios_session.Measure("flutter", "launch", "pokedex", 10, 20, 5)
        ios_session.resume_measure(measure, self.launches(*[100] * 5, *[200] * 5), 0.02)
        self.assertEqual(measure.runs, 10)
        self.assertFalse(measure.done)

    def test_a_steady_measurement_is_done(self):
        measure = ios_session.Measure("flutter", "launch", "pokedex", 10, 20, 5)
        ios_session.resume_measure(measure, self.launches(*[100] * 10), 0.02)
        self.assertTrue(measure.done)

    def test_one_at_its_maximum_is_done(self):
        measure = ios_session.Measure("flutter", "launch", "pokedex", 2, 4, 2)
        ios_session.resume_measure(measure, self.launches(100, 300, 500, 900), 0.02)
        self.assertTrue(measure.done)

    def test_a_turn_cut_short_is_finished_and_judged_whole(self):
        measure = ios_session.Measure("flutter", "launch", "pokedex", 10, 20, 5)
        # Two turns, the median moving from 100 to 150, and one run of a third.
        ios_session.resume_measure(measure, self.launches(100, 100, 100, 200, 200, 200, 100, 100, 200, 200, 150), 0.02)
        self.assertEqual((measure.runs, measure.done), (11, False))
        self.assertEqual(measure.turn_runs(), 4)
        self.assertEqual(measure.turn_start(), 10)
        # The four runs that finish the third turn: with its first, they
        # leave the median at 150, so it's done.
        measure.samples += [150, 150, 150, 150]
        measure.runs += 4
        measure.finish_turn(measure.turn_start(), 0.02)
        self.assertTrue(measure.done)
        self.assertEqual(measure.turn_runs(), 5)

    def test_the_rows_screen_adds_up_the_steps_of_each_launch(self):
        measure = ios_session.Measure("angular-native", "rows", "rows", 2, 10, 1)
        rows = [
            {"app": "angular-native", "run": run, "timestamp": f"t{run}", "phase": phase, "phase_ms": ms}
            for run, total in (("1", 100), ("2", 300))
            for phase, ms in (("mount", str(total - 10)), ("clear", "10"))
        ]
        ios_session.resume_measure(measure, rows, 0.02)
        self.assertEqual((measure.runs, measure.samples, measure.done), (2, [100.0, 300.0], False))
        ios_session.resume_measure(measure, rows[:2] + [{**rows[2], "phase_ms": "90"}, rows[3]], 0.02)
        self.assertTrue(measure.done)

    def test_scrolling_counts_its_last_turn_by_run(self):
        measure = ios_session.Measure("flutter", "scroll", "pokedex", 2, 10, 1)
        rows = [{"app": "flutter", "run": run, "cpu_ms": cpu} for run, cpu in (("1", "10"), ("1", "10"), ("2", "30"), ("2", "30"))]
        ios_session.resume_measure(measure, rows, 0.02)
        self.assertEqual((measure.runs, measure.done), (2, False))
        ios_session.resume_measure(measure, rows[:2] + [{**row, "cpu_ms": "10"} for row in rows[2:]], 0.02)
        self.assertTrue(measure.done)


class RecordingTest(unittest.TestCase):
    def test_ctrl_c_while_it_starts_ends_the_recorder(self):
        recording = ios_session.Recording("UDID", "unused.trace", 60)
        recording.command = ["sleep", "30"]
        # A real Ctrl-C, while start() waits for a "Ctrl-C to stop" that
        # sleep never prints.
        ios_session.threading.Timer(0.3, os.kill, (os.getpid(), signal.SIGINT)).start()
        with self.assertRaises(KeyboardInterrupt):
            recording.start()
        self.assertIsNotNone(recording.process.poll())
        recording.process.stdout.close()


class FakePhone:
    """devicectl on a phone of a free team, which holds three of its apps:
    any other install fails, as devicectl's does."""

    def __init__(self, *apps):
        self.apps = set(apps)
        self.installs = []

    def run(self, command, **kwargs):
        noun, verb, target = command[3], command[4], command[-1]
        if (noun, verb) == ("install", "app"):
            bundle_id = ios_session.bundle_id_for(target.split("/")[-2])
            if bundle_id not in self.apps and len(self.apps) >= 3:
                raise subprocess.CalledProcessError(1, command, "", "ERROR: The maximum number of apps for free development profiles has been reached.")
            self.apps.add(bundle_id)
            self.installs.append(bundle_id)
        elif (noun, verb) == ("uninstall", "app"):
            if target not in self.apps:
                raise subprocess.CalledProcessError(1, command, "", f"ERROR: {target} is not installed.")
            self.apps.remove(target)
        return subprocess.CompletedProcess(command, 0, "", "")


class CrossCheckTest(unittest.TestCase):
    def phone(self, launched=(7, 8)):
        phone = ios_session.Phone.__new__(ios_session.Phone)
        phone.udid, phone.work = "UDID", tempfile.mkdtemp()
        self.addCleanup(ios_session.shutil.rmtree, phone.work, True)
        phone.prepare_runner = mock.Mock()
        phone.warm_up = mock.Mock()
        # A pid per app, one launch each (runs=1).
        phone.launch = mock.Mock(side_effect=list(launched))
        return phone

    def cross_check(self, phone, fake, traced=("7", "8"), log=None, drawn=None, report=None, export_error=None, app_launch=False):
        """The cross-check of two apps, one launch each. The traces have
        the launches of traced, each with its FullyDrawn mark if it's in
        drawn (all of traced by default); each app's report is report
        (fully drawn by default), and export_error, if any, is what
        exporting a trace raises. app_launch is --app-launch. log gathers, in order, each install and
        each recording's start and stop."""
        drawn = traced if drawn is None else drawn
        report = {"fully_drawn_ms": "500"} if report is None else report
        args = mock.Mock(
            screens=None, apps=["angular-lynx", "react-native"], simulator=False, out=None,
            app_launch=app_launch, device="UDID", time_limit=60, runs=1, rest=0, memory_at=7, seconds=10,
        )
        builds = {app: {"pokedex": f"/b/{app}/pokedex.app"} for app in args.apps}
        log = [] if log is None else log
        installs = []

        def run(command, **kwargs):
            if command[3:5] == ["install", "app"]:
                log.append(("install", command[-1]))
            return fake.run(command, **kwargs)

        def recording(udid, trace, limit):
            made = mock.Mock(trace=trace)
            made.process.poll.return_value = None
            def start():
                # A trace on disk, as xctrace saves one, for a failed export to keep.
                os.makedirs(trace, exist_ok=True)
                log.append(("start", os.path.basename(trace)))

            made.start.side_effect = start
            made.stop.side_effect = lambda: log.append(("stop", os.path.basename(trace)))
            return made

        self.printed = []
        with (
            mock.patch.object(subprocess, "run", side_effect=run),
            mock.patch.object(ios_session, "check_builds"),
            mock.patch.object(ios_session, "Recording", side_effect=recording),
            mock.patch.object(
                ios_session,
                "tables",
                return_value={
                    "dyld-activity-interval": [dyld(1_000 * MS, pid) for pid in traced],
                    "PointsOfInterestEvents": [event(1_190 * MS, "Fully Drawn", pid=pid) for pid in drawn],
                },
                side_effect=export_error,
            ),
            mock.patch.object(ios_session, "await_report", return_value=report),
            mock.patch("builtins.print", side_effect=lambda *a, **k: self.printed.append(" ".join(map(str, a)))),
        ):
            ios_session.cross_check(args, phone, builds)

    def test_a_build_left_from_an_earlier_session_comes_off_first(self):
        # The runner, another of the team's apps, and a rival's build from
        # an earlier session: the first install would be a fourth app.
        fake = FakePhone("runner", "console", ios_session.ios_mount.RIVAL)
        phone = self.phone()
        self.cross_check(phone, fake)
        self.assertEqual(fake.installs, [ios_session.ios_mount.OURS, ios_session.ios_mount.RIVAL])
        # Only the team's other apps are left, as before the session.
        self.assertEqual(fake.apps, {"runner", "console"})
        # After the runner is on the phone, so the team stays trusted.
        phone.prepare_runner.assert_called_once()

    def test_a_phone_with_no_benchmark_build_is_fine(self):
        fake = FakePhone("runner", "console")
        self.cross_check(self.phone(), fake)
        self.assertEqual(fake.installs, [ios_session.ios_mount.OURS, ios_session.ios_mount.RIVAL])

    def test_each_app_has_a_recording_saved_before_the_next_install(self):
        # One recording for the whole check kept only its last minute or
        # two on the phone (#1525).
        log = []
        self.cross_check(self.phone(), FakePhone("runner"), log=log)
        self.assertEqual(
            log,
            [
                ("install", "/b/angular-lynx/pokedex.app"),
                ("start", "angular-lynx.trace"),
                ("stop", "angular-lynx.trace"),
                ("install", "/b/react-native/pokedex.app"),
                ("start", "react-native.trace"),
                ("stop", "react-native.trace"),
            ],
        )
        self.assertIn("angular-lynx pokedex 1 of 1", " ".join(" ".join(line.split()) for line in self.printed))

    def test_a_launch_the_trace_missed_fails_the_check(self):
        with self.assertRaises(SystemExit) as raised:
            self.cross_check(self.phone(), FakePhone("runner"), traced=("7",))
        self.assertEqual(
            str(raised.exception),
            "the check compares 1 of the 2 launches, so the medians cover only those: react-native pokedex run 1 (no timing in the trace's)",
        )
        printed = [" ".join(line.split()) for line in self.printed]
        self.assertIn("angular-lynx pokedex 1 of 1", printed)
        self.assertIn("react-native pokedex 0 of 1", printed)

    def test_a_launch_the_trace_has_without_fully_drawn_fails_the_check(self):
        # The dyld launch alone is in no median, so it can't count.
        with self.assertRaises(SystemExit) as raised:
            self.cross_check(self.phone(), FakePhone("runner"), drawn=("7",))
        self.assertEqual(
            str(raised.exception),
            "the check compares 1 of the 2 launches, so the medians cover only those: react-native pokedex run 1 (no timing in the trace's)",
        )

    def test_a_launch_whose_report_never_came_fails_the_check(self):
        # The trace times both launches, but with no report to pair them
        # with they're in no median.
        with self.assertRaises(SystemExit) as raised:
            self.cross_check(self.phone(), FakePhone("runner"), report={})
        self.assertEqual(
            str(raised.exception),
            "the check compares 0 of the 2 launches, so the medians cover only those: "
            "angular-lynx pokedex run 1 (no timing in the app's), react-native pokedex run 1 (no timing in the app's)",
        )

    def kept(self):
        """The work folder the check said it kept, removed after the test."""
        said = [line for line in self.printed if line.startswith("the check stopped partway")]
        self.assertEqual(len(said), 1, self.printed)
        work = said[0].rsplit("kept at ", 1)[1]
        self.addCleanup(ios_session.shutil.rmtree, work, True)
        return work

    def test_a_finished_check_removes_its_work_folder(self):
        made = []
        mkdtemp = tempfile.mkdtemp
        with mock.patch.object(ios_session.tempfile, "mkdtemp", side_effect=lambda **k: made.append(mkdtemp(**k)) or made[-1]):
            self.cross_check(self.phone(), FakePhone("runner"))
        work = [path for path in made if os.path.basename(path).startswith("ios-cross-check-")]
        self.assertEqual(len(work), 1, made)
        self.assertFalse(os.path.exists(work[0]))
        self.assertFalse(any(line.startswith("the check stopped partway") for line in self.printed))

    def test_a_failed_export_keeps_its_trace(self):
        # The check stops, but keeps the recording it couldn't export, to
        # look into or export again.
        error = subprocess.CalledProcessError(1, ["xcrun", "xctrace", "export"])
        with self.assertRaises(SystemExit) as raised:
            self.cross_check(self.phone(), FakePhone("runner"), export_error=error)
        message = str(raised.exception)
        self.assertTrue(message.startswith("exporting angular-lynx's trace failed ("), message)
        trace = message.rsplit("it's kept at ", 1)[1]
        self.assertEqual(trace, os.path.join(self.kept(), "angular-lynx.trace"))
        self.assertTrue(os.path.isdir(trace))

    def test_a_failed_app_launch_export_keeps_its_trace(self):
        # With --app-launch, each launch has a recording of its own, which
        # ios_launch.measure exports.
        def record(udid, bundle_id, trace, seconds, instruments, env=None):
            os.makedirs(trace)

        error = subprocess.CalledProcessError(1, ["xcrun", "xctrace", "export"])
        with (
            mock.patch.object(ios_session.ios_launch, "record", side_effect=record),
            mock.patch.object(ios_session.ios_launch, "measure", side_effect=error),
            self.assertRaises(subprocess.CalledProcessError),
        ):
            self.cross_check(self.phone(), FakePhone("runner"), app_launch=True)
        self.assertTrue(os.path.isdir(os.path.join(self.kept(), "angular-lynx-pokedex-1.trace")))

    def test_a_recording_is_saved_and_kept_when_a_launch_fails(self):
        log = []
        phone = self.phone(launched=[RuntimeError("devicectl failed")])
        with self.assertRaises(RuntimeError):
            self.cross_check(phone, FakePhone("runner"), log=log)
        self.assertEqual(log[-1], ("stop", "angular-lynx.trace"))
        self.assertTrue(os.path.isdir(os.path.join(self.kept(), "angular-lynx.trace")))


class NotComparedTest(unittest.TestCase):
    # What the app's report has of a launch: fully drawn, and a mount.
    OWN = {"fully_drawn_ms": "210.0", "mount_ms": "130.0", "first_frame_ms": "160.0"}

    def test_counts_each_app_and_screen(self):
        launches = [
            ("flutter", "pokedex", 1, 7, self.OWN, {"fully_drawn_ms": "200.0"}),
            ("flutter", "pokedex", 2, 8, self.OWN, {}),
            ("flutter", "view-5000", 1, 9, self.OWN, None),
            ("flutter", "view-5000", 2, 11, self.OWN, {"fully_drawn_ms": "300.0", "mount_ms": "120.0"}),
        ]
        missing, made = ios_session.not_compared(launches)
        self.assertEqual(missing, [("flutter", "pokedex", 2, "the trace's"), ("flutter", "view-5000", 1, "the trace's")])
        self.assertEqual(made, {("flutter", "pokedex"): (1, 2), ("flutter", "view-5000"): (1, 2)})

    def test_a_launch_the_trace_has_without_its_timing_is_not_covered(self):
        # Its dyld launch but no FullyDrawn mark (traced_launch() gives
        # empty values), or a mount screen's launch with no mount: it's in
        # no median, so the check mustn't count it.
        launches = [
            ("react-native", "pokedex", 1, 10, self.OWN, {"fully_drawn_ms": "", "mount_ms": ""}),
            ("react-native", "view-5000", 1, 12, self.OWN, {"fully_drawn_ms": "300.0", "mount_ms": ""}),
        ]
        missing, made = ios_session.not_compared(launches)
        self.assertEqual(missing, [("react-native", "pokedex", 1, "the trace's"), ("react-native", "view-5000", 1, "the trace's")])
        self.assertEqual(made, {("react-native", "pokedex"): (0, 1), ("react-native", "view-5000"): (0, 1)})

    def test_a_launch_whose_report_never_came_is_not_covered(self):
        # await_report() timed out ({}), or the report had no mount: the
        # trace's timing alone pairs with nothing.
        traced = {"fully_drawn_ms": "300.0", "mount_ms": "120.0"}
        launches = [
            ("flutter", "pokedex", 1, 7, {}, traced),
            ("flutter", "view-5000", 1, 9, {"fully_drawn_ms": "310.0", "mount_ms": ""}, traced),
            ("flutter", "view-5000", 2, 11, {}, None),
        ]
        missing, made = ios_session.not_compared(launches)
        self.assertEqual(
            missing,
            [
                ("flutter", "pokedex", 1, "the app's"),
                ("flutter", "view-5000", 1, "the app's"),
                ("flutter", "view-5000", 2, "the app's and the trace's"),
            ],
        )
        self.assertEqual(made, {("flutter", "pokedex"): (0, 1), ("flutter", "view-5000"): (0, 2)})

    def test_an_app_launch_check_needs_the_first_frame(self):
        launches = [
            ("flutter", "pokedex", 1, "", self.OWN, {"fully_drawn_ms": "200.0", "first_frame_ms": "150.0"}),
            ("flutter", "pokedex", 2, "", self.OWN, {"fully_drawn_ms": "200.0", "first_frame_ms": ""}),
            ("flutter", "pokedex", 3, "", {"fully_drawn_ms": "210.0"}, {"fully_drawn_ms": "200.0", "first_frame_ms": "150.0"}),
        ]
        missing, _ = ios_session.not_compared(launches, app_launch=True)
        self.assertEqual(missing, [("flutter", "pokedex", 2, "the trace's"), ("flutter", "pokedex", 3, "the app's")])


class ToolErrorTest(unittest.TestCase):
    def test_a_failed_install_says_why(self):
        phone = ios_session.Phone("UDID", "TEAM")
        self.addCleanup(ios_session.shutil.rmtree, phone.work, True)
        fake = FakePhone("runner", "console", "other")
        with mock.patch.object(subprocess, "run", side_effect=fake.run):
            with self.assertRaises(subprocess.CalledProcessError) as raised:
                phone.install("/b/flutter/pokedex.app")
        self.assertIn("returned non-zero exit status 1", str(raised.exception))
        self.assertIn("maximum number of apps", str(raised.exception))

    def test_no_stderr_leaves_the_message_as_it_was(self):
        error = ios_session.ToolError(1, ["xcrun"], "", "")
        self.assertEqual(str(error), str(subprocess.CalledProcessError(1, ["xcrun"])))


class PositiveTest(unittest.TestCase):
    def test_a_turn_of_no_runs_is_refused(self):
        self.assertEqual(ios_session.positive("5"), 5)
        for text in ("0", "-1"):
            with self.assertRaises(ios_session.argparse.ArgumentTypeError):
                ios_session.positive(text)


class ReadReportTest(unittest.TestCase):
    def test_a_copy_past_its_time_is_no_report_yet(self):
        with tempfile.TemporaryDirectory() as work:
            phone = ios_session.Phone.__new__(ios_session.Phone)
            phone.work, phone.udid = work, "UDID"
            with mock.patch.object(subprocess, "run", side_effect=subprocess.TimeoutExpired("devicectl", 3)) as run:
                self.assertIsNone(phone.read_report("com.angularlynx.bench.rival", 3))
            self.assertEqual(run.call_args.kwargs["timeout"], 3)

    def test_each_read_gets_whats_left_of_the_timeout(self):
        timeouts = []

        class Device:
            def read_report(self, bundle_id, timeout):
                timeouts.append(timeout)
                return None

        with mock.patch.object(ios_session.time, "sleep"):
            self.assertIsNone(ios_session.await_report(Device(), "id", "token", False, 0, 0))
        self.assertEqual(timeouts, [1.0])


def write_rows(path, fields, *rows):
    """A session's CSV, with the columns fields and the rows' cells."""
    with open(path, "w", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)


class ResumeHeaderTest(unittest.TestCase):
    """resume() on a scroll.csv from before the UI test swiped the screen
    (#1644), which has no `swiped` column."""

    OLD = [field for field in ios_scroll.FIELDS if field != "swiped"]

    def resume(self, folder, fields, runs):
        write_rows(
            os.path.join(folder, "scroll.csv"),
            fields,
            *(
                {"app": "flutter", "device": "iPhone15,4", "os_build": "27.2", "run": run, "swipe": 1, "cpu_ms": "400.0"}
                for run in range(1, runs + 1)
            ),
        )
        session = ios_session.Session.__new__(ios_session.Session)
        session.folder, session.machine, session.os_build = folder, "iPhone15,4", "27.2"
        session.device = mock.Mock(udid="00008120-000A")
        session.args = mock.Mock(tolerance=0.02)
        measure = ios_session.Measure("flutter", "scroll", "pokedex", 4, 10, 2)
        session.resume({"flutter": [measure]})
        return measure

    def test_an_old_csv_with_runs_still_to_make_is_refused_before_any(self):
        # Found only at the first write, it would cost the run just made.
        with tempfile.TemporaryDirectory() as folder:
            with self.assertRaisesRegex(SystemExit, "other columns"):
                self.resume(folder, self.OLD, 2)
            # Nor does the refused session claim the folder for its phone.
            self.assertFalse(os.path.exists(os.path.join(folder, ios_session.DEVICE)))

    def test_an_old_csv_with_every_run_there_can_be_exported_again(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertTrue(self.resume(folder, self.OLD, 10).done)

    def test_a_csv_with_this_sessions_columns_carries_on(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(self.resume(folder, ios_scroll.FIELDS + [ios_session.INSTALL_RUN], 2).runs, 2)


class ResumeDeviceTest(unittest.TestCase):
    LAUNCH = {"app": "flutter", "device": "iPhone15,4", "os_build": "26.2 (23C55)", "run": 1, "fully_drawn_ms": "200"}

    def test_another_phones_runs_are_not_carried_on(self):
        with tempfile.TemporaryDirectory() as folder:
            write_rows(os.path.join(folder, "launch.csv"), ios_launch.FIELDS, self.LAUNCH)
            session = ios_session.Session.__new__(ios_session.Session)
            session.folder, session.machine, session.os_build = folder, "iPhone17,1", "26.2 (23C55)"
            session.device = mock.Mock(udid="00008120-000A")
            session.args = mock.Mock(tolerance=0.02)
            measure = ios_session.Measure("flutter", "launch", "pokedex", 10, 20, 5)
            with self.assertRaisesRegex(SystemExit, "another --date"):
                session.resume({"flutter": [measure]})
            # The refused phone didn't claim the session: the one that wrote
            # the runs still carries it on.
            session.machine, session.device = "iPhone15,4", mock.Mock(udid="00008120-000B")
            session.resume({"flutter": [ios_session.Measure("flutter", "launch", "pokedex", 10, 20, 5)]})

    def test_another_phone_of_the_same_model_is_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            write_rows(os.path.join(folder, "launch.csv"), ios_launch.FIELDS, self.LAUNCH)
            session = ios_session.Session.__new__(ios_session.Session)
            session.folder, session.machine, session.os_build = folder, "iPhone15,4", "26.2 (23C55)"
            session.device = mock.Mock(udid="00008120-000A")
            session.args = mock.Mock(tolerance=0.02)
            # The phone that started it records itself, and carries on.
            session.resume({"flutter": [ios_session.Measure("flutter", "launch", "pokedex", 10, 20, 5)]})
            session.device = mock.Mock(udid="00008120-000B")
            with self.assertRaisesRegex(SystemExit, "a session on 00008120-000A, not 00008120-000B"):
                session.resume({"flutter": [ios_session.Measure("flutter", "launch", "pokedex", 10, 20, 5)]})


class CheckBuildsTest(unittest.TestCase):
    def folder(self, root, platform):
        path = os.path.join(root, "flutter", "pokedex.app")
        os.makedirs(path)
        with open(os.path.join(path, "Info.plist"), "wb") as file:
            plistlib.dump({"CFBundleIdentifier": ios_session.bundle_id_for("flutter"), "CFBundleSupportedPlatforms": [platform]}, file)
        return ios_session.find_builds(root, ["flutter"])

    def test_a_build_for_the_platform_passes(self):
        with tempfile.TemporaryDirectory() as root:
            ios_session.check_builds(self.folder(root, "iPhoneSimulator"), ["flutter"], ["pokedex"], True)

    def test_an_app_without_a_rows_screen_needs_no_rows_build(self):
        with tempfile.TemporaryDirectory() as root:
            ios_session.check_builds(self.folder(root, "iPhoneSimulator"), ["flutter"], ["pokedex", "rows"], True)

    def test_a_phone_build_on_the_simulator_stops_the_session(self):
        with tempfile.TemporaryDirectory() as root:
            with self.assertRaisesRegex(SystemExit, "built for iPhoneOS, not iPhoneSimulator"):
                ios_session.check_builds(self.folder(root, "iPhoneOS"), ["flutter"], ["pokedex"], True)


class SplitTest(unittest.TestCase):
    def test_one_csv_per_rival_with_the_angular_lynx_rows_in_each(self):
        with tempfile.TemporaryDirectory() as folder:
            session = os.path.join(folder, "session-2026-12-17")
            os.makedirs(session)
            fields = ["app", "run", "fully_drawn_ms"]
            rows = [
                {"app": "angular-lynx", "run": "1", "fully_drawn_ms": "190"},
                {"app": "react-native", "run": "1", "fully_drawn_ms": "205"},
                {"app": "flutter", "run": "1", "fully_drawn_ms": "230"},
            ]
            for name in ("launch", "mount-view-1500"):
                with open(os.path.join(session, f"{name}.csv"), "w", newline="") as file:
                    writer = csv.DictWriter(file, fieldnames=fields)
                    writer.writeheader()
                    writer.writerows(rows)
            # Twice, as a session that stopped and was run again does: the
            # per-rival CSVs are written whole from the session's.
            for _ in range(2):
                ios_session.split_for_website(session, folder, "2026-12-17")
            with open(os.path.join(folder, "launch-2026-12-17-react-native.csv"), newline="") as file:
                self.assertEqual([row["app"] for row in csv.DictReader(file)], ["angular-lynx", "react-native"])
            with open(os.path.join(folder, "mount-2026-12-17-view-1500-flutter.csv"), newline="") as file:
                self.assertEqual([row["app"] for row in csv.DictReader(file)], ["angular-lynx", "flutter"])
            self.assertFalse(os.path.exists(os.path.join(folder, "launch-2026-12-17-angular-lynx.csv")))

    def test_another_sessions_file_under_the_same_name_is_left_alone(self):
        with tempfile.TemporaryDirectory() as folder:
            session = os.path.join(folder, "session-2026-12-17")
            os.makedirs(session)
            with open(os.path.join(session, "launch.csv"), "w", newline="") as file:
                writer = csv.DictWriter(file, fieldnames=["app", "run"])
                writer.writeheader()
                writer.writerows([{"app": "angular-lynx", "run": "1"}, {"app": "flutter", "run": "1"}])
            # What ios_launch.py wrote that morning.
            earlier = os.path.join(folder, "launch-2026-12-17-flutter.csv")
            with open(earlier, "w") as file:
                file.write("app,run\nflutter,1\nflutter,2\n")
            ios_session.split_for_website(session, folder, "2026-12-17")
            with open(earlier) as file:
                self.assertEqual(file.read(), "app,run\nflutter,1\nflutter,2\n")

    def test_a_session_moved_under_another_folder_owns_nothing_there(self):
        with tempfile.TemporaryDirectory() as root:
            first, second = os.path.join(root, "a"), os.path.join(root, "b")
            session = os.path.join(first, "session-2026-12-17")
            os.makedirs(session)
            os.makedirs(second)
            with open(os.path.join(session, "launch.csv"), "w", newline="") as file:
                file.write("app,run\nangular-lynx,1\nflutter,1\n")
            ios_session.split_for_website(session, first, "2026-12-17")
            # The folder moves under b, where another session's export has
            # the name this one wrote under a.
            moved = os.path.join(second, "session-2026-12-17")
            os.rename(session, moved)
            other = os.path.join(second, "launch-2026-12-17-flutter.csv")
            with open(other, "w") as file:
                file.write("app,run\nflutter,7\n")
            ios_session.split_for_website(moved, second, "2026-12-17")
            with open(other) as file:
                self.assertEqual(file.read(), "app,run\nflutter,7\n")


class TurnTest(unittest.TestCase):
    """An app's turn on a fake device, which records what the harness asks
    of it."""

    def session(self):
        device = mock.Mock(simulator=True)
        device.conditions.return_value = {}
        launches = []

        def launch(bundle_id, env):
            launches.append(env.get("BENCH_SCREEN", ""))
            return 7

        device.launch.side_effect = launch
        session = ios_session.Session.__new__(ios_session.Session)
        session.args = mock.Mock(memory_at=7, rows_wait=5, report_timeout=20, rest=0, tolerance=0.02)
        session.device = device
        session.builds = {"flutter": {"pokedex": "/b/flutter/pokedex.app", "rows": "/b/flutter/rows.app"}}
        session.installed = None
        session.scrolls = 0
        session.previous = ""
        session.failures = 0
        session.machine, session.os_build = "iPhone", "26.2"
        session.folder = "/session"
        session.write = mock.Mock()
        return session, device, launches

    def test_one_install_for_the_pokedex_and_every_mount_screen(self):
        measures = [
            ios_session.Measure("flutter", "launch", "pokedex", 1, 1, 1),
            ios_session.Measure("flutter", "mount", "mount-view-1500", 1, 1, 1),
            ios_session.Measure("flutter", "mount", "mount-image-5000", 1, 1, 1),
        ]
        session, device, launches = self.session()
        values = {"fully_drawn_ms": "500", "first_frame_ms": "300", "mount_ms": "", "memory_mb": "", "thermal_state": "Nominal"}
        with mock.patch.object(ios_session, "await_report", return_value=values):
            session.turn("flutter", measures)
        device.install.assert_called_once_with("/b/flutter/pokedex.app")
        device.warm_up.assert_called_once_with(ios_session.bundle_id_for("flutter"), "pokedex")
        # Each mount screen's measured launch follows an unmeasured one on
        # the same screen.
        self.assertEqual(
            launches,
            ["", "mount?kind=view&count=1500", "mount?kind=view&count=1500", "mount?kind=image&count=5000", "mount?kind=image&count=5000"],
        )
        rows = [call.args[2][0] for call in session.write.call_args_list]
        self.assertEqual([row["previous_app"] for row in rows], ["flutter", "flutter", "flutter"])

    def test_the_rows_screen_installs_its_own_build(self):
        measures = [
            ios_session.Measure("flutter", "launch", "pokedex", 1, 1, 1),
            ios_session.Measure("flutter", "rows", "rows", 1, 1, 1),
        ]
        session, device, _ = self.session()
        session.run_launches = mock.Mock()
        session.run_rows = mock.Mock()
        session.turn("flutter", measures)
        self.assertEqual([call.args[0] for call in device.install.call_args_list], ["/b/flutter/pokedex.app", "/b/flutter/rows.app"])
        self.assertEqual([call.args[1] for call in device.warm_up.call_args_list], ["pokedex", "rows"])

    def test_each_scroll_run_says_where_it_comes_after_its_install(self):
        # Its number doesn't: the second turn keeps the first one's install,
        # and a new session, or another app's turn between, installs again.
        session, device, _ = self.session()
        session.args.swipes = 1
        # A UI test that never started didn't open the app, so its retry is
        # still the first run. One that failed later may have.
        never, later = ios_scroll.NotStarted("the UI test failed"), RuntimeError("the UI test failed")
        # Never steady, so the stop rule asks for every turn.
        swipes = [([{"fps": "60", "cpu_ms": str(400 * run)}], "Nominal") for run in range(1, 7)]
        device.scroll.side_effect = [never, *swipes[:2], later, *swipes[2:4]]
        measure = ios_session.Measure("flutter", "scroll", "pokedex", 3, 10, 2)
        session.turn("flutter", [measure])
        session.turn("flutter", [measure])
        session.installed = None
        device.scroll.side_effect = swipes[4:]
        session.turn("flutter", [measure])
        written = [call.args[2][0] for call in session.write.call_args_list]
        self.assertEqual([(row["run"], row["install_run"]) for row in written], [(1, 1), (2, 2), (3, 4), (4, 5), (5, 1), (6, 2)])
        self.assertIn("install_run", measure.fields)

    def test_a_build_that_measures_no_scroll_loses_only_its_scrolling(self):
        # A Flutter build from before it signposted its scrolling measures
        # no swipe however often it runs: three in a row end its scrolling,
        # not the session.
        measure = ios_session.Measure("flutter", "scroll", "pokedex", 3, 10, 5)
        session, device, _ = self.session()
        session.args.swipes = 3
        device.scroll.side_effect = ios_scroll.NoScroll("no scroll measured")
        session.run_scrolls(measure)
        self.assertEqual(device.scroll.call_count, ios_scroll.TRIES)
        self.assertTrue(measure.done)
        # So main() can say that the session lacks it.
        self.assertTrue(measure.given_up)
        self.assertEqual((measure.runs, session.failures), (0, 0))
        session.write.assert_not_called()

    def test_a_run_whose_list_ended_is_made_again(self):
        # Not written, and its number goes to the run that replaces it (#1673).
        measure = ios_session.Measure("flutter", "scroll", "pokedex", 2, 2, 2)
        session, device, _ = self.session()
        good = ([{"scroll_ms": "2500.0", "cpu_ms": "400.0"}], "Nominal")
        device.scroll.side_effect = [good, ios_scroll.ListEnded("the list stopped at its end"), good]
        session.run_scrolls(measure)
        written = [call.args[2][0] for call in session.write.call_args_list]
        # The refused run opened the app, so it counts after the install.
        self.assertEqual([(row["run"], row["install_run"]) for row in written], [(1, 1), (2, 3)])
        self.assertFalse(measure.given_up)

    def test_flutters_turn_scrolls_first(self):
        # As every app's turn does: the first scroll run is the install's
        # first launch, so the runner's warm-up isn't needed.
        plans = ios_session.plan(
            ["flutter"],
            [],
            ("launch", "scroll"),
            {"launch": (1, 1), "scroll": (1, 1)},
            {"launch": 1, "scroll": 1},
        )
        session, device, _ = self.session()
        session.run_launches = mock.Mock()
        session.args = mock.Mock(swipes=10, rest=0, tolerance=2)
        device.scroll.return_value = ([{"scroll_ms": "2500.0", "cpu_ms": "900.0"}], "Nominal")
        with mock.patch.object(ios_session.time, "sleep"):
            session.turn("flutter", plans["flutter"])
        device.scroll.assert_called_once_with(ios_session.bundle_id_for("flutter"), 10, "flutter", {}, keep="/session")
        device.warm_up.assert_not_called()
        session.run_launches.assert_called_once()


class BlankTest(unittest.TestCase):
    """The busy Pokédex's scroll runs (#1633)."""

    def measure(self, variant, app="react-lynx", runs=(1, 1, 1)):
        return ios_session.Measure(app, "blank", ios_session.BLANK_SCREENS[variant], *runs, variant)

    def session(self, device):
        session = ios_session.Session.__new__(ios_session.Session)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        session.folder = folder.name
        session.device = device
        session.args = mock.Mock(swipes=2, rest=0, tolerance=0.02)
        session.failures = 0
        session.scrolls = 0
        session.previous = ""
        session.base_row = lambda app, run: {"app": app, "run": run}
        session.write = mock.Mock()
        return session

    def report(self, token, swipes):
        swipe = {"duration_ms": 2500, "blank_ms": 40, "blank_max_pct": 12, "blank_mean_pct": 1}
        return {"token": token, "start_ns": 1, "first_row_ns": 300_000_001, "swipes": [swipe] * swipes}

    def test_a_session_exports_for_the_page_unless_told_not_to(self):
        for no_export, calls in ((False, 1), (True, 0)):
            session = self.session(mock.Mock())
            session.installed = None
            session.date = "2026-12-23"
            session.args.no_export = no_export
            with mock.patch.object(ios_session, "split_for_website") as export, mock.patch.object(session, "close"):
                session.finish()
            self.assertEqual(export.call_count, calls)

    def test_busy_runs_need_a_session_of_their_own(self):
        self.assertIsNone(ios_session.measures_problem(["blank"]))
        self.assertIsNone(ios_session.measures_problem(["launch", "mount", "rows", "scroll"]))
        self.assertIn("by itself", ios_session.measures_problem(["blank", "mount"]))
        self.assertIn("unknown measures: tap", ios_session.measures_problem(["tap"]))

    def test_every_app_makes_the_three_but_flutter_whose_first_row_cant_be_seen(self):
        plans = ios_session.plan(["react-lynx", "flutter"], [], ("blank",), {"blank": (4, 6)}, {"blank": 2})
        self.assertEqual([m.csv_name for m in plans["flutter"]], ["blank-idle", "blank-busy"])
        self.assertEqual(
            [(m.csv_name, m.screen) for m in plans["react-lynx"]],
            [
                ("blank-idle", "pokedex"),
                ("blank-busy", "pokedex?busy=100"),
                ("blank-busy-launch", "pokedex?busy=100&from=launch"),
            ],
        )

    def test_a_run_names_its_screen_and_keeps_what_the_probe_saw(self):
        device = mock.Mock()
        device.scroll.return_value = ([{"scroll_ms": "2500.0", "cpu_ms": "9.0"}], "Nominal")
        device.blank_report.side_effect = lambda _: self.report(device.scroll.call_args.args[3]["BENCH_BLANK"], 2)
        session = self.session(device)
        measure = self.measure("busy-launch")
        session.run_scrolls(measure)
        _, swipes, _, env = device.scroll.call_args.args
        self.assertEqual((swipes, env["BENCH_SCREEN"], env["BENCH_SETTLE"]), (1, "pokedex?busy=100&from=launch", "6"))
        name, fields, rows = session.write.call_args.args
        self.assertEqual((name, len(rows)), ("blank-busy-launch", 1))
        self.assertEqual((rows[0]["first_row_ms"], rows[0]["blank_ms"], rows[0]["screen"]), ("300.0", "40.0", measure.screen))
        self.assertLessEqual(set(rows[0]), set(fields))
        self.assertEqual((measure.samples, measure.done), ([300.0], True))

    def test_a_run_without_its_blank_report_is_made_again(self):
        device = mock.Mock()
        device.scroll.return_value = ([{"scroll_ms": "2500.0", "cpu_ms": "9.0"}], "Nominal")
        device.blank_report.return_value = None
        session = self.session(device)
        with self.assertRaises(SystemExit):
            session.run_scrolls(self.measure("busy"))
        self.assertEqual(device.scroll.call_count, ios_session.FAILURES_IN_A_ROW)
        session.write.assert_not_called()

    def test_a_run_waits_for_a_cool_phone_and_closes_its_app(self):
        device = mock.Mock()
        device.scroll.return_value = ([{"scroll_ms": "2500.0", "cpu_ms": "9.0"}], "Nominal")
        device.blank_report.side_effect = lambda _: self.report(device.scroll.call_args.args[3]["BENCH_BLANK"], 2)
        self.session(device).run_scrolls(self.measure("busy"))
        self.assertEqual(device.scroll.call_args.args[3]["BENCH_COOL"], str(ios_session.BLANK_COOL))
        device.close_benchmark.assert_called_once_with()

    def test_the_phone_rests_after_a_busy_run_but_not_an_idle_one(self):
        device = mock.Mock()
        device.scroll.return_value = ([{"scroll_ms": "2500.0", "cpu_ms": "9.0"}], "Nominal")
        device.blank_report.side_effect = lambda _: self.report(device.scroll.call_args.args[3]["BENCH_BLANK"], 2)
        session = self.session(device)
        with mock.patch.object(ios_session.time, "time", side_effect=[1000, 1060]):
            for variant in ("idle", "busy", "idle"):
                session.run_scrolls(self.measure(variant))
        rests = [call.args[3]["BENCH_REST"] for call in device.scroll.call_args_list]
        self.assertEqual(rests, ["0", "0", str(ios_session.BLANK_REST - 60)])

    def stopped_session(self, device):
        """A session stopped by hand in a busy run, finished as main() does."""
        session = self.session(device)
        session.installed = ("react-lynx", "pokedex")
        session.close = mock.Mock()
        session.date = "2026-12-23"
        with self.assertRaises(KeyboardInterrupt):
            session.run_scrolls(self.measure("busy"))
        with mock.patch.object(ios_session, "split_for_website"):
            with mock.patch.object(ios_session.time, "time", return_value=1000):
                session.finish()
        return session

    def test_a_session_stopped_at_any_point_of_a_busy_run_still_rests_the_phone(self):
        for step in ("scroll", "blank_report", "close_benchmark"):
            with self.subTest(step):
                device = mock.Mock()
                device.scroll.return_value = ([{"scroll_ms": "2500.0", "cpu_ms": "9.0"}], "Nominal")
                getattr(device, step).side_effect = KeyboardInterrupt
                again = self.session(device)
                again.folder = self.stopped_session(device).folder
                with mock.patch.object(ios_session.time, "time", return_value=1100):
                    self.assertEqual(again.rest_left(), ios_session.BLANK_REST - 100)
                with mock.patch.object(ios_session.time, "time", return_value=5000):
                    self.assertEqual(again.rest_left(), 0)

    def test_the_rest_starts_only_once_the_busy_app_is_known_to_be_closed(self):
        device = mock.Mock()
        device.scroll.side_effect = KeyboardInterrupt
        device.uninstall.side_effect = subprocess.CalledProcessError(1, "devicectl", stderr="no phone")
        session = self.stopped_session(device)
        with mock.patch.object(ios_session.time, "time", return_value=9000):
            self.assertEqual(session.rest_left(), ios_session.BLANK_REST)
            device.close_benchmark.side_effect = RuntimeError("it's still running")
            with self.assertRaisesRegex(SystemExit, "couldn't close"):
                session.settle_busy()
            self.assertEqual(session.busy_ended(), ios_session.BUSY)
            device.close_benchmark.side_effect = None
            session.settle_busy()
        with mock.patch.object(ios_session.time, "time", return_value=9100):
            self.assertEqual(session.rest_left(), ios_session.BLANK_REST - 100)
            # Nothing to close or start over once the rest is counting.
            device.close_benchmark.reset_mock()
            session.settle_busy()
            device.close_benchmark.assert_not_called()

    def test_a_failed_busy_run_closes_its_app_and_rests_the_phone_too(self):
        device = mock.Mock()
        device.scroll.side_effect = RuntimeError("the UI test failed")
        session = self.session(device)
        with self.assertRaises(SystemExit):
            session.run_scrolls(self.measure("busy"))
        self.assertEqual(device.close_benchmark.call_count, ios_session.FAILURES_IN_A_ROW)
        self.assertGreater(int(device.scroll.call_args.args[3]["BENCH_REST"]), 0)

    def test_a_hot_phone_ends_the_session_at_once(self):
        device = mock.Mock()
        device.scroll.side_effect = ios_session.ios_scroll.TooHot("the phone was Serious during the run")
        session = self.session(device)
        with self.assertRaisesRegex(SystemExit, "Serious during the run"):
            session.run_scrolls(self.measure("busy"))
        self.assertEqual(device.scroll.call_count, 1)
        session.write.assert_not_called()

    def phone(self, *listings):
        """A phone whose process lists are these, one a look."""
        phone = ios_session.Phone.__new__(ios_session.Phone)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        phone.work = folder.name
        looks = iter(listings)

        def devicectl(noun, verb, *args, timeout=120):
            if verb != "processes":
                return
            processes = [{"executable": "/A/pokedex.app/Runner", "processIdentifier": pid} for pid in next(looks)]
            with open(args[-1], "w") as file:
                json.dump({"result": {"runningProcesses": processes}}, file)

        phone.devicectl = mock.Mock(side_effect=devicectl)
        return phone

    def test_the_app_is_closed_once_the_phone_no_longer_lists_it(self):
        phone = self.phone([7], [7], [])
        with mock.patch.object(ios_session.time, "sleep"):
            phone.close_benchmark()
        kills = [call.args for call in phone.devicectl.call_args_list if call.args[1] == "terminate"]
        self.assertEqual(kills, [("process", "terminate", "--pid", "7", "--kill")] * 2)

    def test_an_app_that_wont_close_is_said_so(self):
        phone = self.phone(*[[7]] * ios_session.CLOSE_TRIES)
        with mock.patch.object(ios_session.time, "sleep"), self.assertRaisesRegex(RuntimeError, "still running"):
            phone.close_benchmark()

    def test_a_busy_app_that_wont_close_ends_the_session(self):
        device = mock.Mock()
        device.scroll.return_value = ([{"scroll_ms": "2500.0", "cpu_ms": "9.0"}], "Nominal")
        device.blank_report.side_effect = lambda _: self.report(device.scroll.call_args.args[3]["BENCH_BLANK"], 2)
        device.close_benchmark.side_effect = RuntimeError("it's still running")
        self.session(device).run_scrolls(self.measure("idle"))
        with self.assertRaisesRegex(SystemExit, "couldn't close the app"):
            self.session(device).run_scrolls(self.measure("busy"))

    def test_only_the_benchmark_app_is_closed(self):
        processes = [
            {"executable": "/private/var/containers/Bundle/Application/A/pokedex.app/Runner", "processIdentifier": 7},
            {"executable": "/Applications/Camera.app/Camera", "processIdentifier": 8},
            {"processIdentifier": 9},
        ]
        self.assertEqual(ios_session.benchmark_processes({"result": {"runningProcesses": processes}}), [7])

    def test_flutters_run_counts_without_a_blank_report(self):
        device = mock.Mock()
        device.scroll.return_value = ([{"scroll_ms": "2500.0", "cpu_ms": "9.0"}], "Nominal")
        session = self.session(device)
        measure = self.measure("busy", "flutter")
        session.run_scrolls(measure)
        device.blank_report.assert_not_called()
        self.assertEqual(measure.samples, [9.0])

    def test_a_list_that_is_never_blank_is_steady(self):
        rows = [{"run": run, "swipe": "1", "cpu_ms": "9", "blank_ms": "0.0"} for run in ("1", "2", "3", "4")]
        measure = self.measure("busy", runs=(4, 6, 2))
        ios_session.resume_measure(measure, rows, 0.02)
        self.assertEqual((measure.runs, measure.samples, measure.done), (4, [0.0] * 4, True))

    def test_each_variant_is_exported_under_its_own_name(self):
        with tempfile.TemporaryDirectory() as out:
            folder = os.path.join(out, "session-2026-12-23")
            os.makedirs(folder)
            fields = self.measure("busy").fields
            rows = [{"app": app, "run": 1, "swipe": 1} for app in ("angular-lynx", "react-lynx")]
            with open(os.path.join(folder, "blank-busy.csv"), "w", newline="") as file:
                writer = csv.DictWriter(file, fieldnames=fields)
                writer.writeheader()
                writer.writerows(rows)
            ios_session.split_for_website(folder, out, "2026-12-23")
            self.assertTrue(os.path.exists(os.path.join(out, "blank-busy-2026-12-23-react-lynx.csv")))


class PreviousAppTest(unittest.TestCase):
    def session(self):
        session = ios_session.Session.__new__(ios_session.Session)
        session.previous = ""
        return session

    def test_the_same_build_is_the_apps_name(self):
        session = self.session()
        self.assertEqual(session.previous_app("flutter", "pokedex"), "")
        session.previous = ("flutter", "pokedex")
        self.assertEqual(session.previous_app("flutter", "pokedex"), "flutter")

    def test_another_screen_of_the_same_app_is_another_process(self):
        session = self.session()
        session.previous = ("flutter", "mount-view-1500")
        self.assertEqual(session.previous_app("flutter", "pokedex"), "flutter:mount-view-1500")
        session.previous = ("angular-lynx", "pokedex")
        self.assertEqual(session.previous_app("flutter", "pokedex"), "angular-lynx")


if __name__ == "__main__":
    unittest.main()
