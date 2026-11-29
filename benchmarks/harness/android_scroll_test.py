"""Tests for how android_scroll.py reads a trace's frames into swipes, with
made-up frames (python3 -m unittest discover -s benchmarks/harness -p
'*_test.py')."""

import csv
import io
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import android_scroll  # noqa: E402
import summarize  # noqa: E402

P120 = 8_333_333
P60 = 16_666_667


def frames(period, count, start=0, late=None):
    """count frames period apart from start, each (expected, actual), with
    late[i] ns added to frame i's actual present."""
    late = late or {}
    return [(start + i * period, start + i * period + late.get(i, 0)) for i in range(count)]


class MeasureTest(unittest.TestCase):
    def test_120hz_reads_120_with_no_hitch(self):
        m = android_scroll.measure(frames(P120, 241))
        self.assertEqual(m["fps"], "120.0")
        self.assertEqual(m["fast_fps"], "120.0")
        self.assertEqual(m["median_instant_fps"], "120.0")
        self.assertEqual(m["hitches"], "0")
        self.assertEqual(m["hitch_ratio"], "0.0")
        self.assertEqual(m["scroll_ms"], "2000.0")

    def test_60hz_reads_60(self):
        m = android_scroll.measure(frames(P60, 121))
        self.assertEqual(m["fps"], "60.0")
        self.assertEqual(m["fast_fps"], "60.0")

    def test_a_fling_that_slows_reads_fast_at_its_start(self):
        # 120 Hz for the first 600 ms, then 60 Hz for 1.4 s as it decelerates:
        # the whole motion averages under 120, its first 400 ms don't.
        fast = frames(P120, 73)
        slow = frames(P60, 85, start=fast[-1][1] + P60)
        m = android_scroll.measure(fast + slow)
        self.assertEqual(m["fast_fps"], "120.0")
        self.assertLess(float(m["fps"]), 90)

    def test_a_late_frame_counts_its_lateness(self):
        m = android_scroll.measure(frames(P120, 241, late={10: P120}))
        self.assertEqual(m["hitches"], "1")
        self.assertEqual(m["hitch_ms"], "8.3")
        self.assertEqual(m["hitch_ratio"], "4.2")

    def test_an_early_frame_is_not_a_hitch(self):
        m = android_scroll.measure(frames(P120, 241, late={10: -2_000_000}))
        self.assertEqual(m["hitches"], "0")

    def test_the_drag_starts_after_the_touch_down(self):
        # Two frames as the finger lands, a 160 ms pause, then the drag.
        touch = frames(P60, 2)
        drag = frames(P120, 200, start=touch[-1][1] + 160_000_000)
        self.assertEqual(android_scroll.measure(touch + drag)["fast_fps"], "120.0")


class MotionsTest(unittest.TestCase):
    def test_a_gap_splits_swipes_and_short_motions_are_dropped(self):
        found = android_scroll.motions(
            frames(P120, 150) + frames(P120, 150, start=3_000_000_000) + frames(P60, 10, start=6_000_000_000)
        )
        self.assertEqual([len(m) for m in found], [150, 150])

    def test_a_short_fling_is_a_swipe_and_a_few_frames_are_not(self):
        # A 700 ms fling at 120 Hz, then three frames of a caret.
        found = android_scroll.motions(frames(P120, 85) + frames(P60, 3, start=3_000_000_000))
        self.assertEqual([len(m) for m in found], [85])

    def test_frames_are_sorted_by_their_present(self):
        found = android_scroll.motions(list(reversed(frames(P120, 150))))
        self.assertEqual(found[0][0], (0, 0))


class QueryTest(unittest.TestCase):
    def test_trace_processors_csv(self):
        text = (
            '"layer","expected","actual","present"\n'
            '"TX - VRI-com.example/dev.angularlynx.shell.MainActivity#226",2147083906672,2147074561756,"On-time Present"\n'
            '"TX - Splash",10,12,"Late Present"\n'
        )
        self.assertEqual(
            android_scroll.parse_query_output(text),
            [
                ("TX - VRI-com.example/dev.angularlynx.shell.MainActivity#226", 2147083906672, 2147074561756),
                ("TX - Splash", 10, 12),
            ],
        )

    def test_a_dropped_frame_is_not_counted(self):
        text = '"layer","expected","actual","present"\n"TX - App",10,12,"Dropped Frame"\n"TX - App",20,21,"On-time Present"\n'
        self.assertEqual(android_scroll.parse_query_output(text), [("TX - App", 20, 21)])

    def test_the_trace_lasts_through_every_swipe(self):
        # Eleven swipes of a second each, 4 s apart: 1.5 s to start, 55 s of
        # swipes and gaps, and 4 s for the last fling.
        self.assertEqual(android_scroll.trace_duration_ms(11, 4, 1000), 60_500)

    def test_the_layer_with_the_most_frames(self):
        rows = [("window", 1, 1), ("window", 2, 2), ("splash", 3, 3)]
        self.assertEqual(android_scroll.app_frames(rows), [(1, 1), (2, 2)])

    def test_no_frames(self):
        self.assertEqual(android_scroll.app_frames([]), [])


class SummarizeTest(unittest.TestCase):
    def test_summarize_reads_an_android_scroll_csv(self):
        out = io.StringIO()
        writer = csv.DictWriter(out, fieldnames=android_scroll.FIELDS)
        writer.writeheader()
        for swipe in (1, 2):
            writer.writerow({
                "timestamp": "2026-11-28T00:00:00+00:00", "app": "angular-lynx", "run": 1, "swipe": swipe,
                **android_scroll.measure(frames(P120, 241)), "memory_mb": "100.0" if swipe == 2 else "",
            })
        rows = list(csv.DictReader(io.StringIO(out.getvalue())))
        ((app, values),) = list(summarize.scroll_runs(rows))
        self.assertEqual(app, "angular-lynx")
        self.assertAlmostEqual(values["fps"], 120.0)
        self.assertAlmostEqual(values["fast_fps"], 120.0)
        self.assertEqual(values["hitch_ratio"], 0.0)
        self.assertIsNone(values["cpu_ms_per_swipe"])
        self.assertEqual(values["memory_mb"], 100.0)

    def test_summarize_leaves_out_a_column_no_run_has(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        path = os.path.join(work.name, "scroll.csv")
        with open(path, "w", newline="") as file:
            writer = csv.DictWriter(file, fieldnames=android_scroll.FIELDS)
            writer.writeheader()
            writer.writerow({
                "timestamp": "2026-11-28T00:00:00+00:00", "app": "angular-lynx", "run": 1, "swipe": 1,
                **android_scroll.measure(frames(P120, 241)), "memory_mb": "100.0",
            })
        printed = io.StringIO()
        with redirect_stdout(printed):
            summarize.main([path])
        self.assertIn("fast_fps", printed.getvalue())
        self.assertNotIn("cpu_ms_per_swipe", printed.getvalue())


if __name__ == "__main__":
    unittest.main()
