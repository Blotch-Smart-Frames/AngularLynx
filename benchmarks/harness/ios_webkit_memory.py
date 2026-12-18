#!/usr/bin/env python3
"""Reads the memory a web view app takes in WebKit's own processes, beside
its app's, on an iPhone.

The probe in each app reads its own process's physical footprint (#586),
which for Ionic Angular leaves out most of what it takes: a WKWebView runs
and draws its page in WebKit's processes (WebContent, GPU, Networking), which
iOS starts for the app and counts against it. So this script records
Instruments' Activity Monitor for every process while ios_session.py
launches the apps in turn, then reads, for each launch, the app's footprint
and those of the WebKit processes it's responsible for, about --memory-at
seconds after the app's first sample (the probe's moment).

    python3 ios_webkit_memory.py --device <UDID> --builds ~/bench-builds \\
        --apps angular-lynx,ionic-angular -- --launch-runs 8:8 --launch-turn 8

Arguments after -- go to `ios_session.py run`, which writes its session's
CSVs into --session-dir (a new folder by default), away from the results
the website reads. This script then writes memory-<date>-<rival>.csv into
--out-dir (../results/ios): the session's launch CSV for the rival, each
launch's memory_mb its app's footprint (the probe's reading) plus its WebKit
processes', which app_memory_mb, webkit_memory_mb and webkit_processes break
down. The Benchmarks page charts it in place of the rival's launch session's
memory. With --trace, it reads a recording again instead of making a session
(with --session-dir, the session's folder). It won't write over a memory CSV
that's already there, such as an earlier session's that day, unless given
--replace, and it checks that before it starts recording.
"""

import argparse
import csv
import datetime
import os
import signal
import subprocess
import sys
import tempfile
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from xctrace_tables import start_date, tables  # noqa: E402

# WebKit's processes, as iOS names them: com.apple.WebKit.WebContent and its
# GPU and Networking siblings.
WEBKIT = "com.apple.WebKit."

OURS = "angular-lynx"

# The process names of the benchmark apps' executables.
EXECUTABLES = {
    "angular-lynx": "LaunchPerfAL",
    "ionic-angular": "App",
}

# The session's timestamps are in whole seconds, rounded down, so a launch
# can show up in the trace up to a second before its row's timestamp.
TIMESTAMP_SLACK_S = 1

# The most a launch's first sample may follow its row's timestamp: the
# session takes the timestamp just before it launches the app, and Activity
# Monitor samples each process about once a second. Anything later is
# another launch.
LAUNCH_WITHIN_S = 60


def pid_of(cell):
    """The pid in a process cell ("Name (pid)"), or None."""
    if cell is None or cell[2] is None:
        return None
    pid = cell[2].findtext("pid")
    return int(pid) if pid else None


def name_of(cell):
    text = (cell[1] or "") if cell else ""
    return text.rsplit(" (", 1)[0]


def record(udid, trace, limit):
    command = [
        "xcrun", "xctrace", "record",
        "--instrument", "Activity Monitor",
        "--device", udid,
        "--all-processes",
        "--time-limit", f"{limit}s",
        "--output", trace,
        "--no-prompt",
    ]
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True)
    started = threading.Event()
    output = []

    def read():
        for line in process.stdout:
            output.append(line)
            if "Ctrl-C to stop" in line:
                started.set()
        started.set()

    threading.Thread(target=read, daemon=True).start()
    try:
        ready = started.wait(120) and process.poll() is None
    except BaseException:
        # Ctrl-C while xctrace starts: it runs in a session of its own, so
        # it would keep recording every process on the phone for the hour.
        os.killpg(process.pid, signal.SIGKILL)
        raise
    if not ready:
        os.killpg(process.pid, signal.SIGKILL)
        raise SystemExit(f"xctrace didn't start recording: {''.join(output)[-800:]}")
    return process, output


def mb(value):
    return f"{value / 1048576:.1f}"


def launches(rows, apps, memory_at):
    """One (app, pid, first sample's time in ns, app's bytes, WebKit
    processes' bytes) per launch of each app: the app's footprint and its
    WebKit processes', at the sample nearest memory_at seconds after the
    app's first.

    Activity Monitor names launchd as every one of these processes'
    responsible process (on iOS 27), so an app's WebKit processes are the
    ones that start while it runs, numbered just after it: iOS starts them as
    the app makes its web view, so they come before any other process the
    phone starts meanwhile. One that started before the app (another app's,
    such as a messaging app's in the background) isn't counted."""
    samples = {}  # pid -> [(time ns, bytes)]
    names = {}
    for r in rows:
        pid = pid_of(r.get("process"))
        footprint = r.get("memory-physical-footprint")
        if pid is None or not footprint or not footprint[0]:
            continue
        names[pid] = name_of(r["process"])
        samples.setdefault(pid, []).append((int(r["start"][0]), int(footprint[0])))
    for pid in samples:
        samples[pid].sort()
    tracked = sorted(pid for pid, name in names.items() if name in EXECUTABLES.values())
    found = []
    for app in apps:
        for pid in sorted(p for p, name in names.items() if name == EXECUTABLES[app]):
            own = samples[pid]
            start, end = own[0][0], own[-1][0]
            moment = start + memory_at * 1e9
            app_bytes = min(own, key=lambda s: abs(s[0] - moment))[1]
            # The next launch's pid bounds this one's processes.
            following = [p for p in tracked if p > pid]
            limit = following[0] if following else float("inf")
            webkit = {}
            for other, name in names.items():
                if not (name.startswith(WEBKIT) and pid < other < limit):
                    continue
                theirs = samples[other]
                if not start <= theirs[0][0] <= end:
                    continue
                # Summed by name: an app can have two of one kind, such as a
                # WebContent process for each of two pages.
                kind = name[len(WEBKIT):]
                webkit[kind] = webkit.get(kind, 0) + min(theirs, key=lambda s: abs(s[0] - moment))[1]
            found.append((app, pid, start, app_bytes, webkit))
    return found


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--device", required=True)
    parser.add_argument("--builds", required=True)
    parser.add_argument("--apps", default="angular-lynx,ionic-angular")
    parser.add_argument("--memory-at", type=float, default=7)
    parser.add_argument("--date", default=datetime.date.today().isoformat())
    parser.add_argument("--out-dir", default=os.path.join(HERE, "..", "results", "ios"), help="where memory-<date>-<rival>.csv goes")
    parser.add_argument("--session-dir", help="ios_session.py's --out-dir (default: a new folder)")
    parser.add_argument("--trace", help="an existing recording to read again, instead of a session")
    parser.add_argument("--replace", action="store_true", help="write over memory CSVs that are already there")
    parser.add_argument("session", nargs=argparse.REMAINDER, help="-- then ios_session.py run's options")
    args = parser.parse_args()
    apps = args.apps.split(",")
    session_dir = args.session_dir or tempfile.mkdtemp(prefix="ios-webkit-session-")
    # Checked before the phone is used, so a session isn't spent on a CSV
    # that can't be written: --out-dir may be a new folder (the session
    # creates only its own), and a memory CSV already there may be the only
    # copy of another session's rows (a second session on the same day writes
    # the same names).
    os.makedirs(args.out_dir, exist_ok=True)
    outs = {rival: memory_csv(args.out_dir, args.date, rival) for rival in apps if rival != OURS}
    taken = [out for out in outs.values() if os.path.exists(out)]
    if taken and not args.replace:
        raise SystemExit("already there (move it, or pass --replace to write over it):\n  " + "\n  ".join(taken))

    trace = args.trace
    if not trace:
        trace = os.path.join(tempfile.mkdtemp(prefix="ios-webkit-memory-"), "session.trace")
        process, output = record(args.device, trace, 3600)
        try:
            print(f"recording every process into {trace}", flush=True)
            extra = args.session[1:] if args.session[:1] == ["--"] else args.session
            subprocess.run(
                [
                    sys.executable, os.path.join(HERE, "ios_session.py"), "run",
                    "--device", args.device, "--builds", args.builds, "--apps", args.apps,
                    "--measures", "launch", "--memory-at", str(args.memory_at),
                    "--out-dir", session_dir, "--date", args.date, *extra,
                ],
                check=True,
            )
        finally:
            process.send_signal(signal.SIGINT)
            process.wait(timeout=600)
        if not os.path.exists(trace):
            raise SystemExit(f"xctrace saved no trace: {''.join(output)[-800:]}")

    rows = tables(trace, "activity-monitor-process-live")["activity-monitor-process-live"]
    found = launches(rows, apps, args.memory_at)
    started = start_date(trace)
    for app, pid, _, app_bytes, webkit in found:
        processes = " ".join(f"{name}={mb(b)}" for name, b in sorted(webkit.items()))
        print(f"{app} {pid}: app {mb(app_bytes)} MB, WebKit {mb(sum(webkit.values()))} MB ({processes or 'none'})")
    for rival, out in outs.items():
        write(found, started, os.path.join(session_dir, f"launch-{args.date}-{rival}.csv"), out)


def memory_csv(out_dir, date, rival):
    return os.path.join(out_dir, f"memory-{date}-{rival}.csv")


def match(rows, traced, started):
    """Pairs each of an app's session rows with its launch in the trace: the
    first of the app's traced launches (launches()' tuples) to start at or
    after the row's timestamp, which the session takes just before it
    launches the app. started is when the trace began (start_date()).

    It goes by time rather than by position because the trace also has
    launches the session didn't measure: the warm-up after each install,
    which comes again in every turn when the session alternates apps (each
    turn installs the app afresh), and a launch that didn't report, which
    the session tries again under a new row."""
    remaining = sorted(traced, key=lambda launch: launch[2])
    pairs = []
    for row in sorted(rows, key=lambda row: row["timestamp"]):
        at = (datetime.datetime.fromisoformat(row["timestamp"]) - started).total_seconds()
        later = [launch for launch in remaining if launch[2] / 1e9 >= at - TIMESTAMP_SLACK_S]
        if not later or later[0][2] / 1e9 > at + LAUNCH_WITHIN_S:
            raise SystemExit(f"{row['app']}: no launch in the trace for the session's run at {row['timestamp']}")
        launch = later[0]
        # Launches before it are ones the session didn't measure.
        remaining = remaining[remaining.index(launch) + 1:]
        pairs.append((row, launch))
    return pairs


def write(found, started, session_csv, out):
    """The session's launch CSV for the rival, as memory-<date>-<rival>.csv,
    each launch's memory_mb its app's (the probe's reading, as every launch
    CSV has it) plus its WebKit processes'. Each row gets its launch in the
    trace by time (match())."""
    with open(session_csv, newline="") as file:
        reader = csv.DictReader(file)
        rows = list(reader)
        fields = reader.fieldnames + ["app_memory_mb", "webkit_memory_mb", "webkit_processes"]
    for app in {row["app"] for row in rows}:
        mine = [row for row in rows if row["app"] == app]
        traced = [launch for launch in found if launch[0] == app]
        for row, (_, pid, _, app_bytes, webkit) in match(mine, traced, started):
            own = float(row["memory_mb"]) if row["memory_mb"] else app_bytes / 1048576
            # The probe and Activity Monitor read the same footprint a moment
            # apart: far apart means the launches were matched wrongly.
            if abs(own - app_bytes / 1048576) > 0.1 * own:
                raise SystemExit(f"{app} {pid}: the probe read {own:.1f} MB, the trace {mb(app_bytes)} MB")
            total = sum(webkit.values()) / 1048576
            row["app_memory_mb"] = f"{own:.1f}"
            row["webkit_memory_mb"] = f"{total:.1f}"
            row["webkit_processes"] = " ".join(f"{name}={mb(b)}" for name, b in sorted(webkit.items()))
            row["memory_mb"] = f"{own + total:.1f}"
            # The probe's peak is its process's alone.
            row["peak_memory_mb"] = ""
    # Written beside its name and then moved over it, as ios_session.py's
    # exporter does, so an interruption leaves an earlier export whole
    # rather than a partial CSV the website would read.
    partial = out + ".partial"
    with open(partial, "w", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)
    os.replace(partial, out)
    print(f"wrote {out}", flush=True)


if __name__ == "__main__":
    main()
