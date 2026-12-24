#!/usr/bin/env python3
"""Tests for ios_short.py: what it runs, which session it compares with, and
which changes it calls more than the runs' spread. None needs a phone.

    python3 -m unittest discover -s benchmarks/harness -p '*_test.py'
"""

import contextlib
import csv
import io
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ios_short  # noqa: E402

STEADY = [-1.0, -0.5, 0.0, 0.5, 1.0]


def around(middle, spread=1.0):
    """Five runs around a median."""
    return [middle + spread * step for step in STEADY]


class ShortSessionTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.out = folder.name

    def write(self, date, name, column, ours, control, installs=(1, 2, 1, 2, 1, 2), finished=True):
        """One of a session's CSVs: a row per launch of each app, or a row per
        swipe when a run is a list of them. installs is where each scroll run
        comes after its install, or None for a CSV that doesn't say."""
        folder = os.path.join(self.out, f"session-{date}")
        os.makedirs(folder, exist_ok=True)
        if finished:
            open(os.path.join(folder, ios_short.FINISHED), "w").close()
        with open(os.path.join(folder, f"{name}.csv"), "w", newline="") as file:
            # As ios_scroll.py's CSVs, which have a row per swipe.
            swipes = ["swipe"] if name == "scroll" else []
            place = ["install_run"] if swipes and installs else []
            writer = csv.DictWriter(file, fieldnames=["app", "run", *swipes, *place, column])
            writer.writeheader()
            for app, runs in (("angular-lynx", ours), ("react-lynx", control)):
                for run, values in enumerate(runs, 1):
                    for value in values if isinstance(values, list) else [values]:
                        row = {"app": app, "run": run, column: value}
                        if place:
                            row["install_run"] = installs[run - 1]
                        writer.writerow(row)
        return folder

    def compare(self, *args):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            ios_short.main(["compare", "--out-dir", self.out, *args])
        return output.getvalue()

    def row(self, text, start):
        """One row's cells."""
        (line,) = [line for line in text.splitlines() if line.startswith(f"| {start}")]
        return [cell.strip() for cell in line.strip("|").split("|")]

    def test_a_first_session_says_theres_nothing_to_compare_with(self):
        self.write("2026-12-23", "launch", "fully_drawn_ms", around(150), around(100))
        text = self.compare()
        self.assertIn("No short session before session-2026-12-23", text)
        self.assertEqual(self.row(text, "launch: fully drawn"), ["launch: fully drawn (ms)", "150.0", "100.0", "1.50"])

    def test_a_slower_app_is_more_than_the_spread(self):
        self.write("2026-12-23", "launch", "fully_drawn_ms", around(150), around(100))
        self.write("2027-01-05", "launch", "fully_drawn_ms", around(180), around(100))
        row = self.row(self.compare(), "launch: fully drawn")
        self.assertEqual(row[1:8], ["180.0", "100.0", "1.80", "150.0", "100.0", "1.50", "+20.0%"])
        self.assertEqual(row[9:], ["yes, up", "session-2026-12-23"])

    def test_a_faster_app_is_too(self):
        self.write("2026-12-23", "launch", "fully_drawn_ms", around(150), around(100))
        self.write("2027-01-05", "launch", "fully_drawn_ms", around(120), around(100))
        self.assertEqual(self.row(self.compare(), "launch: fully drawn")[9], "yes, down")

    def test_a_slow_phone_moves_both_apps_and_no_ratio(self):
        self.write("2026-12-23", "launch", "fully_drawn_ms", around(150), around(100))
        self.write("2027-01-05", "launch", "fully_drawn_ms", around(180), around(120))
        row = self.row(self.compare(), "launch: fully drawn")
        self.assertEqual(row[7], "+0.0%")
        self.assertEqual(row[9], "no")

    def test_a_change_inside_the_runs_spread_is_no_change(self):
        self.write("2026-12-23", "launch", "fully_drawn_ms", around(150, 20), around(100, 20))
        self.write("2027-01-05", "launch", "fully_drawn_ms", around(160, 20), around(100, 20))
        self.assertEqual(self.row(self.compare(), "launch: fully drawn")[9], "no")

    def test_the_same_csvs_always_give_the_same_answer(self):
        self.write("2026-12-23", "launch", "fully_drawn_ms", around(150, 9), around(100, 7))
        self.write("2027-01-05", "launch", "fully_drawn_ms", around(155, 8), around(100, 6))
        self.assertEqual(self.compare(), self.compare())

    def test_a_scroll_run_counts_once_however_many_swipes_it_has(self):
        folder = self.write("2026-12-23", "scroll", "cpu_ms", [[1, 2, 90], [4, 5, 6]], [[7, 8, 9], [1, 1, 1]])
        runs = ios_short.runs_of(os.path.join(folder, "scroll.csv"), "cpu_ms")
        self.assertEqual(runs, {"angular-lynx": [[2], [5]], "react-lynx": [[8], [1]]})

    def test_the_dearer_first_run_after_an_install_cannot_tip_the_median(self):
        # The same app both times. A plain median would go from 390 to 420
        # with the fifth run, and call it slower.
        self.write("2026-12-23", "scroll", "cpu_ms", [420, 360, 421, 361], [380, 320, 381, 321])
        self.write("2027-01-05", "scroll", "cpu_ms", [420, 360, 421, 361, 422], [380, 320, 381, 321])
        row = self.row(self.compare(), "scroll: CPU")
        self.assertEqual(row[7], "+0.1%")
        self.assertEqual(row[9], "no")

    def test_a_runs_place_after_its_install_counts_not_its_number(self):
        # Runs 3 and 4 follow the same install as 1 and 2, as when an app's
        # next turn comes straight after its last one.
        folder = self.write("2026-12-23", "scroll", "cpu_ms", [420, 360, 361, 362], [380, 320, 321, 322], installs=(1, 2, 3, 4))
        runs = ios_short.runs_of(os.path.join(folder, "scroll.csv"), "cpu_ms")
        self.assertEqual(runs, {"angular-lynx": [[420], [360, 361, 362]], "react-lynx": [[380], [320, 321, 322]]})

    def test_scroll_runs_that_dont_say_their_place_get_no_verdict(self):
        self.write("2026-12-23", "scroll", "cpu_ms", [420, 360], [380, 320], installs=None)
        self.write("2027-01-05", "scroll", "cpu_ms", [520, 460], [380, 320])
        verdict = self.row(self.compare(), "scroll: CPU")[9]
        self.assertEqual(verdict, "not judged: the first runs after an install aren't marked")

    def test_a_run_whose_list_stopped_is_left_out_and_named(self):
        folder = os.path.join(self.out, "session-2026-12-23")
        os.makedirs(folder)
        with open(os.path.join(folder, "scroll.csv"), "w", newline="") as file:
            writer = csv.writer(file)
            writer.writerow(["app", "run", "swipe", "scroll_ms", "cpu_ms", "install_run"])
            for run, scroll, cpu in ((1, 2500, 420), (2, 2510, 360), (3, 2490, 421), (4, 820, 104)):
                writer.writerow(["angular-lynx", run, 1, scroll, cpu, 2 - run % 2])
            for run, cpu in ((1, 380), (2, 320), (3, 381), (4, 321)):
                writer.writerow(["react-lynx", run, 1, 2500, cpu, 2 - run % 2])
        text = self.compare()
        self.assertEqual(self.row(text, "scroll: CPU")[1], "390.2")
        self.assertIn("Left out of session-2026-12-23: angular-lynx's scroll run 4", text)

    def test_frame_rates_and_hitches_are_shown_without_a_ratio(self):
        self.write("2026-12-23", "scroll", "hitch_ratio", [0, 0], [0, 0])
        self.write("2027-01-05", "scroll", "hitch_ratio", [0, 3], [0, 0])
        self.assertEqual(self.row(self.compare(), "scroll: hitches")[1:], ["1.5", "0.0", "-", "0.0", "0.0", "-", "-", "-", "-", "session-2026-12-23"])

    def test_a_measurement_the_last_session_lacks_has_no_change(self):
        self.write("2026-12-23", "launch", "fully_drawn_ms", around(150), around(100))
        self.write("2027-01-05", "mount-view-5000", "mount_ms", around(90), around(60))
        self.assertEqual(self.row(self.compare(), "mount-view-5000")[3:], ["1.50"] + ["-"] * 7)

    def test_it_compares_with_the_session_before_not_a_later_one(self):
        for date, ours in (("2026-12-01", 110), ("2026-12-23", 150), ("2027-01-05", 180)):
            self.write(date, "launch", "fully_drawn_ms", around(ours), around(100))
        self.assertEqual(self.row(self.compare("--date", "2026-12-23"), "launch: fully")[10], "session-2026-12-01")
        self.assertEqual(self.row(self.compare(), "launch: fully")[10], "session-2026-12-23")

    def test_an_empty_session_folder_is_passed_over(self):
        self.write("2026-12-23", "launch", "fully_drawn_ms", around(150), around(100))
        os.makedirs(os.path.join(self.out, "session-2027-01-04"))
        self.write("2027-01-05", "launch", "fully_drawn_ms", around(150), around(100))
        self.assertEqual(self.row(self.compare(), "launch: fully")[10], "session-2026-12-23")

    def full(self, folder, name, column, ours, control, **columns):
        """A full session's CSV, as the page or a session's folder has it."""
        os.makedirs(os.path.dirname(os.path.join(folder, name)), exist_ok=True)
        with open(os.path.join(folder, name), "w", newline="") as file:
            writer = csv.DictWriter(file, fieldnames=["app", "run", *columns, column])
            writer.writeheader()
            for app, runs in (("angular-lynx", ours), ("react-lynx", control)):
                for run, value in enumerate(runs, 1):
                    writer.writerow({"app": app, "run": run, **columns, column: value})

    def test_a_row_timed_with_instruments_last_time_says_so_and_gets_no_verdict(self):
        self.write("2026-12-23", "mount-view-5000", "mount_ms", around(98), around(72))
        with tempfile.TemporaryDirectory() as full:
            self.full(full, "mount-2026-12-15-view-5000-react-lynx.csv", "mount_ms", around(94), around(89))
            text = self.compare("--full", "--full-dir", full)
        row = self.row(text, "mount-view-5000")
        self.assertEqual(row[9:], ["not judged: measured with Instruments then, measured by the app itself now", "full session 2026-12-15"])
        self.assertIn("measured by different methods", text)

    def test_a_full_session_whose_apps_timed_themselves_is_judged(self):
        self.write("2026-12-23", "launch", "fully_drawn_ms", around(180), around(100))
        with tempfile.TemporaryDirectory() as full:
            for name in ("launch-2026-12-18-react-lynx.csv", "session-2026-12-18/launch.csv"):
                self.full(full, name, "fully_drawn_ms", around(150), around(100))
            # An older one, which it passes over.
            self.full(full, "launch-2026-12-15-react-lynx.csv", "fully_drawn_ms", around(90), around(100))
            text = self.compare("--full", "--full-dir", full)
        self.assertEqual(self.row(text, "launch: fully drawn")[9:], ["yes, up", "full session 2026-12-18"])
        self.assertNotIn("different methods", text)

    def test_a_newer_full_session_without_angularlynx_is_passed_over(self):
        self.write("2026-12-23", "launch", "fully_drawn_ms", around(180), around(100))
        with tempfile.TemporaryDirectory() as full:
            self.full(full, "launch-2026-12-15-react-lynx.csv", "fully_drawn_ms", around(150), around(100))
            self.full(full, "launch-2026-12-20-react-lynx.csv", "fully_drawn_ms", [], around(100))
            text = self.compare("--full", "--full-dir", full)
        self.assertEqual(self.row(text, "launch: fully drawn")[10], "full session 2026-12-15")

    def test_an_older_scripts_csv_from_the_day_of_a_session_is_not_taken_for_its_own(self):
        # ios_session.py leaves a CSV it didn't write alone, so the page's can
        # be Instruments' beside a session's own of the same day.
        self.write("2026-12-23", "launch", "fully_drawn_ms", around(180), around(100))
        with tempfile.TemporaryDirectory() as full:
            name = "launch-2026-12-15-react-lynx.csv"
            self.full(full, name, "fully_drawn_ms", around(150), around(100), timestamp="10:00")
            self.full(full, "session-2026-12-15/launch.csv", "fully_drawn_ms", around(150), around(100), timestamp="15:00")
            text = self.compare("--full", "--full-dir", full)
        self.assertIn("not judged: measured with Instruments then", self.row(text, "launch: fully drawn")[9])

    def test_a_session_that_stopped_halfway_is_never_the_one_compared_with(self):
        self.write("2026-12-23", "launch", "fully_drawn_ms", around(150), around(100))
        self.write("2027-01-04", "launch", "fully_drawn_ms", around(90), around(100), finished=False)
        self.write("2027-01-05", "launch", "fully_drawn_ms", around(180), around(100))
        text = self.compare()
        self.assertEqual(self.row(text, "launch: fully")[10], "session-2026-12-23")
        self.assertNotIn("isn't finished", text)
        self.assertIn("session-2027-01-04 isn't finished", self.compare("--date", "2027-01-04"))

    def test_only_a_session_that_ran_to_its_end_is_marked_finished(self):
        folder = self.write("2027-01-05", "launch", "fully_drawn_ms", around(150), around(100), finished=False)
        args = ["run", "--device", "phone", "--builds", "builds", "--out-dir", self.out, "--date", "2027-01-05"]
        with mock.patch.object(ios_short.ios_session, "main", side_effect=SystemExit("too hot")):
            with self.assertRaises(SystemExit):
                ios_short.main(args)
        self.assertFalse(ios_short.finished(folder))
        # Nor is one that ended without an app's scrolling, which measured none.
        given_up = ios_short.ios_session.Measure("react-lynx", "scroll", "pokedex", 4, 10, 2)
        for left_out, finished in (([given_up], False), ([], True)):
            with (
                mock.patch.object(ios_short.ios_session, "main", return_value=left_out),
                contextlib.redirect_stdout(io.StringIO()),
            ):
                ios_short.main(args)
            self.assertEqual(ios_short.finished(folder), finished)

    def test_a_scroll_test_that_swiped_the_list_gets_no_verdict_against_one_that_swiped_the_screen(self):
        for date, columns in (("2026-12-23", {}), ("2027-01-05", {"swiped": "screen"})):
            self.full(self.out, f"session-{date}/scroll.csv", "cpu_ms", around(400), around(300), swipe=1, **columns)
            open(os.path.join(self.out, f"session-{date}", ios_short.FINISHED), "w").close()
        verdict = self.row(self.compare(), "scroll: CPU")[9]
        self.assertEqual(verdict, "not judged: measured swiping the list then, measured swiping the screen now")

    def test_the_mount_screens_are_in_order_of_size(self):
        for name in ("mount-view-5000", "mount-view-1500", "mount-text-1500"):
            folder = self.write("2026-12-23", name, "mount_ms", around(90), around(60))
        self.assertEqual(
            [measurement[0] for measurement in ios_short.measurements(folder)],
            ["mount-text-1500", "mount-view-1500", "mount-view-5000"],
        )

    def test_with_no_session_it_says_so(self):
        with self.assertRaises(SystemExit) as stopped:
            self.compare()
        self.assertIn("no short session", str(stopped.exception))

    def test_run_measures_the_two_lynx_apps_apart_from_the_pages_results(self):
        def session(argv):
            self.argv = argv
            self.write("2027-01-05", "launch", "fully_drawn_ms", around(150), around(100))

        with mock.patch.object(ios_short.ios_session, "main", session), contextlib.redirect_stdout(io.StringIO()) as output:
            ios_short.main(["run", "--device", "phone", "--builds", "builds", "--out-dir", self.out, "--date", "2027-01-05"])
        options = dict(zip(self.argv[1::2], self.argv[2::2]))
        self.assertEqual(options["--apps"], "angular-lynx,react-lynx")
        self.assertEqual(options["--measures"], "launch,mount,scroll")
        self.assertEqual(options["--out-dir"], self.out)
        self.assertIn("--no-export", self.argv)
        self.assertIn("No short session before", output.getvalue())

    def test_the_session_takes_every_option_run_gives_it(self):
        # Through ios_session.py's own command line, up to where it would
        # reach for the phone.
        made = mock.Mock(side_effect=SystemExit)
        with (
            mock.patch.object(ios_short.ios_session, "Phone"),
            mock.patch.object(ios_short.ios_session, "find_builds"),
            mock.patch.object(ios_short.ios_session, "check_builds"),
            mock.patch.object(ios_short.ios_session, "Session", made),
            self.assertRaises(SystemExit),
        ):
            ios_short.main(["run", "--device", "phone", "--builds", "builds", "--out-dir", self.out])
        (options, _, _), _ = made.call_args
        self.assertEqual(options.apps, ["angular-lynx", "react-lynx"])
        self.assertEqual(options.out_dir, self.out)
        self.assertTrue(options.no_export)

    def test_its_results_stay_out_of_the_pages_folder(self):
        self.assertEqual(os.path.basename(ios_short.OUT_DIR), "ios-short")


if __name__ == "__main__":
    unittest.main()
