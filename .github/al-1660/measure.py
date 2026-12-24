"""Measuring only (issue 1660): launches both apps in turn and prints each moment."""
import json, os, statistics as st, subprocess, sys, tempfile, time
udid, runs, out = sys.argv[1], int(sys.argv[2]), sys.argv[3]
A, R = "com.angularlynx.bench.angularlynx", "com.angularlynx.bench.rival"
CONDS = [("angular as now", A, "0", "0"), ("react as now", R, "0", "0"),
         ("angular touches pass", A, "1", "0"), ("angular asks directly", A, "0", "1"),
         ("angular both", A, "1", "1"), ("react touches pass", R, "1", "0")]
def launch(app, env, until, limit):
    path = tempfile.mktemp()
    e = {**os.environ, **{f"SIMCTL_CHILD_{k}": v for k, v in {**env, "BENCH_OUT": path, "BENCH_PROBE": "1"}.items()}}
    subprocess.run(["xcrun", "simctl", "launch", "--terminate-running-process", udid, app], env=e, check=True, capture_output=True, timeout=120)
    end = time.time() + limit
    text = ""
    while time.time() < end:
        time.sleep(0.5)
        text = open(path).read() if os.path.exists(path) else ""
        if all(u in text for u in until): time.sleep(0.5); text = open(path).read(); break
    subprocess.run(["xcrun", "simctl", "terminate", udid, app], capture_output=True, timeout=60)
    return [l.split(" ", 1) for l in text.splitlines()]
heart = {}
for app in (A, R):
    lines = launch(app, {"BENCH_LOCATE": "1"}, ["heart"], 90)
    print(app, lines, flush=True)
    heart[app] = next(v.split()[1] for _, v in lines if v.startswith("heart"))
rows = []
for run in range(runs):
    order = CONDS[run % len(CONDS):] + CONDS[:run % len(CONDS)]
    for name, app, p, d in order:
        lines = launch(app, {"BENCH_TAP": heart[app], "BENCH_TAP_COUNT": "600", "BENCH_TAP_INTERVAL": "0.01", "PASS": p, "DIRECT": d},
                       ["answered", "cover-gone", "fully-drawn"], 25)
        start = next((float(v.split()[1]) for _, v in lines if v.startswith("start")), None)
        if start is None: print("no start", name, lines); continue
        row = {"cond": name, "run": run, "load": os.getloadavg()[0]}
        taps = []
        for t, v in lines:
            ms = round(float(t) - start, 1)
            if v.startswith("tap "): taps.append((ms, v[4:]))
            elif not v.startswith("start"): row.setdefault(v, ms)
        row["first_tap"] = taps[0][0] if taps else None
        seen = []
        for ms, v in taps:
            if not seen or seen[-1][1] != v: seen.append((ms, v))
        row["hits"] = seen
        rows.append(row); print(json.dumps(row), flush=True)
json.dump(rows, open(out, "w"))
KEYS = ["first_tap", "ask-direct", "ask-background", "cover-goes", "fully-drawn", "cover-gone", "answered"]
print("\n| | n | " + " | ".join(KEYS) + " | drawn→answered |\n|" + "---|" * (len(KEYS) + 3))
for name, *_ in CONDS:
    rs = [r for r in rows if r["cond"] == name and "answered" in r and "fully-drawn" in r]
    med = lambda k: f"{st.median(r[k] for r in rs if k in r):.0f}" if any(k in r for r in rs) else ""
    gap = st.median(r["answered"] - r["fully-drawn"] for r in rs) if rs else 0
    print(f"| {name} | {len(rs)} | " + " | ".join(med(k) for k in KEYS) + f" | {gap:.0f} |")
