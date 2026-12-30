"""Tests for how android_launch.py reads the shell's logcat lines into the
mount's duration (python3 -m unittest discover -s benchmarks/harness -p
'*_test.py')."""

import os
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import android_launch  # noqa: E402


def parse(line):
    """A logcat line as FullyDrawnWatcher.follow() reads it into a mark."""
    match = android_launch.SHELL_MARK.search(line)
    return (match.group(1), match.group(2), int(match.group(3))) if match else None


class ShellMarkTest(unittest.TestCase):
    def test_a_mark(self):
        # ShellModule.kt's markEvent, in logcat's brief format.
        self.assertEqual(
            parse("I/AngularLynxShell( 4321): Mark MountStart at 1200000000 ns"),
            ("4321", "MountStart", 1_200_000_000),
        )

    def test_the_fully_drawn_call(self):
        self.assertEqual(
            parse("I/AngularLynxShell(  987): Fully Drawn at 1500000000 ns"),
            ("987", None, 1_500_000_000),
        )

    def test_the_other_apps_marks(self):
        # BenchProbe.java's, and Flutter's, which Dart prints itself.
        self.assertEqual(
            parse("I/LaunchPerf( 4321): Mark MountStart at 1200000000 ns"),
            ("4321", "MountStart", 1_200_000_000),
        )
        self.assertEqual(
            parse("I/flutter ( 4321): Fully Drawn at 1500000000 ns"),
            ("4321", None, 1_500_000_000),
        )

    def test_not_the_systems_fully_drawn_line(self):
        # Read by FULLY_DRAWN instead.
        line = "I/ActivityTaskManager(  567): Fully drawn com.example/dev.angularlynx.shell.MainActivity: +1s234ms"
        self.assertIsNone(parse(line))
        self.assertIsNotNone(android_launch.FULLY_DRAWN.search(line))

    def test_another_tags_line(self):
        self.assertIsNone(parse("I/SomethingElse( 4321): Mark MountStart at 1200000000 ns"))


class RendererPidsTest(unittest.TestCase):
    # `dumpsys activity services com.angularlynx.bench.ionic`, cut down.
    SERVICES = """
  * ServiceRecord{f1e1475 u0 com.angularlynx.bench.ionic/org.chromium.content.app.SandboxedProcessService0:0}
    processName=com.google.android.webview:sandboxed_process0:org.chromium.content.app.SandboxedProcessService0:0
    app=ProcessRecord{4dfb44d 6371:com.google.android.webview:sandboxed_process0:org.chromium.content.app.SandboxedProcessService0:0/u0a208i5}
    isolationHostProc=ProcessRecord{4dfb44d 6371:com.google.android.webview:sandboxed_process0:org.chromium.content.app.SandboxedProcessService0:0/u0a208i5}
  * ServiceRecord{a1b2c3d u0 com.angularlynx.bench.ionic/com.example.OwnService}
    app=ProcessRecord{1234567 6303:com.angularlynx.bench.ionic/u0a208}
"""

    def test_the_apps_renderer_once(self):
        self.assertEqual(android_launch.renderer_pids(self.SERVICES, "6303"), ["6371"])

    def test_none_in_an_app_without_a_web_view(self):
        self.assertEqual(android_launch.renderer_pids("Last ANR service:\n  (nothing)\n", "6303"), [])


class MountMsTest(unittest.TestCase):
    def test_from_mount_start_to_fully_drawn(self):
        marks = [("42", "MountStart", 1_200_000_000), ("42", None, 1_500_000_000)]
        self.assertEqual(android_launch.mount_ms(marks, "42"), "300.0")

    def test_the_earliest_mount_start(self):
        # ReactLynx marks from the main thread, then the background thread.
        marks = [
            ("42", "MountStart", 1_200_000_000),
            ("42", "MountStart", 1_210_000_000),
            ("42", None, 1_500_000_000),
        ]
        self.assertEqual(android_launch.mount_ms(marks, "42"), "300.0")

    def test_the_first_fully_drawn_call(self):
        marks = [
            ("42", "MountStart", 1_200_000_000),
            ("42", None, 1_500_000_000),
            ("42", None, 1_900_000_000),
        ]
        self.assertEqual(android_launch.mount_ms(marks, "42"), "300.0")

    def test_only_the_fully_drawn_process(self):
        # A line another process logged, such as the app stopped before.
        marks = [
            ("7", "MountStart", 1_000_000_000),
            ("42", "MountStart", 1_200_000_000),
            ("42", None, 1_500_000_000),
        ]
        self.assertEqual(android_launch.mount_ms(marks, "42"), "300.0")

    def test_only_the_launched_process(self):
        # Another process's whole mount, logged first, isn't the launch's.
        marks = [
            ("7", "MountStart", 1_000_000_000),
            ("7", None, 1_010_000_000),
            ("42", "MountStart", 1_200_000_000),
            ("42", None, 1_500_000_000),
        ]
        self.assertEqual(android_launch.mount_ms(marks, "42"), "300.0")

    def test_empty_without_the_launched_process(self):
        # dumpsys found no process to read (the app had gone).
        marks = [("42", "MountStart", 1_200_000_000), ("42", None, 1_500_000_000)]
        self.assertEqual(android_launch.mount_ms(marks, None), "")

    def test_other_marks_are_left_out(self):
        marks = [("42", "Other", 1_000_000_000), ("42", "MountStart", 1_200_000_000), ("42", None, 1_500_000_000)]
        self.assertEqual(android_launch.mount_ms(marks, "42"), "300.0")

    def test_empty_without_a_mount_start(self):
        # The Pokédex, or a shell from before the log lines.
        self.assertEqual(android_launch.mount_ms([("42", None, 1_500_000_000)], "42"), "")

    def test_empty_without_fully_drawn(self):
        self.assertEqual(android_launch.mount_ms([("42", "MountStart", 1_200_000_000)], "42"), "")

    def test_empty_when_drawn_before_the_start(self):
        marks = [("42", None, 1_000_000_000), ("42", "MountStart", 1_200_000_000)]
        self.assertEqual(android_launch.mount_ms(marks, "42"), "")


class LateMarkTest(unittest.TestCase):
    """The app's own fully drawn line, after the system's."""

    def watcher(self, *marks):
        watcher = android_launch.FullyDrawnWatcher.__new__(android_launch.FullyDrawnWatcher)
        watcher.condition = threading.Condition()
        watcher.marks = list(marks)
        return watcher

    def test_waits_for_a_started_screens_line(self):
        watcher = self.watcher(("42", "MountStart", 1_200_000_000))

        def arrive():
            with watcher.condition:
                watcher.marks.append(("42", None, 1_500_000_000))
                watcher.condition.notify_all()

        timer = threading.Timer(0.05, arrive)
        timer.start()
        self.assertEqual(watcher.mount_ms("42", (0, 0), time.monotonic() + 10), "300.0")
        timer.join()

    def test_gives_up_at_the_deadline(self):
        watcher = self.watcher(("42", "MountStart", 1_200_000_000))
        self.assertEqual(watcher.mount_ms("42", (0, 0), time.monotonic() + 0.05), "")

    def test_does_not_wait_for_a_screen_without_a_start(self):
        watcher = self.watcher(("42", None, 1_500_000_000))
        started = time.monotonic()
        self.assertEqual(watcher.mount_ms("42", (0, 0), started + 10), "")
        self.assertLess(time.monotonic() - started, 5)


class LaunchTest(unittest.TestCase):
    """How long launch() waits for an app that isn't fully drawn."""

    def waits_until(self, seconds, drawn_within):
        device = mock.Mock()
        device.shell.return_value = "Status: ok\nTotalTime: 230\nLaunchState: COLD\n"
        device.app_memory.return_value = None
        watcher = mock.Mock()
        watcher.mark.return_value = (0, 0)
        watcher.wait.return_value = None
        watcher.mount_ms.return_value = ""
        with mock.patch.object(android_launch.time, "monotonic", return_value=100.0), mock.patch.object(
            android_launch.time, "sleep"
        ):
            android_launch.launch(device, watcher, "app", "app/.Main", seconds, 6, lambda: None, "", drawn_within)
        return watcher.wait.call_args.args[2] - 100.0

    def test_ten_seconds_by_default(self):
        self.assertEqual(self.waits_until(10, 0), 10)

    def test_longer_for_a_screen_that_takes_longer(self):
        self.assertEqual(self.waits_until(10, 40), 40)


class StartsNewCsvTest(unittest.TestCase):
    def starts(self, text):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "tap.csv")
            if text is not None:
                with open(path, "w", newline="") as out:
                    out.write(text)
            return android_launch.starts_new_csv(path, ["app", "run"])

    def test_a_missing_or_empty_one_gets_a_header(self):
        self.assertTrue(self.starts(None))
        self.assertTrue(self.starts(""))

    def test_one_with_these_columns_goes_on(self):
        self.assertFalse(self.starts("app,run\r\nflutter,1\r\n"))

    def test_one_with_other_columns_is_refused(self):
        with self.assertRaisesRegex(SystemExit, "other columns"):
            self.starts("run,app\r\n1,flutter\r\n")


class RecordedLaunchesTest(unittest.TestCase):
    def test_the_launches_a_stopped_session_made(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "launch.csv")
            with open(path, "w") as out:
                out.write("timestamp,app,run\nt,angular-lynx,1\nt,flutter,1\nt,flutter,2\n")
            self.assertEqual(
                android_launch.recorded_launches(path), {("angular-lynx", 1), ("flutter", 1), ("flutter", 2)}
            )

    def after_dropping(self, text):
        """What drop_cut_row() leaves of a CSV with this text."""
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "launch.csv")
            with open(path, "w", newline="") as out:
                out.write(text)
            android_launch.drop_cut_row(path)
            with open(path, newline="") as rows:
                return rows.read()

    def test_a_row_cut_off_as_the_session_stopped_is_dropped(self):
        whole = ",".join(android_launch.FIELDS) + "\r\nt,Pixel 9,angular-lynx\r\n"
        self.assertEqual(self.after_dropping(whole + "t,Pixel 9,fl"), whole)
        self.assertEqual(self.after_dropping(whole), whole)

    def test_a_header_cut_off_is_dropped(self):
        header = ",".join(android_launch.FIELDS)
        for text in ("", header[:20], header, header + "\r"):
            self.assertEqual(self.after_dropping(text), "")

    def test_another_files_last_line_is_kept(self):
        # main() refuses the file after, and it's still whole.
        for text in ("a note", "name,value\r\nx,1", ",".join(android_launch.FIELDS[:-1]) + "\r\nt,1"):
            self.assertEqual(self.after_dropping(text), text)

    def test_no_row_to_drop_before_the_first_session(self):
        android_launch.drop_cut_row("/nonexistent/launch.csv")

    def test_none_before_the_first_session(self):
        self.assertEqual(android_launch.recorded_launches("/nonexistent/launch.csv"), set())


if __name__ == "__main__":
    unittest.main()
