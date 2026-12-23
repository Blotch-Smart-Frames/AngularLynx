#!/usr/bin/env python3
"""Tests for summarize.py: which scroll runs it tables together.

    python3 -m unittest discover -s benchmarks/harness -p '*_test.py'
"""

import contextlib
import csv
import io
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import summarize  # noqa: E402


def swipe(cpu_ms, **columns):
    """One swipe's row, as ios_scroll.py writes it."""
    return {"timestamp": "t", "app": "angular-lynx", "run": "1", "swipe": "1", "scroll_ms": "2500.0", "cpu_ms": cpu_ms, **columns}


class ScrollTablesTest(unittest.TestCase):
    def summarize(self, *files):
        """What main() prints for one CSV per list of rows."""
        with tempfile.TemporaryDirectory() as folder:
            paths = []
            for i, rows in enumerate(files):
                paths.append(os.path.join(folder, f"scroll-{i}.csv"))
                with open(paths[-1], "w", newline="") as file:
                    writer = csv.DictWriter(file, fieldnames=list(rows[0]))
                    writer.writeheader()
                    writer.writerows(rows)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                summarize.main(paths)
            return out.getvalue()

    def test_runs_without_what_they_swiped_get_a_table_of_their_own(self):
        # Pooled, the two would give a CPU median of neither method (#1644).
        out = self.summarize([swipe("400.0")], [swipe("300.0", swiped="screen")])
        screen, app = out.split(summarize.UNTAGGED)
        self.assertIn(summarize.SCROLLING, screen)
        self.assertIn("300.0 / 300.0", screen)
        self.assertNotIn("400.0", screen)
        self.assertIn("400.0 / 400.0", app)
        self.assertNotIn("300.0", app)

    def test_a_table_of_old_runs_says_so_alone(self):
        self.assertIn(summarize.UNTAGGED, self.summarize([swipe("400.0")]))
        # A busy screen's runs swiped the screen before the column said so
        # (#1639), so the title can't say the app was swiped.
        self.assertNotIn("the app swiped", summarize.UNTAGGED)

    def test_new_runs_and_androids_need_no_title(self):
        self.assertNotIn("Scrolling", self.summarize([swipe("300.0", swiped="screen")]))
        android = swipe("")
        del android["cpu_ms"]
        self.assertNotIn("Scrolling", self.summarize([android]))

    def test_each_busy_screen_gets_a_table_with_its_blank_time(self):
        def busy(screen, blank_ms, number):
            blank = {"blank_ms": blank_ms, "blank_max_pct": f"{float(blank_ms) / 10}", "first_row_ms": "250.0"}
            return swipe("300.0", swiped="screen", screen=screen, **blank) | {"swipe": number}

        out = self.summarize(
            [busy("pokedex", "0.0", "1")],
            [busy("pokedex?busy=100", "100.0", "1"), busy("pokedex?busy=100", "200.0", "2")],
        )
        idle, loaded = out.split("Scrolling, pokedex?busy=100")
        self.assertIn("Scrolling, pokedex", idle)
        self.assertIn("| angular-lynx | 1 | 0.0 / 0.0 | 0.0 / 0.0 | 250.0 / 250.0 |", idle)
        # The mean time and the most at once of the launch's swipes, as the
        # website charts them.
        self.assertIn("| angular-lynx | 1 | 150.0 / 150.0 | 20.0 / 20.0 | 250.0 / 250.0 |", loaded)

    def test_a_csv_of_two_screens_makes_two_tables(self):
        out = self.summarize([
            swipe("300.0", swiped="screen", screen="pokedex"),
            swipe("900.0", swiped="screen", screen="pokedex?busy=100") | {"app": "react-lynx"},
        ])
        idle, busy = out.split("Scrolling, pokedex?busy=100")
        self.assertNotIn("react-lynx", idle)
        self.assertNotIn("angular-lynx", busy)

    def test_a_screens_old_runs_stay_out_of_its_new_ones(self):
        out = self.summarize([swipe("400.0", screen="pokedex")], [swipe("300.0", swiped="screen", screen="pokedex")])
        self.assertIn("300.0 / 300.0", out)
        self.assertIn("400.0 / 400.0", out)
        self.assertIn("Scrolling, pokedex, without a swiped column", out)

    def test_a_launch_in_two_rivals_csvs_counts_once(self):
        ours = swipe("300.0", swiped="screen")
        out = self.summarize([ours, {**ours, "app": "react-lynx"}], [ours, {**ours, "app": "flutter"}])
        self.assertIn("| angular-lynx | 1 |", out)

    def test_a_plain_scroll_table_has_no_blank_columns(self):
        self.assertNotIn("blank_ms", self.summarize([swipe("300.0", swiped="screen")]))


if __name__ == "__main__":
    unittest.main()
