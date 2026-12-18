"""Tests for how ios_webkit_memory.py matches the session's launches to the
trace's, and what it won't write over
(python3 -m unittest discover -s benchmarks/harness -p '*_test.py')."""

import csv
import datetime
import os
import signal
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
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


def sample(name, pid, seconds, mb):
    """An Activity Monitor row as xctrace_tables.tables() hands it back."""
    process = ET.fromstring(f"<process><pid>{pid}</pid></process>")
    return {
        "start": (str(int(seconds * S)), None, None),
        "process": (None, f"{name} ({pid})", process),
        "memory-physical-footprint": (str(mb * 1048576), None, None),
    }


class LaunchesTest(unittest.TestCase):
    def test_sums_two_webkit_processes_of_one_kind(self):
        rows = [
            sample("App", 100, 1, 15), sample("App", 100, 8, 15),
            sample("com.apple.WebKit.WebContent", 101, 2, 40), sample("com.apple.WebKit.WebContent", 101, 8, 40),
            sample("com.apple.WebKit.WebContent", 102, 3, 25), sample("com.apple.WebKit.WebContent", 102, 8, 25),
            sample("com.apple.WebKit.GPU", 103, 2, 10),
        ]
        [(_, pid, start, app_bytes, webkit)] = ios_webkit_memory.launches(rows, ["ionic-angular"], 7)
        self.assertEqual((pid, start, app_bytes), (100, 1 * S, 15 * 1048576))
        self.assertEqual(webkit, {"WebContent": 65 * 1048576, "GPU": 10 * 1048576})


class RecordTest(unittest.TestCase):
    def test_stops_xctrace_when_interrupted_while_it_starts(self):
        process = mock.Mock(pid=4321, stdout=iter([]))
        # Thread.start() waits on an Event of its own, so the reader thread
        # is stubbed out and only record()'s wait is interrupted.
        with mock.patch.object(ios_webkit_memory.subprocess, "Popen", return_value=process), \
                mock.patch.object(ios_webkit_memory.threading, "Thread"), \
                mock.patch.object(ios_webkit_memory.threading.Event, "wait", side_effect=KeyboardInterrupt), \
                mock.patch.object(ios_webkit_memory.os, "killpg") as killpg:
            with self.assertRaises(KeyboardInterrupt):
                ios_webkit_memory.record("udid", "/tmp/x.trace", 60)
        killpg.assert_called_once_with(4321, signal.SIGKILL)


class WriteTest(unittest.TestCase):
    def test_writes_the_sums_and_leaves_no_partial_file(self):
        with tempfile.TemporaryDirectory() as folder:
            session_csv = os.path.join(folder, "launch.csv")
            with open(session_csv, "w", newline="") as file:
                writer = csv.DictWriter(file, fieldnames=["timestamp", "app", "memory_mb", "peak_memory_mb"])
                writer.writeheader()
                writer.writerow({**row(20), "memory_mb": "15.0", "peak_memory_mb": "16.0"})
            out = os.path.join(folder, "memory.csv")
            found = [("ionic-angular", 7, int(20.4 * S), 15 * 1048576, {"WebContent": 40 * 1048576})]
            ios_webkit_memory.write(found, STARTED, session_csv, out)
            with open(out, newline="") as file:
                [written] = list(csv.DictReader(file))
            self.assertEqual(
                (written["memory_mb"], written["app_memory_mb"], written["webkit_memory_mb"], written["peak_memory_mb"]),
                ("55.0", "15.0", "40.0", ""),
            )
            self.assertEqual(sorted(os.listdir(folder)), ["launch.csv", "memory.csv"])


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
