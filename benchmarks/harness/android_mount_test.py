"""Tests for how android_mount.py works out each cost per element
(python3 -m unittest discover -s benchmarks/harness -p '*_test.py')."""

import csv
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import android_launch  # noqa: E402
import android_mount  # noqa: E402


def rows(app, *mounts):
    return [{"app": app, "mount_ms": mount} for mount in mounts]


class CostsTest(unittest.TestCase):
    def test_from_each_screens_fastest_mount(self):
        screens = {
            ("view", 1500): rows("angular-lynx", "120.0", "100.0") + rows("react-lynx", "60.0", "50.0"),
            ("view", 5000): rows("angular-lynx", "310.0", "380.0") + rows("react-lynx", "155.0", "190.0"),
        }
        costs = android_mount.costs(screens, ("angular-lynx", "react-lynx"))
        # (310 - 100) ms / 3,500 elements, and (155 - 50) / 3,500.
        self.assertAlmostEqual(costs[("view", "angular-lynx")], 60.0)
        self.assertAlmostEqual(costs[("view", "react-lynx")], 30.0)

    def test_none_without_mounts(self):
        # A CSV from a shell before the log lines: every mount_ms is empty.
        screens = {
            ("text", 1500): rows("angular-lynx", "") + rows("react-lynx", "50.0"),
            ("text", 5000): rows("angular-lynx", "") + rows("react-lynx", "155.0"),
        }
        costs = android_mount.costs(screens, ("angular-lynx", "react-lynx"))
        self.assertIsNone(costs[("text", "angular-lynx")])
        self.assertAlmostEqual(costs[("text", "react-lynx")], 30.0)

    def test_a_kind_with_one_screen_has_no_cost(self):
        screens = {("image", 1500): rows("angular-lynx", "100.0")}
        self.assertEqual(android_mount.costs(screens, ("angular-lynx",)), {})


class SessionTest(unittest.TestCase):
    def test_every_app_on_every_count_from_one_build(self):
        apps, screens, labels = android_mount.session_apps(["react-lynx", "flutter"], "view", [1500, 5000])
        self.assertEqual(
            apps,
            [
                ("angular-lynx:1500", "com.angularlynx.bench.angularlynx"),
                ("react-lynx:1500", "com.angularlynx.bench.reactlynx"),
                ("flutter:1500", "com.angularlynx.bench.flutter"),
                ("angular-lynx:5000", "com.angularlynx.bench.angularlynx"),
                ("react-lynx:5000", "com.angularlynx.bench.reactlynx"),
                ("flutter:5000", "com.angularlynx.bench.flutter"),
            ],
        )
        self.assertEqual(screens["flutter:5000"], "mount?kind=view&count=5000")
        self.assertEqual(labels["react-lynx:5000"], ("react-lynx", 5000))

    def test_no_app_is_launched_twice_in_a_row(self):
        # Its files would still be in memory, where the others' may not be.
        apps, _, labels = android_mount.session_apps(["react-lynx", "flutter"], "view", [1500, 5000])
        launches = [labels[label][0] for run in range(1, 11) for label, _ in android_launch.run_order(apps, run)]
        within = [(a, b) for i, (a, b) in enumerate(zip(launches, launches[1:]), start=1) if i % len(apps)]
        self.assertFalse([pair for pair in within if pair[0] == pair[1]])

    def test_every_app_has_an_id_of_its_own(self):
        self.assertEqual(len(set(android_mount.APP_IDS.values())), len(android_mount.APP_IDS))
        folder = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "apps")
        self.assertEqual([app for app in android_mount.APP_IDS if not os.path.isdir(os.path.join(folder, app))], [])

    def test_the_defaults_have_15000_elements_on_the_emulator_and_5000_on_a_phone(self):
        self.assertEqual(sorted({count for _, count in android_mount.EMULATOR_SCREENS}), [1500, 15000])
        self.assertEqual(sorted({count for _, count in android_mount.PHONE_SCREENS}), [1500, 5000])

    def test_a_session_splits_into_csvs_costs_reads(self):
        # android_launch.py's columns and order for a kind's four labels,
        # two runs, split as main() does, and read back as its costs.
        apps, _, labels = android_mount.session_apps(["react-lynx"], "view", [1500, 15000])
        mounts = {"angular-lynx:1500": 100.0, "react-lynx:1500": 50.0, "angular-lynx:15000": 910.0, "react-lynx:15000": 455.0}
        session, previous = [], ""
        for run in (1, 2):
            for label, app_id in android_launch.run_order(apps, run):
                # The second run is 10 ms slower: only the fastest counts.
                session.append(
                    {"app": label, "package": app_id, "run": str(run), "previous_app": previous, "mount_ms": f"{mounts[label] + (run - 1) * 10:.1f}"}
                )
                previous = label
        with tempfile.TemporaryDirectory() as folder:
            combined = os.path.join(folder, "session.csv")
            with open(combined, "w", newline="") as file:
                writer = csv.DictWriter(file, fieldnames=android_launch.FIELDS)
                writer.writeheader()
                writer.writerows(session)
            outs = {count: os.path.join(folder, f"mount-{count}.csv") for count in (1500, 15000)}
            android_mount.split_session(combined, outs, labels)
            screens = {}
            for count, out in outs.items():
                with open(out, newline="") as file:
                    screens[("view", count)] = list(csv.DictReader(file))
        self.assertEqual({row["app"] for row in screens[("view", 15000)]}, {"angular-lynx", "react-lynx"})
        costs = android_mount.costs(screens, ("angular-lynx", "react-lynx"))
        # (910 - 100) ms / 13,500 elements, and (455 - 50) / 13,500.
        self.assertAlmostEqual(costs[("view", "angular-lynx")], 60.0)
        self.assertAlmostEqual(costs[("view", "react-lynx")], 30.0)


if __name__ == "__main__":
    unittest.main()
