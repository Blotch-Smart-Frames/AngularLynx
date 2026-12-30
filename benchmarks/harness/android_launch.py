#!/usr/bin/env python3
"""Launches benchmark apps on an Android emulator (or a phone) with adb, one
launch at a time, and appends what each launch measured to a CSV.

    python3 android_launch.py --device emulator-5554 --runs 20 \\
        --app angular-lynx=com.angularlynx.bench.angularlynx \\
        --app react-lynx=com.angularlynx.bench.reactlynx \\
        --out ../results/android-emulator/launch-<date>-react-lynx.csv

Each launch is `am start -S -W`: the app's process is stopped first, so
every launch starts a new process with the system's file caches warm (what
Android calls a cold launch, and what iOS calls a warm one). From each:

- first_frame_ms: `am start -W`'s TotalTime, from the launch starting to the
  activity's first frame. The shells keep their splash screen up until the
  app's first screen is ready, so it's the first frame the app draws.
- fully_drawn_ms: the system's `Fully drawn <package>/<activity>: +<time>`
  log line, which the shells print through Activity.reportFullyDrawn() when
  the app's first screen is complete (AngularLynx's reportFullyDrawn(), and
  the ReactLynx app's call to the same shell module), timed from the same
  start as TotalTime. Android reports a call made before the first frame at
  the first frame's time, so the two are equal when the app's screen was
  complete before its first frame: the screen can't be seen any sooner.
- mount_ms: from the app's `MountStart` mark to its call to report the
  screen fully drawn, on a mount screen: how long the screen took to build,
  without the launch before it, as ios_launch.py's mount_ms. The shells log
  both (ShellModule.kt's markEvent and reportFullyDrawn) with the
  device's monotonic clock in the message, since the system's `Fully drawn`
  line gives a time from the launch's start, on no clock a mark shares. It
  ends at the call, as the iOS signpost does, not at the frame that shows
  it. Only the launched app's own lines count, by the process ID
  `dumpsys meminfo` gives with its memory. Empty for a screen without the
  mark (the Pokédex), or an app whose shell is from before the log lines.
- memory_mb / rss_mb: `dumpsys meminfo`'s TOTAL PSS and TOTAL RSS for the
  app's process, read --memory-after seconds after the launch (6 by
  default), a few seconds after it's drawn. PSS divides each shared page
  among the processes that map it, which is how Android ranks apps' memory.
  An app that draws a web page (Ionic) runs it in a WebView renderer, a
  process Android starts for that app alone, so both add it.
- webview_mb: how much of memory_mb is that renderer's. Empty for an app
  without one.

--screen names the screen an app opens on, as BENCH_SCREEN does on iOS:

    --app a=com.example.a --screen 'a=mount?kind=view&count=1500'

It's set as a system property just before the launch, which every benchmark
app's probe reads as it starts (probe/BenchProbe.java), and cleared after, so
one build opens on every screen. The same app can be listed under several
names, each with a screen of its own (android_mount.py does).

The apps take turns run by run (A B, B A, A B... and with more than two, the
order also rotates), as ios_launch.py does. Before the first measured run
each app is launched once unmeasured (--warmup), so the one-time work after
an install (ART verifying the app's code, the first unpack of its files)
isn't in any run.

The device's localhost:8787 is pointed at the Mac's with `adb reverse`, so
the apps reach the fixture server on the Mac at localhost
(benchmarks/fixtures/server.mjs).

An emulator runs on the Mac's cores, so a busy Mac slows every launch:
before each launch the harness waits until the Mac's 1-minute load average
is under --max-load (half its cores by default), and drops and repeats a run
whose load went over it. The load is recorded with every run, with the
device's battery, charging and thermal status (an emulator's are emulated).
An emulator's numbers aren't a phone's: they compare runs of one session.
"""

import argparse
import csv
import datetime
import os
import re
import shlex
import shutil
import subprocess
import sys
import threading
import time

FIELDS = [
    "timestamp",
    "device",
    "os_build",
    "app",
    "package",
    "run",
    "previous_app",
    "launch_state",
    "first_frame_ms",
    "fully_drawn_ms",
    "mount_ms",
    "memory_mb",
    "rss_mb",
    "webview_mb",
    "thermal_state",
    "battery_percent",
    "charging",
    "host_load",
]

# ActivityTaskManager's line once an activity reports itself fully drawn:
# "Fully drawn com.example/dev.angularlynx.shell.MainActivity: +1s234ms".
FULLY_DRAWN = re.compile(r"Fully drawn (\S+?)/\S+: \+(?:(\d+)s)?(\d+)ms")
# The app's own lines, from the Lynx apps' shell (ShellModule.kt) or the other
# apps' probe (probe/BenchProbe.java), in logcat's brief format, with the
# app's process ID: "I/AngularLynxShell( 1234): Mark MountStart at 5 ns", or
# "...: Fully Drawn at 9 ns" for its reportFullyDrawn call. Flutter's Dart
# prints them itself (lib/startup.dart), under Flutter's own tag.
SHELL_MARK = re.compile(
    r"/(?:AngularLynxShell|LaunchPerf|flutter)\s*\(\s*(\d+)\): (?:Mark (.+)|Fully Drawn) at (\d+) ns"
)
# The system property that names the next launch's screen.
SCREEN_PROPERTY = "debug.bench.screen"
# Android's limit on a property's value.
MAX_PROPERTY = 91
MOUNT_START = "MountStart"
# How long the app's own fully drawn line may come after the system's.
APP_LINE_SECONDS = 2


def find_adb():
    """adb from the PATH, ANDROID_HOME or Android Studio's default SDK."""
    found = shutil.which("adb")
    if found:
        return found
    for sdk in (
        os.environ.get("ANDROID_HOME"),
        os.environ.get("ANDROID_SDK_ROOT"),
        os.path.expanduser("~/Library/Android/sdk"),
        os.path.expanduser("~/Android/Sdk"),
    ):
        if sdk and os.path.exists(os.path.join(sdk, "platform-tools", "adb")):
            return os.path.join(sdk, "platform-tools", "adb")
    raise SystemExit("adb wasn't found: put the Android SDK's platform-tools on the PATH, or set ANDROID_HOME")


class Device:
    def __init__(self, adb, serial):
        self.adb = adb
        self.serial = serial

    def run(self, *args, check=True):
        return subprocess.run(
            [self.adb, "-s", self.serial, *args], check=check, capture_output=True, text=True
        ).stdout

    def shell(self, *args, check=True):
        return self.run("shell", *args, check=check)

    def prop(self, name):
        return self.shell("getprop", name).strip()

    def info(self):
        """The device's name and its Android version and build, as the device
        and os_build columns."""
        if self.prop("sys.boot_completed") != "1":
            raise SystemExit(f"{self.serial} hasn't finished booting")
        model = self.prop("ro.product.model")
        if self.prop("ro.kernel.qemu") == "1" or self.serial.startswith("emulator-"):
            avd = self.run("emu", "avd", "name", check=False).splitlines()
            model = f"{avd[0].strip() if avd else model} (emulator)"
        return model, f"{self.prop('ro.build.version.release')} ({self.prop('ro.build.id')})"

    def activity(self, package):
        """The package's launcher activity, as package/class."""
        resolved = self.shell("cmd", "package", "resolve-activity", "--brief", package).strip().splitlines()
        if not resolved or "/" not in resolved[-1]:
            raise SystemExit(f"{package} isn't installed on {self.serial}, or has no launcher activity")
        return resolved[-1].strip()

    def battery(self):
        """(level, charging) from dumpsys battery."""
        values = {}
        for line in self.shell("dumpsys", "battery").splitlines():
            key, _, value = line.strip().partition(": ")
            values[key] = value
        charging = any(values.get(f"{source} powered") == "true" for source in ("AC", "USB", "Wireless"))
        return values.get("level", ""), "true" if charging else "false"

    def thermal(self):
        match = re.search(r"Thermal Status: (\d+)", self.shell("dumpsys", "thermalservice", check=False))
        return match.group(1) if match else ""

    def open_on(self, screen):
        """Names the screen the next app launched opens on, "" for its own.
        One string, quoted for the device's shell: a screen has an & in it,
        and adb joins its arguments with spaces."""
        if len(screen) > MAX_PROPERTY:
            raise SystemExit(f"{screen} is longer than a system property can be ({MAX_PROPERTY})")
        self.shell(f"setprop {SCREEN_PROPERTY} {shlex.quote(screen)}")

    def app_memory(self, package):
        """memory() with the package's WebView renderers added, and their own
        PSS in KB (0 without any): (PSS, RSS, pid, renderers' PSS), or None
        when the app isn't running."""
        app = self.memory(package)
        if app is None:
            return None
        pss, rss, pid = app
        extra = 0
        for renderer in renderer_pids(self.shell("dumpsys", "activity", "services", package, check=False), pid):
            found = self.memory(renderer)
            if found:
                extra += found[0]
                rss = rss + found[1] if rss and found[1] else None
        return pss + extra, rss, pid, extra

    def memory(self, package):
        """(PSS, RSS, pid) of the package's process (or a process ID's), the
        sizes in KB, from dumpsys meminfo ("** MEMINFO in pid 1234 [package]
        **"), or None when it isn't running."""
        output = self.shell("dumpsys", "meminfo", package, check=False)
        pss = re.search(r"TOTAL PSS:\s+(\d+)", output)
        rss = re.search(r"TOTAL RSS:\s+(\d+)", output)
        pid = re.search(r"MEMINFO in pid (\d+)", output)
        if not pss:
            return None
        return int(pss.group(1)), int(rss.group(1)) if rss else None, pid.group(1) if pid else None


def mount_ms(marks, pid):
    """The mount's duration, as a CSV cell, from the shell marks logcat had
    during a launch ((pid, name, ns), name None for the fully drawn call) and
    the launched app's process ID: from its earliest MountStart, which a
    ReactLynx screen marks from each of its threads (the one that renders it
    first starts the screen), to its first fully drawn call. Only the
    launched process's count: another app in the same shell, or the one
    stopped before, can log a whole mount of its own meanwhile. Empty
    without the process ID or both marks, or when the screen was drawn
    before it started (a mark from somewhere else)."""
    if pid is None:
        return ""
    marks = [(name, ns) for p, name, ns in marks if p == pid]
    end = next((ns for name, ns in marks if name is None), None)
    if end is None:
        return ""
    starts = [ns for name, ns in marks if name == MOUNT_START]
    if not starts or min(starts) > end:
        return ""
    return f"{(end - min(starts)) / 1e6:.1f}"


def renderer_pids(services, pid):
    """The process IDs of the WebView renderers an app has, from `dumpsys
    activity services <package>`: Android runs each as a service of the app's
    own (`ServiceRecord{... <package>/org.chromium...SandboxedProcessService}`)
    in a process named for the WebView. Other apps' renderers, such as a
    browser's, are listed under their own packages. The app's own process,
    pid, holds its other services."""
    found = re.findall(r"^\s*app=ProcessRecord\{\S+ (\d+):\S*sandboxed_process", services, re.MULTILINE)
    return [renderer for renderer in dict.fromkeys(found) if renderer != pid]


class FullyDrawnWatcher:
    """Follows logcat for the system's `Fully drawn` lines and the shell's
    marks. One logcat for the whole session rather than one per launch:
    starting adb's logcat takes time the launch would share the emulator's
    cores with."""

    def __init__(self, device):
        device.run("logcat", "-c", check=False)
        self.process = subprocess.Popen(
            # -e matches each line's message, so the shell's lines are told
            # from the system's by their tag below.
            # cspell:ignore rawn
            [device.adb, "-s", device.serial, "logcat", "-v", "brief", "-e", "Fully [dD]rawn|Mark .+ at [0-9]+ ns"],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
        )
        self.condition = threading.Condition()
        self.seen = []
        self.marks = []
        threading.Thread(target=self.follow, daemon=True).start()

    def follow(self):
        for line in self.process.stdout:
            shell = SHELL_MARK.search(line)
            if shell:
                with self.condition:
                    self.marks.append((shell.group(1), shell.group(2), int(shell.group(3))))
                    self.condition.notify_all()
                continue
            match = FULLY_DRAWN.search(line)
            if match:
                ms = int(match.group(2) or 0) * 1000 + int(match.group(3))
                with self.condition:
                    self.seen.append((match.group(1), ms))
                    self.condition.notify_all()

    def mark(self):
        """Where the next launch's lines start."""
        with self.condition:
            return len(self.seen), len(self.marks)

    def wait(self, package, since, deadline):
        """The package's fully drawn time after `since`, waiting until the
        monotonic `deadline`, or None."""
        with self.condition:
            while True:
                for name, ms in self.seen[since[0]:]:
                    if name == package:
                        return ms
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return None
                self.condition.wait(remaining)

    def mount_ms(self, pid, since, deadline):
        """mount_ms() of the process's marks after `since`, waiting until the
        monotonic `deadline` for a screen that has started to be drawn: the
        app's own line can come after the system's."""
        with self.condition:
            while True:
                marks = self.marks[since[1]:]
                found = mount_ms(marks, pid)
                remaining = deadline - time.monotonic()
                if found or remaining <= 0 or not any(p == pid and name == MOUNT_START for p, name, _ in marks):
                    return found
                self.condition.wait(remaining)

    def close(self):
        self.process.terminate()


def run_order(apps, run):
    """As ios_launch.py's: listed on odd runs, reversed on even ones, and
    with more than two apps also rotated by one every two runs, so each app
    follows each of the others in turn."""
    if len(apps) > 2:
        turn = (run - 1) // 2 % len(apps)
        apps = apps[turn:] + apps[:turn]
    return list(apps) if run % 2 else list(reversed(apps))


def drop_cut_row(path):
    """Takes a CSV's last line out if the session was stopped while writing
    it: a whole one ends in a line break. The launch is then made again, and
    the next row doesn't join onto what was left of this one. A file that isn't
    this harness's is left as it is, for main() to refuse."""
    if not os.path.exists(path):
        return
    header = ",".join(FIELDS).encode()
    with open(path, "rb+") as rows:
        text = rows.read()
        first, line_break, _ = text.partition(b"\n")
        # Without a line break, all there is may be the start of the header.
        ours = first.rstrip(b"\r") == header if line_break else (header + b"\r").startswith(text)
        if ours:
            rows.truncate(text.rfind(b"\n") + 1)


def starts_new_csv(path, fields):
    """Whether the CSV has yet to get its header. Rows go by the fields' order,
    so one with other columns (from another version of the harness, or another
    benchmark) would get each value under the wrong heading: it's refused."""
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        return True
    with open(path, newline="") as existing:
        header = next(csv.reader(existing), [])
    if header != fields:
        raise SystemExit(
            f"{path} has other columns than this harness writes: name a new --out\n"
            f"  its columns: {','.join(header)}\n  these: {','.join(fields)}"
        )
    return False


def recorded_launches(path):
    """The (app, run) pairs a CSV of this harness's already has."""
    if not os.path.exists(path):
        return set()
    with open(path, newline="") as rows:
        return {(row["app"], int(row["run"])) for row in csv.DictReader(rows)}


def wait_for_load(max_load):
    """Waits until the Mac's 1-minute load average is at most max_load."""
    waiting_since = None
    while os.getloadavg()[0] > max_load:
        if waiting_since is None or time.monotonic() - waiting_since > 60:
            print(
                f"the Mac's load average is {os.getloadavg()[0]:.1f}, over --max-load {max_load}: waiting",
                file=sys.stderr,
                flush=True,
            )
            waiting_since = time.monotonic()
        time.sleep(5)


def launch(device, watcher, package, activity, seconds, memory_after, on_start, screen="", drawn_within=0):
    """Launches the app once from a stopped process, on the screen if one is
    named, and returns what it measured. The app is stopped again at the end.
    on_start is called once the app has started, even if what follows fails."""
    # Before every launch, so one without a screen never opens on the last's.
    device.open_on(screen)
    since = watcher.mark()
    started = time.monotonic()
    # -S stops the app first, -W waits for its first frame and prints the
    # launch's times.
    output = device.shell("am", "start", "-S", "-W", "-n", activity)
    values = dict(
        line.strip().split(": ", 1) for line in output.splitlines() if ": " in line.strip()
    )
    if values.get("Status") != "ok":
        raise RuntimeError(f"am start: {output.strip()[-300:]}")
    on_start()
    # Memory first, at the same moment of every launch: waiting for Fully
    # drawn first would move a slow or missing one's reading later. The
    # watcher keeps every line it sees, so one logged meanwhile isn't lost.
    pause = started + memory_after - time.monotonic()
    if pause > 0:
        time.sleep(pause)
    memory = device.app_memory(package)
    # Past the launch's own time only while the app still isn't drawn.
    fully_drawn = watcher.wait(package, since, started + max(seconds, drawn_within))
    rest = started + seconds - time.monotonic()
    if rest > 0:
        time.sleep(rest)
    # After the rest of the launch, by when the app's lines have long arrived.
    # Not in one that ran on until it was drawn: the app logs its own line
    # after its call, which logs the system's, so that one gets a moment more.
    # The process ID from the memory reading, which dumpsys gives with it.
    drawn_line = time.monotonic() + (APP_LINE_SECONDS if fully_drawn is not None else 0)
    mount = watcher.mount_ms(memory[2] if memory else None, since, drawn_line)
    device.shell("am", "force-stop", package)
    kb = lambda value: f"{value / 1024:.1f}" if value else ""
    return {
        "launch_state": values.get("LaunchState", ""),
        "first_frame_ms": values.get("TotalTime", ""),
        "fully_drawn_ms": str(fully_drawn) if fully_drawn is not None else "",
        "mount_ms": mount,
        "memory_mb": kb(memory[0]) if memory else "",
        "rss_mb": kb(memory[1]) if memory else "",
        "webview_mb": kb(memory[3]) if memory else "",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--device", required=True, help="the emulator's or phone's serial (adb devices)")
    parser.add_argument("--app", action="append", required=True, help="name=application.id, two or more")
    parser.add_argument(
        "--screen",
        action="append",
        default=[],
        help="name=screen, such as angular-lynx='mount?kind=view&count=1500': the screen that app opens on",
    )
    parser.add_argument("--runs", type=int, default=20, help="launches per app")
    parser.add_argument(
        "--resume",
        action="store_true",
        help="carry on a session that was stopped: make only the launches --out doesn't have yet",
    )
    parser.add_argument("--seconds", type=float, default=10, help="how long each launch runs before it's stopped")
    parser.add_argument("--out", required=True, help="the CSV to append to")
    parser.add_argument(
        "--drawn-within",
        type=float,
        default=0,
        help="let a launch that isn't fully drawn after --seconds run on until it is, up to this many seconds, "
        "for a screen one app takes longer than --seconds to draw",
    )
    parser.add_argument("--rest", type=float, default=3, help="seconds between launches")
    parser.add_argument(
        "--memory-after",
        type=float,
        default=6,
        help="seconds after each launch starts to read the app's memory (default 6)",
    )
    parser.add_argument("--warmup", type=int, default=1, help="unmeasured launches of each app first (default 1)")
    parser.add_argument("--fixture-port", type=int, default=8787, help="the fixture server's port on the Mac")
    parser.add_argument(
        "--max-load",
        type=float,
        help="drop a run whose launch ends with the Mac's 1-minute load average over this, and launch it "
        "again once the load is under it (default: half the Mac's cores; 0 turns it off)",
    )
    args = parser.parse_args()
    if args.max_load is None:
        args.max_load = (os.cpu_count() or 2) / 2
    if args.memory_after >= args.seconds:
        parser.error("--memory-after has to be under --seconds: the app is stopped at the end of each launch")
    apps = [tuple(app.split("=", 1)) for app in args.app]
    # Split at the first =, as a screen has its own (kind=view).
    screens = dict(screen.split("=", 1) for screen in args.screen)
    unknown = set(screens) - {app for app, _ in apps}
    if unknown:
        parser.error(f"--screen names no --app: {', '.join(sorted(unknown))}")

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    if args.resume:
        drop_cut_row(args.out)
    new_file = starts_new_csv(args.out, FIELDS)
    recorded = recorded_launches(args.out) if args.resume else set()
    out = open(args.out, "a", newline="")
    writer = csv.DictWriter(out, fieldnames=FIELDS)
    if new_file:
        writer.writeheader()

    device = Device(find_adb(), args.device)
    name, os_build = device.info()
    device.run("reverse", f"tcp:{args.fixture_port}", f"tcp:{args.fixture_port}")
    activities = {package: device.activity(package) for _, package in apps}
    watcher = FullyDrawnWatcher(device)

    # The app launched before each one, counting the warm-ups and the runs
    # dropped over --max-load, which the CSV doesn't hold: summarize.py
    # splits each app's launches by it ("again" or "after other").
    previous = ""

    def started(app):
        nonlocal previous
        previous = app

    try:
        for _ in range(args.warmup):
            for app, package in apps:
                if args.max_load:
                    wait_for_load(args.max_load)
                try:
                    launch(
                        device, watcher, package, activities[package], args.seconds, args.memory_after,
                        lambda: started(app), screens.get(app, ""), args.drawn_within,
                    )
                except (RuntimeError, subprocess.CalledProcessError) as error:
                    print(f"{app} warm-up: {error}", file=sys.stderr, flush=True)
                time.sleep(args.rest)
        for run in range(1, args.runs + 1):
            for app, package in run_order(apps, run):
                if (app, run) in recorded:
                    continue
                while True:
                    if args.max_load:
                        wait_for_load(args.max_load)
                    before = os.getloadavg()[0]
                    battery, charging = device.battery()
                    row = {
                        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
                        "device": name,
                        "os_build": os_build,
                        "app": app,
                        "package": package,
                        "run": run,
                        "previous_app": previous,
                        "battery_percent": battery,
                        "charging": charging,
                    }
                    try:
                        values = launch(
                            device, watcher, package, activities[package], args.seconds, args.memory_after,
                            lambda: started(app), screens.get(app, ""), args.drawn_within,
                        )
                    except (RuntimeError, subprocess.CalledProcessError) as error:
                        print(f"{app} run {run}: {error}", file=sys.stderr, flush=True)
                        values = {}
                    # The emulator runs on the Mac's cores and the Mac serves
                    # the fixtures: the 1-minute average after the launch
                    # covers it, the one before covers the minute before.
                    load = os.getloadavg()[0]
                    row["host_load"] = f"{max(before, load):.1f}"
                    if not args.max_load or load <= args.max_load:
                        break
                    print(
                        f"{app} run {run}: dropped, the Mac's load average reached {load:.1f}; launching it again",
                        file=sys.stderr,
                        flush=True,
                    )
                row["thermal_state"] = device.thermal()
                writer.writerow({**row, **values})
                out.flush()
                print(
                    f"{app:>18} run {run:>2}: first frame {values.get('first_frame_ms') or '?':>5} ms, "
                    f"fully drawn {values.get('fully_drawn_ms') or '?':>5} ms, "
                    f"mount {values.get('mount_ms') or '-':>7} ms, "
                    f"PSS {values.get('memory_mb') or '?'} MB, load {row['host_load']}",
                    flush=True,
                )
                time.sleep(args.rest)
    finally:
        watcher.close()
        try:
            out.close()
        finally:
            # Even if the last row can't be written (a full disk). The
            # property outlives the session: a launch by hand would open on
            # the last run's screen until the device restarts.
            device.open_on("")


if __name__ == "__main__":
    main()
