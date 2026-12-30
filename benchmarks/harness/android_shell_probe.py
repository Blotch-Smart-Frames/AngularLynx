#!/usr/bin/env python3
"""Puts the benchmark's probes (probe/BenchProbe.java, and probe/TapProbe.java
for the tap benchmarks) into a Lynx app's generated Android project, for
build_android_app.sh.

    python3 android_shell_probe.py <project dir>

The other apps' projects are ours, so they compile the probes through a link
or a copy of their own. The Lynx apps' shell is generated from packages/native
on every build, so they go into the project afterwards, before Gradle
builds it, as build_ios_app.sh copies BenchProbe.m into App/. Three changes:

- the probes' sources, in their own package;
- a <provider> for each, in a manifest of the release build type's own (Gradle
  merges it into the app's), so the shell's manifest stays as generated;
- the launch's screen in the shell's global props as `benchScreen`, which
  the Lynx apps read as they start (iOS's probe adds it as the shell sends
  them; Java has no such hook, so it's one more line in MainActivity.kt).

Running it again changes nothing, as the builder reuses a project whose inputs
haven't changed. It fails if MainActivity.kt no longer has the line it goes
after, rather than build an app that ignores the screen it's asked for.
"""

import os
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PROBES = ("BenchProbe", "TapProbe")
MAIN_ACTIVITY = "app/src/main/java/dev/angularlynx/shell/MainActivity.kt"
# The last of globalProps()'s entries.
ANCHOR = '        initialURL?.let { props["initialURL"] = it }\n'
SCREEN = (
    "        com.angularlynx.bench.BenchProbe.screen().let "
    '{ if (it.isNotEmpty()) props["benchScreen"] = it }\n'
)
MANIFEST = """<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application>
        <provider
            android:name="com.angularlynx.bench.BenchProbe"
            android:authorities="${applicationId}.benchprobe"
            android:exported="false" />
        <provider
            android:name="com.angularlynx.bench.TapProbe"
            android:authorities="${applicationId}.tapprobe"
            android:exported="false" />
    </application>
</manifest>
"""


def with_screen(source):
    """MainActivity.kt with the launch's screen in its global props."""
    if SCREEN in source:
        return source
    if source.count(ANCHOR) != 1:
        raise SystemExit(f"{MAIN_ACTIVITY} has no single line {ANCHOR.strip()!r} to add benchScreen after")
    return source.replace(ANCHOR, ANCHOR + SCREEN)


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as file:
        file.write(text)


def add_probe(project):
    activity = os.path.join(project, MAIN_ACTIVITY)
    with open(activity) as file:
        source = file.read()
    changed = with_screen(source)
    # Only when it changes, so Gradle needn't compile the shell again.
    if changed != source:
        write(activity, changed)
    package = os.path.join(project, "app/src/main/java/com/angularlynx/bench")
    os.makedirs(package, exist_ok=True)
    for probe in PROBES:
        shutil.copyfile(os.path.join(HERE, "probe", f"{probe}.java"), os.path.join(package, f"{probe}.java"))
    write(os.path.join(project, "app/src/release/AndroidManifest.xml"), MANIFEST)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    add_probe(sys.argv[1])
