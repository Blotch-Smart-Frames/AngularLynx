"""Tests for the screens ios_tap_session.py builds each app with, for each
benchmark and handler (python3 -m unittest discover -s benchmarks/harness -p
'*_test.py')."""

import contextlib
import io
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ios_tap_session  # noqa: E402


class RivalScreenTest(unittest.TestCase):
    def test_the_default_handlers_build_the_benchmarks_screen(self):
        for bench, screen in ios_tap_session.BENCHES.items():
            self.assertEqual(ios_tap_session.rival_screen(screen, "default"), screen, bench)

    def test_main_thread_handlers_build_each_screen_with_them(self):
        self.assertEqual(ios_tap_session.rival_screen("tap", "main-thread"), "tap?handler=main-thread")
        self.assertEqual(ios_tap_session.rival_screen("busy", "main-thread"), "busy?handler=main-thread")

    def test_the_first_tap_builds_the_pokedex_with_them(self):
        # ReactLynx's Pokédex, with a main-thread heart (issue #1437).
        self.assertEqual(ios_tap_session.rival_screen("", "main-thread"), "?handler=main-thread")


def run_session(argv):
    """ios_tap_session.py's main() with argv, recording every command it runs
    rather than running it: each build prints its app's .app."""
    commands = []

    def run(command, **_):
        commands.append(command)
        return mock.Mock(stdout=f"/builds/{command[2]}-{command[4] or 'pokedex'}.app\n")

    with tempfile.TemporaryDirectory() as folder:
        with mock.patch.object(sys, "argv", ["ios_tap_session.py", *argv]):
            with mock.patch.object(ios_tap_session, "HERE", folder):
                with mock.patch.object(ios_tap_session.subprocess, "run", side_effect=run):
                    with contextlib.redirect_stdout(io.StringIO()):
                        ios_tap_session.main()
    return commands


class SessionTest(unittest.TestCase):
    def test_main_thread_handlers_run_the_first_tap(self):
        commands = run_session(["--device", "PHONE", "--rival", "react-lynx", "--handler", "main-thread",
                                "--benches", "tap,first-tap"])
        builds = [c[2:] for c in commands if c[0] == "sh"]
        self.assertEqual(builds, [
            ["angular-lynx", ios_tap_session.OURS, "tap"],
            ["react-lynx", ios_tap_session.RIVAL, "tap?handler=main-thread"],
            ["angular-lynx", ios_tap_session.OURS, ""],
            ["react-lynx", ios_tap_session.RIVAL, "?handler=main-thread"],
        ])
        taps = [c for c in commands if c[0] != "sh"]
        self.assertEqual([c[c.index("--bench") + 1] for c in taps], ["tap", "first-tap"])
        first_tap = taps[1]
        self.assertIn(f"angular-lynx={ios_tap_session.OURS}=/builds/angular-lynx-pokedex.app", first_tap)
        self.assertIn(
            f"react-lynx-main-thread={ios_tap_session.RIVAL}=/builds/react-lynx-?handler=main-thread.app", first_tap)
        self.assertTrue(first_tap[first_tap.index("--out") + 1].endswith("-react-lynx-main-thread.csv"))

    def test_the_default_handlers_build_the_pokedex_as_it_ships(self):
        commands = run_session(["--device", "PHONE", "--rival", "react-lynx", "--benches", "first-tap"])
        builds = [c[2:] for c in commands if c[0] == "sh"]
        self.assertEqual(builds, [["angular-lynx", ios_tap_session.OURS, ""], ["react-lynx", ios_tap_session.RIVAL, ""]])


if __name__ == "__main__":
    unittest.main()
