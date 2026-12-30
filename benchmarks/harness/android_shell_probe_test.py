"""Tests for how android_shell_probe.py adds the probe to a Lynx app's
generated project (python3 -m unittest discover -s benchmarks/harness -p
'*_test.py')."""

import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import android_shell_probe as shell_probe  # noqa: E402

TEMPLATE = os.path.join(HERE, "..", "..", "packages", "native", "templates", "android")


def read(*path):
    with open(os.path.join(*path)) as file:
        return file.read()


class ShellProbeTest(unittest.TestCase):
    def test_the_shells_template_still_has_the_line_it_goes_after(self):
        # The template changes without the benchmarks: this says so in CI,
        # rather than a build failing before a session on a phone.
        changed = shell_probe.with_screen(read(TEMPLATE, shell_probe.MAIN_ACTIVITY))
        self.assertEqual(changed.count(shell_probe.SCREEN), 1)

    def test_again_changes_nothing(self):
        once = shell_probe.with_screen("fun globalProps() {\n" + shell_probe.ANCHOR + "}\n")
        self.assertEqual(shell_probe.with_screen(once), once)

    def test_refuses_a_shell_without_the_line(self):
        with self.assertRaises(SystemExit):
            shell_probe.with_screen("fun globalProps() {}\n")

    def test_the_project_gets_each_probe_and_its_provider(self):
        with tempfile.TemporaryDirectory() as project:
            shell_probe.write(os.path.join(project, shell_probe.MAIN_ACTIVITY), shell_probe.ANCHOR)
            shell_probe.add_probe(project)
            self.assertIn(shell_probe.SCREEN, read(project, shell_probe.MAIN_ACTIVITY))
            manifest = read(project, "app/src/release/AndroidManifest.xml")
            for probe in ("BenchProbe", "TapProbe"):
                self.assertEqual(
                    read(project, f"app/src/main/java/com/angularlynx/bench/{probe}.java"),
                    read(HERE, "probe", f"{probe}.java"),
                )
                self.assertIn(f"com.angularlynx.bench.{probe}", manifest)


if __name__ == "__main__":
    unittest.main()
