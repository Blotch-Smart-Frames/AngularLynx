"""Tests for ios_mount.py's split of a Simulator session, which launches
both apps' screens of a kind in turn, into the per-screen CSVs that
track.py and summarize.py read, and for what it builds and launches: one
build of each app, each launch naming its screen. The workflow runs them
with track.py's (python3 -m unittest discover -s benchmarks/harness -p
'*_test.py')."""

import contextlib
import csv
import io
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ios_launch  # noqa: E402
import ios_mount  # noqa: E402

LABELS = {
    "angular-lynx:1500": ("angular-lynx", 1500),
    "react-lynx:1500": ("react-lynx", 1500),
    "angular-lynx:5000": ("angular-lynx", 5000),
    "react-lynx:5000": ("react-lynx", 5000),
}


def write(path, rows):
    with open(path, "w", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=ios_launch.FIELDS)
        writer.writeheader()
        writer.writerows(rows)


def read(path):
    with open(path, newline="") as file:
        return list(csv.DictReader(file))


def session(order):
    """A session's rows, one per (label, run) in order, each after the one
    before it, as ios_launch.py writes them."""
    rows, previous = [], ""
    for label, run in order:
        rows.append(
            {
                "app": label,
                "bundle_id": ios_mount.OURS if label.startswith("angular-lynx") else ios_mount.RIVAL,
                "run": str(run),
                "previous_app": previous,
                "fully_drawn_ms": "1800.0",
            }
        )
        previous = label
    return rows


class SplitSessionTest(unittest.TestCase):
    def test_splits_rows_by_screen_with_each_apps_name(self):
        apps = list(LABELS)
        # ios_launch.py's own order for four apps, two runs.
        order = [(label, run) for run in (1, 2) for label in ios_launch.run_order(apps, run)]
        with tempfile.TemporaryDirectory() as folder:
            combined = os.path.join(folder, "session.csv")
            write(combined, session(order))
            outs = {count: os.path.join(folder, f"mount-{count}.csv") for count in (1500, 5000)}
            ios_mount.split_session(combined, outs, LABELS)
            small, large = read(outs[1500]), read(outs[5000])
        self.assertEqual(len(small), 4)
        self.assertEqual(len(large), 4)
        self.assertEqual(
            sorted(row["app"] for row in small), ["angular-lynx", "angular-lynx", "react-lynx", "react-lynx"]
        )
        # The order was 1500 AL, 1500 RL, 5000 AL, 5000 RL, then reversed:
        # run 2's first launch is 5000 RL again, right after itself, which
        # summarize.py counts as following its own app.
        self.assertEqual(
            [row["previous_app"] for row in large if row["app"] == "react-lynx"], ["angular-lynx:5000", "react-lynx"]
        )
        # A launch after the same app's other screen followed another
        # process, so it keeps that build's label.
        self.assertEqual(
            [row["previous_app"] for row in small if row["app"] == "angular-lynx"], ["", "react-lynx:1500"]
        )
        self.assertEqual(small[0]["bundle_id"], "com.angularlynx.bench.angularlynx")

    def test_appends_to_the_days_csvs(self):
        with tempfile.TemporaryDirectory() as folder:
            combined = os.path.join(folder, "session.csv")
            write(combined, session([("angular-lynx:1500", 1), ("angular-lynx:5000", 1)]))
            outs = {count: os.path.join(folder, f"mount-{count}.csv") for count in (1500, 5000)}
            ios_mount.split_session(combined, outs, LABELS)
            ios_mount.split_session(combined, outs, LABELS)
            self.assertEqual(len(read(outs[1500])), 2)
            self.assertEqual(len(read(outs[5000])), 2)

    def test_refuses_a_csv_with_other_columns(self):
        with tempfile.TemporaryDirectory() as folder:
            combined = os.path.join(folder, "session.csv")
            write(combined, session([("angular-lynx:1500", 1)]))
            out = os.path.join(folder, "mount-1500.csv")
            with open(out, "w") as file:
                file.write("timestamp,app,fully_drawn_ms\n")
            with self.assertRaises(SystemExit):
                ios_mount.split_session(combined, {1500: out}, LABELS)

    def test_a_refusal_leaves_every_csv_as_it_was(self):
        with tempfile.TemporaryDirectory() as folder:
            combined = os.path.join(folder, "session.csv")
            write(combined, session([("angular-lynx:1500", 1), ("angular-lynx:5000", 1)]))
            good, bad = os.path.join(folder, "mount-1500.csv"), os.path.join(folder, "mount-5000.csv")
            with open(bad, "w") as file:
                file.write("timestamp,app,fully_drawn_ms\n")
            with self.assertRaises(SystemExit):
                ios_mount.split_session(combined, {1500: good, 5000: bad}, LABELS)
            self.assertFalse(os.path.exists(good))


class CheckOutsTest(unittest.TestCase):
    def test_takes_missing_empty_and_matching_csvs(self):
        with tempfile.TemporaryDirectory() as folder:
            empty, matching = os.path.join(folder, "empty.csv"), os.path.join(folder, "matching.csv")
            open(empty, "w").close()
            write(matching, [])
            ios_mount.check_outs([os.path.join(folder, "missing.csv"), empty, matching], ios_launch.FIELDS)

    def test_refuses_one_with_other_columns(self):
        with tempfile.TemporaryDirectory() as folder:
            out = os.path.join(folder, "mount-1500.csv")
            with open(out, "w") as file:
                file.write("timestamp,app,fully_drawn_ms\n")
            with self.assertRaises(SystemExit):
                ios_mount.check_outs([out], ios_launch.FIELDS)


class SplitOrKeepTest(unittest.TestCase):
    def test_keeps_the_sessions_rows_when_the_split_fails(self):
        with tempfile.TemporaryDirectory() as folder:
            combined = os.path.join(folder, "session.csv")
            write(combined, session([("angular-lynx:1500", 1)]))
            out = os.path.join(folder, "mount-1500.csv")
            with open(out, "w") as file:
                file.write("timestamp,app,fully_drawn_ms\n")
            keep = os.path.join(folder, "kept.csv")
            with self.assertRaises(SystemExit):
                ios_mount.split_or_keep(combined, {1500: out}, LABELS, keep)
            self.assertEqual(read(keep)[0]["app"], "angular-lynx:1500")

    def test_a_second_failure_keeps_the_first_ones_rows(self):
        with tempfile.TemporaryDirectory() as folder:
            out = os.path.join(folder, "mount-1500.csv")
            with open(out, "w") as file:
                file.write("timestamp,app,fully_drawn_ms\n")
            keep = os.path.join(folder, "kept.csv")
            for run in (1, 2):
                combined = os.path.join(folder, f"session-{run}.csv")
                write(combined, session([("angular-lynx:1500", run)]))
                with self.assertRaises(SystemExit):
                    ios_mount.split_or_keep(combined, {1500: out}, LABELS, keep)
            self.assertEqual(read(keep)[0]["run"], "1")
            self.assertEqual(read(os.path.join(folder, "kept-2.csv"))[0]["run"], "2")

    def test_keeps_nothing_when_it_splits(self):
        with tempfile.TemporaryDirectory() as folder:
            combined = os.path.join(folder, "session.csv")
            write(combined, session([("angular-lynx:1500", 1)]))
            keep = os.path.join(folder, "kept.csv")
            ios_mount.split_or_keep(combined, {1500: os.path.join(folder, "mount-1500.csv")}, LABELS, keep)
            self.assertFalse(os.path.exists(keep))


class SessionAppsTest(unittest.TestCase):
    def test_one_build_of_each_app_on_each_screen(self):
        apps = ios_mount.session_apps("react-native", "view", [1500, 15000], label=True)
        self.assertEqual(
            apps,
            [
                ("angular-lynx:1500", ios_mount.OURS, "mount?kind=view&count=1500"),
                ("react-native:1500", ios_mount.RIVAL, "mount?kind=view&count=1500"),
                ("angular-lynx:15000", ios_mount.OURS, "mount?kind=view&count=15000"),
                ("react-native:15000", ios_mount.RIVAL, "mount?kind=view&count=15000"),
            ],
        )

    def test_a_phones_session_names_the_apps(self):
        apps = ios_mount.session_apps("react-lynx", "text", [5000], label=False)
        self.assertEqual(
            apps,
            [
                ("angular-lynx", ios_mount.OURS, "mount?kind=text&count=5000"),
                ("react-lynx", ios_mount.RIVAL, "mount?kind=text&count=5000"),
            ],
        )


def run_main(argv):
    """Runs ios_mount.py's main() with argv, its results in a temporary
    folder and every command it runs recorded rather than run: the builds
    print an .app's path, and the launches write nothing."""
    commands = []

    def run(command, **_):
        commands.append(command)
        return mock.Mock(stdout="/tmp/Built.app\n")

    with tempfile.TemporaryDirectory() as folder:
        here = os.path.join(folder, "harness")
        with mock.patch.object(sys, "argv", ["ios_mount.py", *argv]), mock.patch.object(ios_mount, "HERE", here):
            with mock.patch.object(ios_mount.subprocess, "run", side_effect=run):
                with contextlib.redirect_stdout(io.StringIO()):
                    ios_mount.main()
    return commands


def builds(commands):
    return [c for c in commands if c[:2] == ["sh", c[1]] and c[1].endswith("build_ios_app.sh")]


def launches(commands):
    return [c for c in commands if len(c) > 2 and c[2].endswith("ios_launch.py")]


def option(command, name):
    return [command[i + 1] for i, arg in enumerate(command) if arg == name]


class MainTest(unittest.TestCase):
    def test_builds_each_app_once_with_no_screen(self):
        commands = run_main(["--simulator", "--device", "SIM", "--rival", "react-native", "--runs", "2"])
        self.assertEqual(
            [c[2:] for c in builds(commands)],
            [["--simulator", "angular-lynx", ios_mount.OURS], ["--simulator", "react-native", ios_mount.RIVAL]],
        )
        installs = [c for c in commands if c[:3] == ["xcrun", "simctl", "install"]]
        self.assertEqual(len(installs), 2)

    def test_installed_builds_nothing(self):
        commands = run_main(["--simulator", "--device", "SIM", "--rival", "react-lynx", "--installed"])
        self.assertEqual(builds(commands), [])
        self.assertEqual([c for c in commands if "install" in c], [])
        self.assertEqual(len(launches(commands)), 3)

    def test_a_simulator_session_launches_a_kinds_screens_by_name(self):
        commands = run_main(
            ["--simulator", "--device", "SIM", "--rival", "react-native", "--installed", "--screens",
             "view:1500,view:15000,text:1500"]
        )
        view, text = launches(commands)
        self.assertEqual(
            option(view, "--app"),
            [
                f"angular-lynx:1500={ios_mount.OURS}",
                f"react-native:1500={ios_mount.RIVAL}",
                f"angular-lynx:15000={ios_mount.OURS}",
                f"react-native:15000={ios_mount.RIVAL}",
            ],
        )
        self.assertEqual(
            option(view, "--screen"),
            [
                "angular-lynx:1500=mount?kind=view&count=1500",
                "react-native:1500=mount?kind=view&count=1500",
                "angular-lynx:15000=mount?kind=view&count=15000",
                "react-native:15000=mount?kind=view&count=15000",
            ],
        )
        self.assertIn("--simulator", view)
        self.assertEqual(
            option(text, "--screen"),
            ["angular-lynx:1500=mount?kind=text&count=1500", "react-native:1500=mount?kind=text&count=1500"],
        )

    def test_a_phone_session_per_screen_into_its_csv(self):
        commands = run_main(["--device", "PHONE", "--rival", "react-lynx", "--screens", "image:5000,view:1500"])
        self.assertEqual(
            [c[2:] for c in builds(commands)],
            [["angular-lynx", ios_mount.OURS], ["react-lynx", ios_mount.RIVAL]],
        )
        image, view = launches(commands)
        self.assertEqual(option(image, "--app"), [f"angular-lynx={ios_mount.OURS}", f"react-lynx={ios_mount.RIVAL}"])
        self.assertEqual(
            option(image, "--screen"),
            ["angular-lynx=mount?kind=image&count=5000", "react-lynx=mount?kind=image&count=5000"],
        )
        self.assertIn("--light", image)
        self.assertTrue(option(image, "--out")[0].endswith("-image-5000-react-lynx.csv"))
        self.assertTrue(option(view, "--out")[0].endswith("-view-1500-react-lynx.csv"))


if __name__ == "__main__":
    unittest.main()
