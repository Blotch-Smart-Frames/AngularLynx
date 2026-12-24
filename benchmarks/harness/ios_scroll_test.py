#!/usr/bin/env python3
"""Tests for ios_scroll.py: its reading of the scroll test's metrics and of
the probe's blank report into each swipe's columns, the screens its runs
name, the runs it refuses and makes again, and the CSVs it appends to.

    python3 -m unittest discover -s benchmarks/harness -p '*_test.py'
"""

import csv
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ios_scroll  # noqa: E402

UIKIT = "com.apple.dt.XCTMetric_OSSignpost-Scroll_DraggingAndDeceleration"
# XCTest names a custom signpost metric for the signpost's name alone, as the
# Flutter app's run on the Simulator showed: XCTMetric_OSSignpost-Scroll.
APP = "com.apple.dt.XCTMetric_OSSignpost-Scroll"
CPU = "com.apple.dt.XCTMetric_CPU-com.angularlynx.bench.flutter"


def results(*metrics):
    """xcresulttool's metrics for one test run, from (identifier, values)."""
    return [{"testRuns": [{"metrics": [{"identifier": i, "measurements": v} for i, v in metrics]}]}]


class SwipeMetricsTest(unittest.TestCase):
    def test_a_scroll_view_apps_swipes_come_from_uikit(self):
        rows = ios_scroll.swipe_metrics(
            results(
                (f"{UIKIT}.duration", [2.5, 2.4]),
                (f"{UIKIT}.animation.frame.rate", [85.0, 86.0]),
                (f"{UIKIT}.animation.hitch.time.ratio", [1.5, 0.0]),
                (f"{CPU}.time", [0.9, 0.8]),
            )
        )
        self.assertEqual(
            rows,
            [
                {"scroll_ms": "2500.0", "fps": "85.0", "hitch_ratio": "1.5", "cpu_ms": "900.0"},
                {"scroll_ms": "2400.0", "fps": "86.0", "hitch_ratio": "0.0", "cpu_ms": "800.0"},
            ],
        )

    def test_an_app_uikit_never_signposted_takes_its_own_signposts(self):
        # Flutter's: its list isn't a UIScrollView, so only its own
        # animation interval has the swipe, in the same columns.
        rows = ios_scroll.swipe_metrics(
            results(
                (f"{APP}.duration", [2.833]),
                (f"{APP}.animation.frame.rate", [80.0]),
                (f"{APP}.animation.hitch.number", [2.0]),
                (f"{APP}.animation.hitches.total.duration", [16.7]),
                (f"{APP}.animation.hitch.time.ratio", [5.9]),
                (f"{CPU}.time", [1.432]),
            )
        )
        self.assertEqual(
            rows,
            [
                {
                    "scroll_ms": "2833.0",
                    "fps": "80.0",
                    "hitches": "2.0",
                    "hitch_ms": "16.7",
                    "hitch_ratio": "5.9",
                    "cpu_ms": "1432.0",
                }
            ],
        )

    def test_uikit_wins_and_a_check_keeps_both(self):
        metrics = results(
            (f"{UIKIT}.duration", [2.5]),
            (f"{UIKIT}.animation.frame.rate", [85.0]),
            (f"{APP}.duration", [2.51]),
            (f"{APP}.animation.frame.rate", [84.0]),
        )
        self.assertEqual(ios_scroll.swipe_metrics(metrics), [{"scroll_ms": "2500.0", "fps": "85.0"}])
        self.assertEqual(
            ios_scroll.swipe_metrics(metrics, check=True),
            [{"scroll_ms": "2500.0", "fps": "85.0", "app_scroll_ms": "2510.0", "app_fps": "84.0"}],
        )

    def test_a_check_leaves_a_swipe_uikit_missed_blank(self):
        # The second swipe has only the app's interval: in a check, the
        # usual columns stay UIKit's, so it reads as missed, not as agreeing.
        metrics = results(
            (f"{UIKIT}.duration", [2.5]),
            (f"{APP}.duration", [2.51, 2.4]),
        )
        self.assertEqual(
            ios_scroll.swipe_metrics(metrics, check=True),
            [{"scroll_ms": "2500.0", "app_scroll_ms": "2510.0"}, {"app_scroll_ms": "2400.0"}],
        )

    def test_the_apps_interval_replaces_every_uikit_column_without_a_duration(self):
        metrics = results(
            (f"{UIKIT}.animation.frame.rate", [60.0]),
            (f"{UIKIT}.animation.hitch.number", [4.0]),
            (f"{APP}.duration", [2.4]),
            (f"{APP}.animation.frame.rate", [80.0]),
        )
        self.assertEqual(ios_scroll.swipe_metrics(metrics), [{"scroll_ms": "2400.0", "fps": "80.0"}])

    def test_the_check_columns_are_the_apps_scroll_columns(self):
        self.assertEqual(ios_scroll.CHECK_FIELDS, [f"app_{field}" for field in ios_scroll.SCROLL_FIELDS])
        self.assertTrue(set(ios_scroll.SCROLL_FIELDS) <= set(ios_scroll.FIELDS))




def swipe(blank_ms, duration_ms=2500.0, blank_max_pct=0.0, blank_mean_pct=0.0):
    """One swipe as the probe's report has it (BenchProbe.m, "Blank")."""
    return {
        "duration_ms": duration_ms,
        "ticks": 150,
        "blank_ticks": 0,
        "blank_ms": blank_ms,
        "blank_max_pct": blank_max_pct,
        "blank_mean_pct": blank_mean_pct,
    }


def report(swipes, token="t", first_row_ns=1_450_000_000, start_ns=1_000_000_000):
    return {"token": token, "pid": 42, "start_ns": start_ns, "first_row_ns": first_row_ns, "swipes": swipes}


class BlankValuesTest(unittest.TestCase):
    def test_the_first_swipe_is_the_warm_up(self):
        # XCTest measures every swipe but the first; the probe sees them all.
        cells, run, problem = ios_scroll.blank_values(report([swipe(999), swipe(10), swipe(20.25)]), "t", 2)
        self.assertIsNone(problem)
        self.assertEqual([cell["blank_ms"] for cell in cells], ["10.0", "20.2"])
        self.assertEqual(cells[0]["probe_scroll_ms"], "2500.0")
        self.assertEqual(run, {"first_row_ms": "450.0"})

    def test_a_report_from_an_earlier_launch_gives_nothing(self):
        cells, run, problem = ios_scroll.blank_values(report([swipe(1), swipe(2)], token="old"), "t", 1)
        self.assertEqual((cells, run), ([{}], {}))
        self.assertIn("no blank report", problem)

    def test_no_report_gives_nothing(self):
        cells, run, problem = ios_scroll.blank_values(None, "t", 2)
        self.assertEqual((cells, run), ([{}, {}], {}))
        self.assertIsNotNone(problem)

    def test_swipes_that_dont_line_up_give_empty_cells(self):
        # One swipe too many (or too few) would put each number on the wrong
        # swipe, so none is used; the first row's time still is.
        cells, run, problem = ios_scroll.blank_values(report([swipe(1), swipe(2), swipe(3)]), "t", 1)
        self.assertEqual(cells, [{}])
        self.assertEqual(run, {"first_row_ms": "450.0"})
        self.assertIn("3 swipes", problem)

    def test_an_app_without_row_markers(self):
        cells, run, problem = ios_scroll.blank_values(report([], first_row_ns=None), "t", 2)
        self.assertEqual((cells, run), ([{}, {}], {}))
        self.assertIn("pokedex screen", problem)


class ScreensTest(unittest.TestCase):
    def test_each_apps_screen_keeps_its_query(self):
        apps = [("angular-lynx", "a.b", "A.app"), ("react-lynx", "c.d", "R.app")]
        screens = ios_scroll.parse_screens(["angular-lynx=pokedex?busy=100&from=launch"], apps)
        self.assertEqual(screens, {"angular-lynx": "pokedex?busy=100&from=launch"})

    def test_an_unknown_app_is_refused(self):
        with self.assertRaises(SystemExit):
            ios_scroll.parse_screens(["flutter=pokedex?busy=100"], [("angular-lynx", "a.b")])


class RunOnceTest(unittest.TestCase):
    """run_once() on a fake xcodebuild, with the metrics it would read, and
    a busy screen, a blank token, a settle time and the scroll check left in
    the shell."""

    LEFT = {
        "TEST_RUNNER_BENCH_SCREEN": "pokedex?busy=500",
        "TEST_RUNNER_BENCH_BLANK": "old",
        "TEST_RUNNER_BENCH_SETTLE": "9",
        "TEST_RUNNER_BENCH_SCROLL_CHECK": "1",
    }

    CONDITIONS = "BENCH_CONDITIONS thermal=Nominal swiped=screen"

    def run_once(self, rows=({"scroll_ms": "2500.0"},), check=False, app_env=None):
        done = mock.Mock(returncode=0, stdout=self.CONDITIONS, stderr="")
        with (
            mock.patch.object(ios_scroll.subprocess, "run", return_value=done) as run,
            mock.patch.object(ios_scroll, "read_metrics", return_value=list(rows)),
            mock.patch.dict(os.environ, self.LEFT),
        ):
            result = ios_scroll.run_once(
                "udid", "x.xctestrun", "com.example", 3, tempfile.gettempdir(), "app", app_env, check=check
            )
        env = run.call_args.kwargs["env"]
        return result, {key: value for key, value in env.items() if key in self.LEFT}

    def test_a_run_clears_launch_settings_left_in_the_shell(self):
        # But for the settle time, which changes when the swipes start, not
        # what they measure, and ios_session.py has no other way to set.
        self.assertEqual(
            self.run_once()[1],
            {
                "TEST_RUNNER_BENCH_SCREEN": "",
                "TEST_RUNNER_BENCH_BLANK": "",
                "TEST_RUNNER_BENCH_SETTLE": "9",
                "TEST_RUNNER_BENCH_SCROLL_CHECK": "0",
            },
        )

    def test_a_run_sets_the_ones_it_names(self):
        self.assertEqual(
            self.run_once(check=True, app_env={"BENCH_SCREEN": "pokedex?busy=100", "BENCH_BLANK": "t", "BENCH_SETTLE": "5"})[1],
            {
                "TEST_RUNNER_BENCH_SCREEN": "pokedex?busy=100",
                "TEST_RUNNER_BENCH_BLANK": "t",
                "TEST_RUNNER_BENCH_SETTLE": "5",
                "TEST_RUNNER_BENCH_SCROLL_CHECK": "1",
            },
        )

    def test_a_check_keeps_a_run_only_the_app_measured(self):
        rows = [{"app_scroll_ms": "2510.0"}, {"app_scroll_ms": "2400.0"}]
        self.assertEqual(
            self.run_once(rows, check=True)[0], ([{**row, "swiped": "screen"} for row in rows], "Nominal")
        )
        with self.assertRaises(ios_scroll.NoScroll):
            self.run_once(rows, check=False)

    def test_a_run_says_what_its_runner_swiped(self):
        rows, _ = self.run_once()[0]
        self.assertEqual([row["swiped"] for row in rows], ["screen"])
        # A runner from before #1644 swiped the app and doesn't say: beside
        # the others in one CSV, its rows would pass for theirs.
        for said in ("BENCH_CONDITIONS thermal=Fair", ""):
            with mock.patch.object(self, "CONDITIONS", said), self.assertRaisesRegex(RuntimeError, "what it swiped"):
                self.run_once()

    def test_a_run_with_neither_duration_measured_nothing(self):
        with self.assertRaises(ios_scroll.NoScroll):
            self.run_once([{"cpu_ms": "900.0"}], check=True)


class ListEndedTest(unittest.TestCase):
    """A run whose list stood at its end (#1673)."""

    # The run of 23 December that was counted, and one that ran out of rows
    # after its fifth swipe, as every run of Ionic's app did that day.
    STOPPED = [807.8, 816.9, 833.0, 807.3, 833.1, 832.6, 816.1, 832.6, 833.2, 832.3]
    RAN_OUT = [2493.5, 2508.9, 2491.8, 2509.4, 2508.4, 892.7, 824.6, 809.3, 808.3, 824.7]

    def rows(self, times, column="scroll_ms"):
        return [{column: str(time)} for time in times]

    def test_a_list_that_stays_at_its_end_is_told_from_one_that_scrolls(self):
        self.assertTrue(ios_scroll.list_ended(self.rows(self.STOPPED)))
        self.assertTrue(ios_scroll.list_ended(self.rows(self.RAN_OUT)))
        self.assertTrue(ios_scroll.list_ended(self.rows(self.STOPPED, "app_scroll_ms")))
        self.assertFalse(ios_scroll.list_ended(self.rows([2500.0] * 10)))

    def test_one_short_swipe_is_the_apps_own(self):
        # The next page came late, and the next swipe went on: refusing the
        # run would hide what the app did. (Flutter's busy run had one, too.)
        self.assertFalse(ios_scroll.list_ended(self.rows([2500.0, 830.0, 2500.0, 830.0])))
        self.assertFalse(ios_scroll.list_ended(self.rows([2206.3, 102.6, 3310.2, 2317.9, 3110.2])))
        self.assertFalse(ios_scroll.list_ended(self.rows([830.0])))

    def test_a_swipe_nothing_measured_is_no_bounce(self):
        self.assertFalse(ios_scroll.list_ended([{}, {"scroll_ms": "830.0"}, {}, {"scroll_ms": "2500.0"}]))

    def run_once(self, rows, keep, export=None):
        """run_once() on a fake xcodebuild and xcresulttool: export is what
        the latter does with its command."""
        bundles = []

        def run(command, **options):
            if command[0] == "xcodebuild":
                bundles.append(command[command.index("-resultBundlePath") + 1])
                os.makedirs(bundles[0])
            else:
                # A busy app stays open until this ends.
                self.assertIn("timeout", options)
                # The bundle must still be there to read them from.
                self.assertTrue(os.path.isdir(command[command.index("--path") + 1]))
                export(command[command.index("--output-path") + 1])
            return mock.Mock(returncode=0, stdout=RunOnceTest.CONDITIONS, stderr="")

        with (
            tempfile.TemporaryDirectory() as work,
            mock.patch.object(ios_scroll.subprocess, "run", side_effect=run),
            mock.patch.object(ios_scroll, "read_metrics", return_value=rows),
        ):
            try:
                return ios_scroll.run_once("udid", "x.xctestrun", "com.example", 10, work, "app", keep=keep)
            finally:
                self.assertFalse(os.path.exists(bundles[0]))

    def export(self, folder):
        """The files and manifest xcresulttool writes for a scroll run."""
        names = ["before_0_6F2A.png", "after_0_91BC.png", "Debug description_0_77.txt"]
        for i, _ in enumerate(names):
            with open(os.path.join(folder, f"{i}.bin"), "w") as file:
                file.write(names[i])
        attachments = [{"exportedFileName": f"{i}.bin", "suggestedHumanReadableName": n} for i, n in enumerate(names)]
        with open(os.path.join(folder, "manifest.json"), "w") as file:
            json.dump([{"testIdentifier": "ScrollBench/testScroll()", "attachments": attachments}], file)

    def test_the_run_is_refused_and_its_screenshots_kept(self):
        for rows, error in ((self.rows(self.STOPPED), ios_scroll.ListEnded), ([{"cpu_ms": "9.0"}], ios_scroll.NoScroll)):
            with self.subTest(error.__name__), tempfile.TemporaryDirectory() as keep:
                with self.assertRaises(error) as refused:
                    self.run_once(rows, keep, self.export)
                kept = sorted(os.listdir(keep))
                self.assertEqual([name.rsplit("-", 1)[1] for name in kept], ["after.png", "before.png"])
                for name in kept:
                    self.assertIn(os.path.join(keep, name), str(refused.exception))
                with open(os.path.join(keep, kept[1])) as file:
                    self.assertEqual(file.read(), "before_0_6F2A.png")

    def test_a_refused_run_whose_screenshots_cant_be_read_keeps_its_bundle(self):
        def fail(_):
            raise subprocess.CalledProcessError(1, "xcresulttool")

        def hang(_):
            raise subprocess.TimeoutExpired("xcresulttool", 60)

        def renamed(folder):
            with open(os.path.join(folder, "manifest.json"), "w") as file:
                file.write("[]")

        def one(folder):
            # The second one's file is missing.
            self.export(folder)
            os.remove(os.path.join(folder, "1.bin"))

        for export in (fail, hang, renamed, one):
            with self.subTest(export.__name__), tempfile.TemporaryDirectory() as keep:
                with self.assertRaisesRegex(ios_scroll.ListEnded, "stopped at its end.*bundle is kept") as refused:
                    self.run_once(self.rows(self.STOPPED), keep, export)
                (bundle,) = [name for name in os.listdir(keep) if name.endswith(".xcresult")]
                self.assertTrue(str(refused.exception).endswith(os.path.join(keep, bundle)))

    def test_a_refused_run_nothing_can_be_kept_of_still_says_why(self):
        with self.assertRaisesRegex(ios_scroll.ListEnded, "stopped at its end.*or its result bundle"):
            self.run_once(self.rows(self.STOPPED), "/no/such/folder", self.export)


class MainTest(unittest.TestCase):
    """main()'s turns, on runs that are measured or refused."""

    GOOD = ([{"scroll_ms": "2500.0"}], "Nominal")

    def main(self, results, runs, *options):
        """Runs two apps, results holding each one's outcomes in order, and
        returns the order they ran in and the CSV's (app, run) rows."""
        order = []

        def run_once(udid, xctestrun, bundle_id, swipes, work, name, *_, **__):
            order.append(name)
            result = results[name].pop(0)
            if isinstance(result, Exception):
                raise result
            return result

        with tempfile.TemporaryDirectory() as folder:
            out = os.path.join(folder, "scroll.csv")
            arguments = ["ios_scroll.py", "--device", "UDID", "--app", "a=x.a", "--app", "b=x.b", *options]
            with (
                mock.patch.object(sys, "argv", [*arguments, "--runs", str(runs), "--rest", "0", "--out", out]),
                mock.patch.object(ios_scroll, "device_value", return_value="1"),
                mock.patch.object(ios_scroll, "build_runner", return_value="x.xctestrun"),
                mock.patch.object(ios_scroll, "run_once", side_effect=run_once),
                mock.patch("builtins.print"),
            ):
                ios_scroll.main()
            with open(out, newline="") as file:
                return order, [(row["app"], row["run"]) for row in csv.DictReader(file)]

    def test_a_refused_run_is_made_again_at_once(self):
        ended = ios_scroll.ListEnded("the list stopped at its end")
        order, rows = self.main({"a": [ended, ended, self.GOOD, ended, self.GOOD], "b": [self.GOOD] * 2}, runs=2)
        self.assertEqual(order, ["a", "a", "a", "b", "b", "a", "a"])
        self.assertEqual(rows, [("a", "1"), ("b", "1"), ("b", "2"), ("a", "2")])

    def test_an_app_refused_every_time_is_left_out_of_the_rest(self):
        none = ios_scroll.NoScroll("no scroll measured")
        order, rows = self.main({"a": [none] * ios_scroll.TRIES, "b": [self.GOOD] * 3}, runs=3)
        self.assertEqual(order, ["a"] * ios_scroll.TRIES + ["b"] * 3)
        self.assertEqual(rows, [("b", "1"), ("b", "2"), ("b", "3")])

    def test_a_refused_busy_run_leaves_the_phone_to_rest(self):
        ended = ios_scroll.ListEnded("the list stopped at its end")
        order, rows = self.main(
            {"a": [ended, self.GOOD], "b": [self.GOOD] * 2}, 2, "--screen", "a=pokedex?busy=100", "--screen", "b=pokedex?busy=0"
        )
        self.assertEqual(order, ["a", "b", "b", "a"])
        self.assertEqual(rows, [("b", "1"), ("b", "2"), ("a", "2")])

    def test_a_busy_screen_is_told_as_the_ui_test_tells_it(self):
        for screen in ("pokedex?busy=100", "pokedex?from=launch&busy=0.5", "pokedex?busy=0&busy=1"):
            self.assertTrue(ios_scroll.is_busy(screen), screen)
        for screen in ("", "pokedex", "pokedex?busy=0", "pokedex?busy=", "pokedex?busy=x", "pokedex?preload=4"):
            self.assertFalse(ios_scroll.is_busy(screen), screen)

    def test_another_failure_between_them_leaves_the_count_as_it_is(self):
        ended, banner = ios_scroll.ListEnded("the list stopped at its end"), RuntimeError("a banner")
        order, _ = self.main({"a": [ended, ended, banner, ended, self.GOOD], "b": [self.GOOD] * 3}, runs=3)
        self.assertEqual(order, ["a", "a", "a", "b", "b", "a", "b"])

    def test_any_other_failure_goes_on_to_the_next_run(self):
        order, rows = self.main({"a": [RuntimeError("a banner"), self.GOOD], "b": [self.GOOD] * 2}, runs=2)
        self.assertEqual(order, ["a", "b", "b", "a"])
        self.assertEqual(rows, [("b", "1"), ("b", "2"), ("a", "2")])


class HeaderTest(unittest.TestCase):
    def test_a_csv_with_other_columns_is_refused(self):
        # A --check run's rows appended under a plain run's header (or the
        # other way round) would put each value under the wrong heading.
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "scroll.csv")
            self.assertTrue(ios_scroll.check_header(path, ios_scroll.FIELDS))
            with open(path, "w") as file:
                file.write(",".join(ios_scroll.FIELDS) + "\n")
            self.assertFalse(ios_scroll.check_header(path, ios_scroll.FIELDS))
            with self.assertRaises(SystemExit):
                ios_scroll.check_header(path, ios_scroll.FIELDS + ios_scroll.CHECK_FIELDS)
            with self.assertRaises(SystemExit):
                ios_scroll.check_header(path, ios_scroll.FIELDS + ios_scroll.BLANK_FIELDS)


    def test_a_csv_from_before_the_screen_was_swiped_is_refused(self):
        # Its CPU and memory count XCTest's reads of the app, and the new
        # rows' don't (#1644).
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "scroll.csv")
            with open(path, "w") as file:
                file.write(",".join(field for field in ios_scroll.FIELDS if field != "swiped") + "\n")
            with self.assertRaises(SystemExit):
                ios_scroll.check_header(path, ios_scroll.FIELDS)


class MiddleTest(unittest.TestCase):
    def test_the_middle_value(self):
        self.assertEqual(ios_scroll.middle([{"blank_ms": "30.0"}, {"blank_ms": "10.0"}, {"blank_ms": "20.0"}], "blank_ms"), 20.0)

    def test_a_run_without_a_blank_report(self):
        # blank_values() gives empty cells when the report is missing or
        # doesn't line up: the progress line says so rather than failing.
        cells, _, _ = ios_scroll.blank_values(None, "t", 3)
        self.assertEqual(ios_scroll.middle(cells, "blank_ms"), "?")


class TooHotTest(unittest.TestCase):
    def test_a_run_the_phone_was_too_hot_for_says_so(self):
        line = "ScrollBench.swift:172: error: -[ScrollBench.ScrollBench testScroll] : failed - "
        failed = mock.Mock(returncode=65, stdout=line + "BENCH_TOO_HOT the phone was Serious during the run\n", stderr="")
        with mock.patch.object(ios_scroll.subprocess, "run", return_value=failed):
            with self.assertRaisesRegex(ios_scroll.TooHot, "^the phone was Serious during the run"):
                ios_scroll.run_once("UDID", "x.xctestrun", "app", 5, "/tmp", "app")


class NotStartedTest(unittest.TestCase):
    def fail_with(self, output):
        failed = mock.Mock(returncode=65, stdout=output, stderr="")
        with mock.patch.object(ios_scroll.subprocess, "run", return_value=failed):
            ios_scroll.run_once("UDID", "x.xctestrun", "app", 5, "/tmp", "app")

    def test_a_runner_that_never_started_is_told_from_a_test_that_failed(self):
        with self.assertRaises(ios_scroll.NotStarted):
            self.fail_with(
                "ScrollBench-Runner (26059) encountered an error (The test runner failed to initialize for UI testing. "
                "(Underlying Error: Timed out while enabling automation mode.))\n"
            )
        with self.assertRaises(RuntimeError) as later:
            self.fail_with("ScrollBench.swift:119: error: -[ScrollBench.ScrollBench testScroll] : failed - can't take the swipe\n")
        self.assertNotIsInstance(later.exception, ios_scroll.NotStarted)


class FailureReasonTest(unittest.TestCase):
    def test_names_the_tests_own_failure_not_the_diagnostics_after_it(self):
        failure = (
            "/x/Tests/ScrollBench.swift:119: error: -[ScrollBench.ScrollBench testScroll] : failed - "
            "com.angularlynx.bench.rival can't take the swipe: a notification banner is showing"
        )
        output = f"Test Case started\n{failure}\n" + "Partial devicectl diagnose bundle located here\n" * 50
        self.assertEqual(ios_scroll.failure_reason(output), failure)

    def test_a_runner_that_never_started_leaves_the_end_of_the_output(self):
        output = "x" * 900 + "Timed out while enabling automation mode."
        self.assertEqual(ios_scroll.failure_reason(output), output[-800:])


if __name__ == "__main__":
    unittest.main()
