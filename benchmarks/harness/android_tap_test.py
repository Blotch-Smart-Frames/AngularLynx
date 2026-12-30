"""Tests for how android_tap.py and android_probe_check.py read the probe's
lines (python3 -m unittest discover -s benchmarks/harness -p '*_test.py')."""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import android_probe_check  # noqa: E402
import android_tap  # noqa: E402
import ios_tap  # noqa: E402

# The process started at 10 s of the app's clock; the phone had slept for 5 s
# since it booted, which only the marks' clock counts.
START = "I/TapProbe( 77): Start start=10000000 boot=15100000 now=10100000"


def tapped(at, frame):
    """A tap whose finger lifts at `at` µs and whose frame is `frame` µs later."""
    return [
        f"I/TapProbe( 77): Touch phase=down now={at - 60000} hid={at - 61000}",
        f"I/TapProbe( 77): Touch phase=up now={at} hid={at - 2000}",
        f"I/TapProbe( 77): Commit commit={at + 4000} changes=1",
        f"I/TapProbe( 77): Frame commit={at + 4000} target={at + frame} vsync=9001 preferred=9000 changes=1",
    ]


class ProbeLogTest(unittest.TestCase):
    def test_the_times_are_on_the_apps_clock(self):
        log = "\n".join([START, "I/LaunchPerf( 77): Fully Drawn at 15400000000 ns", *tapped(11_000_000, 20_000)])
        start, drawn, events = android_tap.probe_log(log, "77")
        self.assertEqual(start, 10)
        self.assertAlmostEqual(drawn, 10.4)
        self.assertEqual([e["name"] for e in events], ["Touch", "Touch", "Commit", "Frame"])
        self.assertEqual(events[-1]["changes"], 1)

    def test_the_lynx_shells_own_fully_drawn_line(self):
        log = START + "\nI/AngularLynxShell( 77): Fully Drawn at 15400000000 ns"
        self.assertAlmostEqual(android_tap.probe_log(log, "77")[1], 10.4)

    def test_another_process_is_left_out(self):
        # The last run's lines, when logcat kept them.
        log = "\n".join([START, *(line.replace("77", "78") for line in tapped(11_000_000, 20_000))])
        self.assertEqual(android_tap.probe_log(log, "77")[2], [])

    def test_an_app_without_the_probe_is_an_error(self):
        with self.assertRaisesRegex(RuntimeError, "built with it"):
            android_tap.probe_log("", "77")

    def test_the_rows_ios_tap_makes_of_them(self):
        log = "\n".join([START, *tapped(11_000_000, 20_000), *tapped(12_000_000, 28_300)])
        rows = ios_tap.tap_rows(android_tap.probe_log(log, "77")[2], "none", 1, 2)
        self.assertEqual([row["frame_ms"] for row in rows], ["20.0", "28.3"])
        self.assertEqual([row["commit_ms"] for row in rows], ["4.0", "4.0"])
        self.assertEqual(rows[0]["delivery_ms"], "2.0")

    def test_a_lost_tap_fails_the_run(self):
        events = android_tap.probe_log("\n".join([START, *tapped(11_000_000, 20_000)]), "77")[2]
        with self.assertRaisesRegex(RuntimeError, "1 of the 2 taps"):
            ios_tap.tap_rows(events, "none", 1, 2)


class HeartPointTest(unittest.TestCase):
    def test_the_first_rows_heart(self):
        dump = (
            '<hierarchy><node content-desc="" bounds="[0,0][1000,2000]">'
            '<node content-desc="Add to favorites" bounds="[900,900][940,940]" />'
            '<node content-desc="Remove from favorites" bounds="[900,300][940,340]" />'
            "</node></hierarchy>"
        )
        self.assertEqual(android_tap.heart_point(dump, 1000, 2000), "0.9200,0.1600")

    def test_a_lynx_apps_first_heart_which_has_no_label(self):
        dump = (
            '<hierarchy><node class="android.widget.ImageView" bounds="[30,300][120,390]" />'
            '<node class="android.widget.ImageView" bounds="[941,622][993,674]" />'
            '<node class="android.widget.ImageView" bounds="[941,343][993,395]" /></hierarchy>'
        )
        self.assertEqual(android_tap.heart_point(dump, 1080, 2400), "0.8954,0.1537")

    def test_none_on_the_screen(self):
        with self.assertRaisesRegex(RuntimeError, "no heart"):
            android_tap.heart_point("<hierarchy />", 1000, 2000)


class TapScriptTest(unittest.TestCase):
    def test_each_point_in_turn_at_its_time_from_the_first(self):
        lines = android_tap.tap_script("0.25,0.5;0.75,0.5", 3, 1.37, 1000, 2000).splitlines()
        swipes = [line for line in lines if line.startswith("input")]
        self.assertEqual(
            swipes,
            ["input swipe 250 1000 250 1000 60", "input swipe 750 1000 750 1000 60", "input swipe 250 1000 250 1000 60"],
        )
        self.assertIn("start + 1370000000", lines[2])
        self.assertIn("start + 2740000000", lines[5])


class ClearPropertiesTest(unittest.TestCase):
    def test_all_in_one_command(self):
        class Phone:
            ran = []

            def shell(self, *args, check=True):
                self.ran.append(args)

        android_tap.clear_properties(Phone())
        self.assertEqual(
            Phone.ran, [("setprop debug.bench.screen ''; setprop debug.bench.probe ''; setprop debug.bench.tap ''",)]
        )


class RunOnceTest(unittest.TestCase):
    def test_a_run_that_is_stopped_leaves_no_app_open(self):
        class Phone:
            ran = []

            def open_on(self, screen):
                pass

            def run(self, *args, check=True):
                return ""

            def shell(self, *args, check=True):
                self.ran.append(args)
                if args[:2] == ("am", "start"):
                    raise KeyboardInterrupt
                return ""

        with self.assertRaises(KeyboardInterrupt):
            android_tap.run_once(Phone(), "tap", "com.example", "com.example/.Main", "tap", "0.5,0.75", (1080, 2424))
        self.assertEqual(Phone.ran[-1], ("am", "force-stop", "com.example"))


class ProbeCheckTest(unittest.TestCase):
    def test_each_taps_frame_against_when_it_was_presented(self):
        log = "\n".join([START, *tapped(11_000_000, 20_000)])
        events = android_tap.probe_log(log, "77")[2]
        offset = android_probe_check.boot_offset(log, "77")
        # Presented 0.5 ms after the probe said, on the clock that runs in sleep.
        shown = android_probe_check.presents("vsync,present,type\n9000,16020500000,On-time Present\n")
        ((frame, late),) = android_probe_check.compare(events, offset, shown)
        self.assertAlmostEqual(frame, 20)
        self.assertAlmostEqual(late, 0.5, places=3)

    def test_a_dropped_frame_was_never_presented(self):
        self.assertEqual(android_probe_check.presents("vsync,present,type\n9000,1,Dropped Frame\n"), {})


if __name__ == "__main__":
    unittest.main()
