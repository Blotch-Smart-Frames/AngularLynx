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


# The app's first frame of a swipe comes this long after the finger lands.
LATENCY = 20_000_000


def measure(motion):
    """measure() for a motion whose finger landed LATENCY before its first
    frame."""
    return android_scroll.measure(motion, motion[0][1] - LATENCY)


class MeasureTest(unittest.TestCase):
    def test_120hz_reads_120_with_no_hitch(self):
        m = measure(frames(P120, 241))
        self.assertEqual(m["fps"], "120.0")
        self.assertEqual(m["fast_fps"], "120.0")
        self.assertEqual(m["median_instant_fps"], "120.0")
        self.assertEqual(m["hitches"], "0")
        self.assertEqual(m["hitch_ratio"], "0.0")
        self.assertEqual(m["scroll_ms"], "2000.0")

    def test_60hz_reads_60(self):
        m = measure(frames(P60, 121))
        self.assertEqual(m["fps"], "60.0")
        self.assertEqual(m["fast_fps"], "60.0")
        self.assertEqual(m["hitches"], "0")

    def test_a_fling_that_slows_reads_fast_at_its_start(self):
        # 120 Hz for the first 600 ms, then 60 Hz for 1.4 s as it decelerates:
        # the whole motion averages under 120, its first 400 ms don't.
        fast = frames(P120, 73)
        slow = frames(P60, 85, start=fast[-1][1] + P60)
        m = measure(fast + slow)
        self.assertEqual(m["fast_fps"], "120.0")
        self.assertLess(float(m["fps"]), 90)

    def test_a_late_frame_counts_its_lateness(self):
        m = measure(frames(P120, 241, late={10: P120}))
        self.assertEqual(m["hitches"], "1")
        self.assertEqual(m["hitch_ms"], "8.3")
        self.assertEqual(m["hitch_ratio"], "4.2")

    def test_an_early_frame_is_not_a_hitch(self):
        m = measure(frames(P120, 241, late={10: -2_000_000}))
        self.assertEqual(m["hitches"], "0")

    def test_a_stall_in_the_drag_is_a_hitch_and_slows_its_first_400_ms(self):
        # The drag draws for 100 ms, nothing comes until 250 ms, then it runs
        # at 120 Hz: frames on time for their vsync, but 150 ms missing.
        before = frames(P120, 13)
        after = frames(P120, 200, start=250_000_000)
        m = measure(before + after)
        self.assertEqual(m["hitches"], "1")
        self.assertEqual(m["hitch_ms"], f"{(250_000_000 - before[-1][1] - P120) / 1e6:.1f}")
        # After the first frame, 12 more in the first 100 ms and 19 from
        # 250 ms to 400 ms.
        self.assertEqual(m["fast_fps"], f"{(12 + 19) / (after[18][1] / 1e9):.1f}")
        self.assertLess(float(m["fast_fps"]), 80)

    def test_a_stall_across_the_end_of_the_first_400_ms_counts_to_its_end(self):
        # 13 frames at 120 Hz from 20 ms, then nothing until 600 ms: the 12
        # after the first are spread over the whole window, to 420 ms.
        m = measure(frames(P120, 13, start=20_000_000) + frames(P120, 100, start=600_000_000))
        self.assertEqual(m["fast_fps"], "30.0")

    def test_one_missed_vsync_is_not_a_hitch(self):
        motion = frames(P120, 100) + frames(P120, 100, start=101 * P120)
        self.assertEqual(measure(motion)["hitches"], "0")

    def test_two_missed_vsyncs_are_a_hitch(self):
        motion = frames(P120, 100) + frames(P120, 100, start=102 * P120)
        m = measure(motion)
        self.assertEqual(m["hitches"], "1")
        self.assertEqual(m["hitch_ms"], f"{2 * P120 / 1e6:.1f}")

    def test_a_frozen_frame_is_counted_once(self):
        # The app freezes for 200 ms with a frame in flight: that frame is
        # late by 200 ms, and the next is meant for the vsync after it.
        before = frames(P120, 50, late={49: 200_000_000})
        after = frames(P120, 150, start=before[-1][1] + P120)
        m = measure(before + after)
        self.assertEqual(m["hitches"], "1")
        self.assertEqual(m["hitch_ms"], "200.0")

    def test_the_wait_before_the_list_comes_to_rest_is_not_a_hitch(self):
        # A fling's last frame, 60 ms after the one before it.
        motion = frames(P120, 100) + [(99 * P120 + 60_000_000, 99 * P120 + 60_000_000)]
        self.assertEqual(measure(motion)["hitches"], "0")

    def test_a_stall_before_the_first_frame_is_a_hitch(self):
        # The finger lands and the app draws nothing for 150 ms.
        motion = frames(P120, 200, start=150_000_000)
        m = android_scroll.measure(motion, 0)
        self.assertEqual(m["hitches"], "1")
        self.assertEqual(m["hitch_ms"], "100.0")
        # The 400 ms window runs from 50 ms, so its first 100 ms are empty.
        self.assertEqual(m["fast_fps"], f"{37 / ((motion[36][1] - 50_000_000) / 1e9):.1f}")
        self.assertLess(float(m["fast_fps"]), 100)

    def test_a_first_frame_frozen_in_flight_is_counted_once(self):
        # The first frame was meant for 20 ms but was ready at 150 ms.
        motion = frames(P120, 200, start=20_000_000, late={0: 130_000_000})
        m = android_scroll.measure(motion, 0)
        self.assertEqual(m["hitches"], "1")
        self.assertEqual(m["hitch_ms"], "130.0")

    def test_a_first_frame_within_50_ms_is_not_a_hitch(self):
        m = android_scroll.measure(frames(P120, 241, start=49_000_000), 0)
        self.assertEqual(m["hitches"], "0")
        self.assertEqual(m["fast_fps"], "120.0")


def swipe(down, motion):
    """A swipe's (down, up): its finger lands at down and lifts 150 ms later."""
    return (down, down + 150_000_000)


class MotionsTest(unittest.TestCase):
    def test_each_swipe_is_its_own_motion(self):
        first = frames(P120, 150, start=LATENCY)
        second = frames(P120, 150, start=3_000_000_000 + LATENCY)
        found = android_scroll.motions(first + second, [swipe(0, first), swipe(3_000_000_000, second)])
        self.assertEqual(found, [first, second])

    def test_a_stall_in_a_swipe_keeps_it_one_motion(self):
        # 600 ms of frames, 400 ms of none, then 600 ms more, in one swipe:
        # without the swipe's bounds it would be two motions.
        motion = frames(P120, 73, start=LATENCY) + frames(P120, 73, start=1_000_000_000)
        (found,) = android_scroll.motions(motion, [swipe(0, motion)])
        self.assertEqual(found, motion)
        m = android_scroll.measure(found, 0)
        self.assertEqual(m["hitches"], "1")
        self.assertGreater(float(m["hitch_ms"]), 350)
        self.assertLess(float(m["fps"]), 100)

    def test_a_swipe_that_drew_nothing_fails_the_run(self):
        first = frames(P120, 150, start=LATENCY)
        swipes = [swipe(0, first), swipe(3_000_000_000, []), swipe(6_000_000_000, [])]
        third = frames(P120, 150, start=6_000_000_000 + LATENCY)
        with self.assertRaisesRegex(android_scroll.SwipeMismatch, "swipe 2 of 3 drew no motion"):
            android_scroll.motions(first + third, swipes)

    def test_a_few_frames_are_not_a_swipes_motion(self):
        # A swipe that drew only a caret's three frames.
        first = frames(P120, 150, start=LATENCY)
        caret = frames(P60, 3, start=3_000_000_000 + LATENCY)
        with self.assertRaises(android_scroll.SwipeMismatch):
            android_scroll.motions(first + caret, [swipe(0, first), swipe(3_000_000_000, caret)])

    def test_a_list_moving_before_the_first_swipe_fails_the_run(self):
        early = frames(P120, 150)
        motion = frames(P120, 150, start=3_000_000_000 + LATENCY)
        with self.assertRaisesRegex(android_scroll.SwipeMismatch, "before the first swipe"):
            android_scroll.motions(early + motion, [swipe(3_000_000_000, motion)])

    def test_stray_frames_after_the_fling_are_left_out(self):
        # A 700 ms fling, then a caret's three frames a second later.
        fling = frames(P120, 85, start=LATENCY)
        caret = frames(P60, 3, start=2_000_000_000)
        (found,) = android_scroll.motions(fling + caret, [swipe(0, fling)])
        self.assertEqual(found, fling)

    def test_a_short_fling_is_a_swipe(self):
        # A fling that stops at the end of the rows loaded so far.
        fling = frames(P120, 25, start=LATENCY)
        (found,) = android_scroll.motions(fling, [swipe(0, fling)])
        self.assertEqual(found, fling)

    def test_frames_are_sorted_by_their_present(self):
        motion = frames(P120, 150, start=LATENCY)
        (found,) = android_scroll.motions(list(reversed(motion)), [swipe(0, motion)])
        self.assertEqual(found, motion)


class ScrollBarFadeTest(unittest.TestCase):
    MS = 1_000_000
    PERIOD = 16_666_667

    def swipe(self, *runs):
        """Frames at 60 Hz, as (first ms, count) runs."""
        return [
            (start * self.MS + i * self.PERIOD, start * self.MS + i * self.PERIOD)
            for start, count in runs
            for i in range(count)
        ]

    def test_the_fade_after_the_list_comes_to_rest_is_not_its_motion(self):
        # React Native 0.81 on a Pixel 9: 88 frames, 400 ms of nothing, and 17
        # frames of the bar fading out.
        drawn = self.swipe((31, 88), (1876, 17))
        (motion,) = android_scroll.motions(drawn, [(0, 150 * self.MS)])
        self.assertEqual(motion, drawn[:88])
        measured = android_scroll.measure(motion, 0)
        self.assertEqual((measured["fps"], measured["hitches"]), ("60.0", "0"))

    def test_a_stall_the_list_goes_on_from_stays_in_the_swipe(self):
        # It moves for longer than a fade after it.
        drawn = self.swipe((31, 40), (1100, 40))
        (motion,) = android_scroll.motions(drawn, [(0, 150 * self.MS)])
        self.assertEqual(motion, drawn)

    def three_swipes(self, *swipes):
        """The motions of a run of three swipes, four seconds apart, each
        drawn as swipe() draws it."""
        drawn = [
            [(expected + i * 4000 * self.MS, actual + i * 4000 * self.MS) for expected, actual in self.swipe(*runs)]
            for i, runs in enumerate(swipes)
        ]
        fingers = [(i * 4000 * self.MS, (i * 4000 + 150) * self.MS) for i in range(len(swipes))]
        return drawn, android_scroll.motions([frame for swipe in drawn for frame in swipe], fingers)

    def test_a_stall_like_a_fade_counts_in_an_app_without_a_scroll_bar(self):
        # The same wait and frames as a fade, but after one swipe alone.
        drawn, found = self.three_swipes([(31, 84)], [(31, 40), (1100, 17)], [(31, 84)])
        self.assertEqual(found, drawn)

    def test_a_longer_stall_counts_in_an_app_with_a_scroll_bar(self):
        faded = [(31, 84), (1820, 17)]
        drawn, found = self.three_swipes(faded, [(31, 40), (1300, 17)], faded)
        self.assertEqual(found, [drawn[0][:84], drawn[1], drawn[2][:84]])

    def test_a_short_motion_before_a_fade_of_few_frames_counts(self):
        # 14 frames are too few for a motion, so the last one is the list
        # going on after a stall, which has the shape of a fade itself.
        faded = [(31, 84), (1820, 17)]
        drawn, found = self.three_swipes(faded, [(31, 40), (1100, 17), (1750, 14)], faded)
        self.assertEqual(found, [drawn[0][:84], drawn[1][:57], drawn[2][:84]])

    def test_fades_of_few_frames_count_towards_the_app_having_a_bar(self):
        # Two of the three are too short to be motions, and the third isn't.
        short = [(31, 84), (1820, 14)]
        drawn, found = self.three_swipes(short, [(31, 84), (1820, 17)], short)
        self.assertEqual(found, [swipe[:84] for swipe in drawn])

    def test_a_stray_frame_or_two_is_not_a_bar(self):
        # Lynx's list drawing a late image, say: the stall still counts.
        late = [(31, 84), (1820, 2)]
        drawn, found = self.three_swipes(late, [(31, 40), (1100, 17)], late)
        self.assertEqual(found, [drawn[0][:84], drawn[1], drawn[2][:84]])

    def test_a_stray_frame_after_the_fade_does_not_hide_it(self):
        drawn = self.swipe((31, 84), (1820, 17), (2600, 1))
        (motion,) = android_scroll.motions(drawn, [(0, 150 * self.MS)])
        self.assertEqual(motion, drawn[:84])

    def test_a_shorter_stall_stays_in_the_swipe(self):
        # Android waits 300 ms before it fades the bar.
        drawn = self.swipe((31, 40), (960, 17))
        (motion,) = android_scroll.motions(drawn, [(0, 150 * self.MS)])
        self.assertEqual(motion, drawn)


class GesturesTest(unittest.TestCase):
    def test_downs_and_ups_pair_into_swipes(self):
        events = [(30, "up"), (10, "down"), (50, "down"), (70, "up")]
        self.assertEqual(android_scroll.gestures(events), [(10, 30), (50, 70)])

    def test_a_finger_that_never_lifts_fails(self):
        with self.assertRaises(android_scroll.SwipeMismatch):
            android_scroll.gestures([(10, "down"), (30, "up"), (50, "down")])

    def test_a_second_finger_down_fails(self):
        with self.assertRaises(android_scroll.SwipeMismatch):
            android_scroll.gestures([(10, "down"), (20, "down"), (30, "up")])

    def test_a_lift_with_no_landing_fails(self):
        with self.assertRaises(android_scroll.SwipeMismatch):
            android_scroll.gestures([(10, "up")])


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

    def test_the_apps_touch_events(self):
        channel = "5958a0e com.example/dev.angularlynx.shell.MainActivity"
        text = (
            '"ts","name"\n'
            f'117379948960430,"publishMotionEvent(inputChannel={channel}, action=DOWN)"\n'
            f'117380100206767,"publishMotionEvent(inputChannel={channel}, action=UP)"\n'
        )
        self.assertEqual(
            android_scroll.parse_gestures_output(text), [(117379948960430, "down"), (117380100206767, "up")]
        )

    def test_the_apps_touch_events_on_android_13(self):
        # Android 12 and 13 write the action as a number: 0 down, 1 up.
        channel = "5958a0e com.example/dev.angularlynx.shell.MainActivity"
        text = (
            '"ts","name"\n'
            f'10,"publishMotionEvent(inputChannel={channel}, action=0)"\n'
            f'20,"publishMotionEvent(inputChannel={channel}, action=1)"\n'
        )
        self.assertEqual(android_scroll.parse_gestures_output(text), [(10, "down"), (20, "up")])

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
                **measure(frames(P120, 241)), "memory_mb": "100.0" if swipe == 2 else "",
            })
        rows = list(csv.DictReader(io.StringIO(out.getvalue())))
        ((launch, _, values),) = list(summarize.scroll_runs(rows))
        self.assertEqual(launch, ("angular-lynx", "1", "2026-11-28T00:00:00+00:00"))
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
                **measure(frames(P120, 241)), "memory_mb": "100.0",
            })
        printed = io.StringIO()
        with redirect_stdout(printed):
            summarize.main([path])
        self.assertIn("fast_fps", printed.getvalue())
        self.assertNotIn("cpu_ms_per_swipe", printed.getvalue())



class BuffersTest(unittest.TestCase):
    LAYER = "BufferTX - SurfaceView[com.example.app/com.example.app.MainActivity](BLAST)#591"

    def output(self, *values):
        return "layer,ts,value\n" + "".join(f'"{self.LAYER}",{ts},{value}\n' for ts, value in values)

    def test_a_frame_for_each_buffer_that_arrived(self):
        # Up as each arrives, down as SurfaceFlinger takes it, two held at once.
        text = self.output((100, 1.0), (105, 0.0), (200, 1.0), (300, 2.0), (305, 1.0))
        self.assertEqual(
            android_scroll.app_frames(android_scroll.parse_buffers_output(text)), [(100, 100), (200, 200), (300, 300)]
        )

    def test_late_only_by_the_vsyncs_missed_before_it(self):
        ms = 1_000_000
        steady = [(i * 8 * ms, i * 8 * ms) for i in range(1, 40)]
        self.assertEqual(android_scroll.measure(steady, 0)["hitches"], "0")
        # Five vsyncs without a frame: late by the four it missed.
        stalled = steady[:20] + [(ts + 32 * ms, ts + 32 * ms) for ts, _ in steady[20:]]
        measured = android_scroll.measure(stalled, 0)
        self.assertEqual((measured["hitches"], measured["hitch_ms"]), ("1", "32.0"))

    def test_graphics_are_traced_only_for_an_app_read_by_its_buffers(self):
        self.assertNotIn("gfx", android_scroll.trace_config(1000, False))
        self.assertIn('atrace_categories: "gfx"', android_scroll.trace_config(1000, True))


if __name__ == "__main__":
    unittest.main()
