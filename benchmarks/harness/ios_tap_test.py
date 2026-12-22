"""Tests for the screens the tap harnesses launch each app on: one build of
each app, each launch naming its benchmark's screen (BENCH_SCREEN), so
ios_tap_session.py builds each app once (python3 -m unittest discover -s
benchmarks/harness -p '*_test.py')."""

import contextlib
import io
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ios_tap  # noqa: E402
import ios_tap_session  # noqa: E402

APPS = [("angular-lynx", "com.angularlynx.bench.angularlynx"), ("react-lynx", "com.angularlynx.bench.rival")]


class LaunchEnvsTest(unittest.TestCase):
    def test_each_app_on_the_benchmarks_screen_with_its_probe(self):
        for bench in ("tap", "update", "busy"):
            envs = ios_tap.launch_envs(bench, APPS, None)
            self.assertEqual(envs["angular-lynx"], {"BENCH_PROBE": "1", "BENCH_SCREEN": bench})
            self.assertEqual(envs["react-lynx"], {"BENCH_PROBE": "1", "BENCH_SCREEN": bench})

    def test_the_first_tap_names_no_screen(self):
        # The Pokédex, which a launch that names none opens on.
        envs = ios_tap.launch_envs("first-tap", APPS, None)
        self.assertEqual(envs, {"angular-lynx": {"BENCH_PROBE": "1"}, "react-lynx": {"BENCH_PROBE": "1"}})

    def test_an_apps_screen_overrides_the_benchmarks(self):
        envs = ios_tap.launch_envs("tap", APPS, ["react-lynx=tap?handler=main-thread"])
        self.assertEqual(envs["angular-lynx"]["BENCH_SCREEN"], "tap")
        self.assertEqual(envs["react-lynx"]["BENCH_SCREEN"], "tap?handler=main-thread")

    def test_the_first_tap_can_name_a_pokedex_with_other_handlers(self):
        # ReactLynx's Pokédex with a main-thread heart: a screen with no name.
        envs = ios_tap.launch_envs("first-tap", APPS, ["react-lynx=?handler=main-thread"])
        self.assertEqual(envs["angular-lynx"], {"BENCH_PROBE": "1"})
        self.assertEqual(envs["react-lynx"], {"BENCH_PROBE": "1", "BENCH_SCREEN": "?handler=main-thread"})

    def test_the_first_tap_has_the_probe_tap_the_heart(self):
        # The probe taps, from the app's first window (BenchProbe.m's "Tap"),
        # beside the app's own screen.
        env = ios_tap.first_tap_env({"BENCH_PROBE": "1", "BENCH_SCREEN": "?handler=main-thread"}, "0.9,0.18", 60, 0.05)
        self.assertEqual(env, {
            "BENCH_PROBE": "1",
            "BENCH_SCREEN": "?handler=main-thread",
            "BENCH_TAP": "0.9,0.18",
            "BENCH_TAP_COUNT": 60,
            "BENCH_TAP_INTERVAL": 0.05,
        })
        command = ios_tap.record_command("UDID", "com.angularlynx.bench.rival", "run.trace", 10, env)
        self.assertIn("BENCH_TAP=0.9,0.18", command)
        self.assertIn("BENCH_TAP_INTERVAL=0.05", command)

    def test_the_recording_launches_the_app_with_them(self):
        command = ios_tap.record_command(
            "UDID", "com.angularlynx.bench.rival", "run.trace", 20, {"BENCH_PROBE": "1", "BENCH_SCREEN": "busy"}
        )
        self.assertEqual(
            command[command.index("--no-prompt") + 1 :],
            ["--env", "BENCH_PROBE=1", "--env", "BENCH_SCREEN=busy", "--launch", "--", "com.angularlynx.bench.rival"],
        )


def touch(phase, now):
    return {"name": "Touch", "phase": phase, "now": now, "hid": now, "time": int(now * 1e9)}


def commit(at):
    return {"name": "Commit", "commit": at, "first": at, "last": at, "changes": 1, "time": int(at * 1e9)}


def frame(commit_at, target):
    return {"name": "Frame", "commit": commit_at, "target": target, "changes": 1, "time": int(target * 1e9)}


class MeasureFirstTapTest(unittest.TestCase):
    def measure(self, events):
        # The trace's clock is the app's, from a process started at 1 s, fully
        # drawn at 1.3 s.
        with mock.patch.object(ios_tap, "probe_events", return_value=(int(1e9), int(1.3e9), events, "Nominal")):
            return ios_tap.measure_first_tap("run.trace")

    def test_the_first_change_after_a_touch_and_the_taps_before_it(self):
        row = self.measure([
            touch("down", 1.25), touch("up", 1.275),
            touch("down", 1.30), touch("up", 1.325),
            commit(1.33), frame(1.33, 1.34),
        ])
        self.assertEqual(row["first_touch_ms"], "275.0")
        self.assertEqual(row["first_change_ms"], "340.0")
        self.assertEqual(row["taps_before"], 1)
        self.assertEqual(row["tap_to_frame_ms"], "15.0")

    def test_a_launch_no_touch_reached_is_an_error_not_unanswered(self):
        # An app built before the probe's taps still marks its own changes:
        # without a touch, the launch wasn't measured at all.
        with self.assertRaisesRegex(RuntimeError, "no touch reached the app"):
            self.measure([commit(1.3), frame(1.3, 1.31)])


class PlanTest(unittest.TestCase):
    def test_every_benchmark_with_the_default_handlers(self):
        runs = ios_tap_session.plan(["tap", "update", "busy", "first-tap"], "default")
        self.assertEqual(runs, [("tap", None), ("update", None), ("busy", None), ("first-tap", None)])

    def test_main_thread_handlers_open_every_screen_with_them(self):
        # The first tap too: ReactLynx's Pokédex with a main-thread heart
        # (issue #1437).
        runs = ios_tap_session.plan(["tap", "busy", "first-tap"], "main-thread")
        self.assertEqual(
            runs,
            [("tap", "tap?handler=main-thread"), ("busy", "busy?handler=main-thread"),
             ("first-tap", "?handler=main-thread")],
        )


def run_session(argv):
    """ios_tap_session.py's main() with argv, recording every command it
    runs rather than running it: each build prints its app's .app."""
    commands = []

    def run(command, **_):
        commands.append(command)
        return mock.Mock(stdout=f"/builds/{command[2]}.app\n")

    with tempfile.TemporaryDirectory() as folder:
        with mock.patch.object(sys, "argv", ["ios_tap_session.py", *argv]):
            with mock.patch.object(ios_tap_session, "HERE", folder):
                with mock.patch.object(ios_tap_session.subprocess, "run", side_effect=run):
                    with contextlib.redirect_stdout(io.StringIO()):
                        ios_tap_session.main()
    return commands


class SessionTest(unittest.TestCase):
    def test_builds_each_app_once_for_every_benchmark(self):
        commands = run_session(["--device", "PHONE", "--rival", "react-lynx", "--runs", "3"])
        builds = [c for c in commands if c[0] == "sh"]
        self.assertEqual(
            [c[2:] for c in builds],
            [["angular-lynx", ios_tap_session.OURS], ["react-lynx", ios_tap_session.RIVAL]],
        )
        taps = [c for c in commands if c[0] != "sh"]
        self.assertEqual([c[c.index("--bench") + 1] for c in taps], ["tap", "update", "busy", "first-tap"])
        for command in taps:
            self.assertIn(f"angular-lynx={ios_tap_session.OURS}=/builds/angular-lynx.app", command)
            self.assertIn(f"react-lynx={ios_tap_session.RIVAL}=/builds/react-lynx.app", command)
            self.assertNotIn("--screen", command)

    def test_main_thread_handlers_name_the_rivals_screen(self):
        commands = run_session(["--device", "PHONE", "--rival", "react-lynx", "--handler", "main-thread"])
        taps = [c for c in commands if c[0] != "sh"]
        self.assertEqual(
            [c[c.index("--screen") + 1] for c in taps],
            [
                "react-lynx-main-thread=tap?handler=main-thread",
                "react-lynx-main-thread=update?handler=main-thread",
                "react-lynx-main-thread=busy?handler=main-thread",
                "react-lynx-main-thread=?handler=main-thread",
            ],
        )
        self.assertTrue(all(c[c.index("--out") + 1].endswith("-react-lynx-main-thread.csv") for c in taps))

    def test_other_handlers_are_only_built_for_react_lynx(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            run_session(["--device", "PHONE", "--rival", "react-native", "--handler", "main-thread"])

    def test_main_thread_handlers_run_the_first_tap(self):
        commands = run_session(["--device", "PHONE", "--rival", "react-lynx", "--handler", "main-thread",
                                "--benches", "first-tap"])
        builds = [c[2:] for c in commands if c[0] == "sh"]
        self.assertEqual(builds, [["angular-lynx", ios_tap_session.OURS], ["react-lynx", ios_tap_session.RIVAL]])
        (tap,) = [c for c in commands if c[0] != "sh"]
        self.assertEqual(tap[tap.index("--bench") + 1], "first-tap")
        self.assertEqual(tap[tap.index("--screen") + 1], "react-lynx-main-thread=?handler=main-thread")
        self.assertTrue(tap[tap.index("--out") + 1].endswith("-react-lynx-main-thread.csv"))


if __name__ == "__main__":
    unittest.main()
