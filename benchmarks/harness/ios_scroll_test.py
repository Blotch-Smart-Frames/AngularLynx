"""Tests for how ios_scroll.py reads the probe's blank report into each
swipe's columns, the screens its runs name, and the CSVs it appends to
(python3 -m unittest discover -s benchmarks/harness -p '*_test.py')."""

import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ios_scroll  # noqa: E402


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
    def env(self, app_env):
        """The environment run_once() gives xcodebuild, with a busy screen,
        a blank token and a settle time left in the shell."""
        done = mock.Mock(returncode=0, stdout="BENCH_CONDITIONS thermal=Nominal", stderr="")
        left = {"TEST_RUNNER_BENCH_SCREEN": "pokedex?busy=500", "TEST_RUNNER_BENCH_BLANK": "old", "TEST_RUNNER_BENCH_SETTLE": "9"}
        with (
            mock.patch.object(ios_scroll.subprocess, "run", return_value=done) as run,
            mock.patch.object(ios_scroll, "read_metrics", return_value=[{"scroll_ms": "2500.0"}]),
            mock.patch.dict(os.environ, left),
        ):
            ios_scroll.run_once("udid", "x.xctestrun", "com.example", 3, tempfile.gettempdir(), "app", app_env)
        return {key: value for key, value in run.call_args.kwargs["env"].items() if key in left}

    def test_a_run_clears_launch_settings_left_in_the_shell(self):
        self.assertEqual(
            self.env(None),
            {"TEST_RUNNER_BENCH_SCREEN": "", "TEST_RUNNER_BENCH_BLANK": "", "TEST_RUNNER_BENCH_SETTLE": ""},
        )

    def test_a_run_sets_the_ones_it_names(self):
        self.assertEqual(
            self.env({"BENCH_SCREEN": "pokedex?busy=100", "BENCH_BLANK": "t"}),
            {"TEST_RUNNER_BENCH_SCREEN": "pokedex?busy=100", "TEST_RUNNER_BENCH_BLANK": "t", "TEST_RUNNER_BENCH_SETTLE": ""},
        )


class HeaderTest(unittest.TestCase):
    def test_a_csv_with_other_columns_is_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "scroll.csv")
            self.assertTrue(ios_scroll.check_header(path, ios_scroll.FIELDS))
            with open(path, "w") as file:
                file.write(",".join(ios_scroll.FIELDS) + "\n")
            self.assertFalse(ios_scroll.check_header(path, ios_scroll.FIELDS))
            with self.assertRaises(SystemExit):
                ios_scroll.check_header(path, ios_scroll.FIELDS + ios_scroll.BLANK_FIELDS)


class MiddleTest(unittest.TestCase):
    def test_the_middle_value(self):
        self.assertEqual(ios_scroll.middle([{"blank_ms": "30.0"}, {"blank_ms": "10.0"}, {"blank_ms": "20.0"}], "blank_ms"), 20.0)

    def test_a_run_without_a_blank_report(self):
        # blank_values() gives empty cells when the report is missing or
        # doesn't line up: the progress line says so rather than failing.
        cells, _, _ = ios_scroll.blank_values(None, "t", 3)
        self.assertEqual(ios_scroll.middle(cells, "blank_ms"), "?")


if __name__ == "__main__":
    unittest.main()
