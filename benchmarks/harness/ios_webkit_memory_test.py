"""Tests for how ios_webkit_memory.py matches the session's launches to the
trace's, and what it won't write over
(python3 -m unittest discover -s benchmarks/harness -p '*_test.py')."""

import datetime
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ios_webkit_memory  # noqa: E402

STARTED = datetime.datetime(2026, 12, 18, 12, 0, 0, 500_000, tzinfo=datetime.timezone.utc)
S = 1_000_000_000


def row(seconds, app="ionic-angular"):
    """A session row whose timestamp is seconds after the trace started,
    rounded down to a whole second as the session writes it."""
    at = (STARTED + datetime.timedelta(seconds=seconds)).replace(microsecond=0)
    return {"app": app, "timestamp": at.isoformat(timespec="seconds")}


def launch(pid, seconds, app="ionic-angular"):
    return (app, pid, int(seconds * S), 0, {})


class MatchTest(unittest.TestCase):
    def test_leaves_out_the_warm_up_of_each_turn(self):
        # Two turns of two runs: each turn installs the app again, so the
        # trace has W1, R1, R2, W2, R3, R4, and the session's CSV R1 to R4.
        traced = [launch(1, 10), launch(2, 20.4), launch(3, 30.4), launch(4, 60), launch(5, 70.4), launch(6, 80.4)]
        rows = [row(20), row(30), row(70), row(80)]
        pairs = ios_webkit_memory.match(rows, traced, STARTED)
        self.assertEqual([launch[1] for _, launch in pairs], [2, 3, 5, 6])

    def test_leaves_out_a_launch_that_did_not_report(self):
        # The session launched at 20 s, got no report, and launched again at
        # 35 s under a new row.
        traced = [launch(1, 10), launch(2, 21), launch(3, 36)]
        pairs = ios_webkit_memory.match([row(35)], traced, STARTED)
        self.assertEqual([launch[1] for _, launch in pairs], [3])

    def test_takes_a_launch_that_shows_up_just_before_its_rounded_timestamp(self):
        # The row says 12:00:20; the launch began at 12:00:20.6, which the
        # trace, started at 12:00:00.5, puts at 20.1 s, after the row's 19.5 s.
        pairs = ios_webkit_memory.match([row(20.1)], [launch(1, 20.1)], STARTED)
        self.assertEqual(pairs[0][1][1], 1)

    def test_orders_the_rows_by_time(self):
        traced = [launch(1, 20.4), launch(2, 30.4)]
        pairs = ios_webkit_memory.match([row(30), row(20)], traced, STARTED)
        self.assertEqual([(r["timestamp"][-14:-6], launch[1]) for r, launch in pairs], [("12:00:20", 1), ("12:00:30", 2)])

    def test_stops_when_a_row_has_no_launch(self):
        with self.assertRaises(SystemExit):
            ios_webkit_memory.match([row(20), row(30)], [launch(1, 20.4)], STARTED)

    def test_stops_when_the_next_launch_is_too_late_to_be_the_row_s(self):
        with self.assertRaises(SystemExit):
            ios_webkit_memory.match([row(20)], [launch(1, 20 + ios_webkit_memory.LAUNCH_WITHIN_S + 5)], STARTED)


class OutputTest(unittest.TestCase):
    def run_main(self, *argv):
        with mock.patch.object(sys, "argv", ["ios_webkit_memory.py", "--device", "d", "--builds", "b", *argv]):
            ios_webkit_memory.main()

    def test_refuses_a_memory_csv_that_is_already_there_before_recording(self):
        with tempfile.TemporaryDirectory() as out:
            open(os.path.join(out, "memory-2026-12-18-ionic-angular.csv"), "w").close()
            with mock.patch.object(ios_webkit_memory, "record") as record, self.assertRaises(SystemExit) as stop:
                self.run_main("--out-dir", out, "--date", "2026-12-18")
            record.assert_not_called()
            self.assertIn("--replace", str(stop.exception))

    def test_creates_a_new_out_dir_before_recording(self):
        with tempfile.TemporaryDirectory() as parent:
            out = os.path.join(parent, "new", "ios")
            # Recording is where this test stops: the folder must exist by then.
            with mock.patch.object(ios_webkit_memory, "record", side_effect=SystemExit("stop")):
                with self.assertRaises(SystemExit):
                    self.run_main("--out-dir", out, "--date", "2026-12-18")
            self.assertTrue(os.path.isdir(out))


if __name__ == "__main__":
    unittest.main()
