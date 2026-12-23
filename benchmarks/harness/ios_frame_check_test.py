"""Tests for ios_frame_check.py's swipes and rates, without a trace. The
workflow runs them with the harness's other tests (python3 -m unittest
discover -s benchmarks/harness -p '*_test.py')."""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ios_frame_check  # noqa: E402

MS = 1_000_000


def frames(start_ms, count, every_ms):
    """count frame times, every_ms apart, from start_ms, in nanoseconds."""
    return [int((start_ms + i * every_ms) * MS) for i in range(count)]


class SwipesTest(unittest.TestCase):
    def test_a_gap_over_300_ms_splits_two_swipes(self):
        first = frames(0, 150, 1000 / 60)
        second = frames(5000, 150, 1000 / 60)
        self.assertEqual(ios_frame_check.swipes(first + second), [first, second])

    def test_a_gap_of_300_ms_keeps_one_swipe(self):
        run = frames(0, 70, 1000 / 60) + frames(1150 + 300, 70, 1000 / 60)
        self.assertEqual(len(ios_frame_check.swipes(run)), 1)

    def test_runs_shorter_than_a_second_are_left_out(self):
        # The launch and the rows' images arriving draw short runs.
        launch = frames(0, 30, 1000 / 60)
        swipe = frames(3000, 150, 1000 / 60)
        self.assertEqual(ios_frame_check.swipes(launch + swipe), [swipe])

    def test_no_frames_no_swipes(self):
        self.assertEqual(ios_frame_check.swipes([]), [])


def access(time_ms, buffer, process="Flutter (1)", kind="1", width=1179, height=2556):
    """A row of metal-io-surface-access, as xctrace_tables reads one."""
    values = {
        "timestamp": int(time_ms * MS),
        "cmdbuffer-id": buffer,
        "width": width,
        "height": height,
        "access-type": kind,
    }
    return {**{name: (str(value), str(value), None) for name, value in values.items()}, "process": (None, process, None)}


class PaintedTest(unittest.TestCase):
    def test_counts_a_command_buffer_once_from_its_first_write(self):
        rows = [access(9, "b"), access(1, "a"), access(2, "a")]
        self.assertEqual(ios_frame_check.painted(rows, "Flutter (1)"), [1 * MS, 9 * MS])

    def test_leaves_out_other_processes_reads_and_smaller_surfaces(self):
        rows = [
            access(1, "a"),
            access(2, "b", process="backboardd (73)"),
            access(3, "c", kind="0"),
            access(4, "d", width=300, height=300),
        ]
        self.assertEqual(ios_frame_check.painted(rows, "Flutter (1)"), [1 * MS])

    def test_an_app_that_writes_no_surface_painted_no_frames(self):
        self.assertEqual(ios_frame_check.painted([access(1, "a")], "LaunchPerfAL (2)"), [])


class PerSecondTest(unittest.TestCase):
    def test_counts_the_times_in_the_window_per_second(self):
        times = frames(0, 241, 1000 / 120)
        self.assertAlmostEqual(ios_frame_check.per_second(times, 0, 2000 * MS), 120.5)

    def test_leaves_out_times_outside_the_window(self):
        times = frames(0, 241, 1000 / 120)
        self.assertAlmostEqual(ios_frame_check.per_second(times, 1000 * MS, 1500 * MS), 122)


if __name__ == "__main__":
    unittest.main()
