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


class PerSecondTest(unittest.TestCase):
    def test_counts_the_times_in_the_window_per_second(self):
        times = frames(0, 241, 1000 / 120)
        self.assertAlmostEqual(ios_frame_check.per_second(times, 0, 2000 * MS), 120.5)

    def test_leaves_out_times_outside_the_window(self):
        times = frames(0, 241, 1000 / 120)
        self.assertAlmostEqual(ios_frame_check.per_second(times, 1000 * MS, 1500 * MS), 122)


if __name__ == "__main__":
    unittest.main()
