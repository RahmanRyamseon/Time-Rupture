#!/usr/bin/env python3
"""Phase 0 bench: can Claude classify workplace hazards well enough to build on?

  python hazard_bench.py sample --url <youtube-url> [--url ...] [--every 5]
  python hazard_bench.py classify [--model claude-sonnet-5-6] [--workers 8]
  python hazard_bench.py classify --url https://hazard-watch.<account>.workers.dev
  python hazard_bench.py score

With --url, frames go through the deployed Hazard Watch tool instead of the Anthropic API, so the
score describes exactly what the live page does. Set HAZARD_CODE to its access code.

Requires yt-dlp and ffmpeg on PATH, ANTHROPIC_API_KEY set, and `pip install anthropic`.
"""
import argparse, base64, csv, json, os, re, subprocess, sys, threading, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HAZARDS = ["machine_unsafe", "unsafe_load", "outside_walkway", "vehicle_pedestrian", "ppe_missing",
           "blocked_exit", "electrical", "spill", "working_at_height", "fire_smoke"]

SYSTEM = f"""You review single CCTV frames from factories, workshops and warehouses for safety violations.

Report only hazards you can actually see in this frame. Do not infer what is probably
happening off-frame, and do not report a hazard you are unsure about: a missed hazard
costs one point, a false alarm destroys the operator's trust in the whole system.

First write down what you see, then list the hazards.
- machines: each machine near enough to judge, and whether every door, guard and electrical panel on it is
  shut. A dark opening, a door at an angle, or wires and parts showing means one is open.
- loads: each forklift or truck carrying something, how many boxes or pallets are stacked on it, and whether
  the top of the load is above the driver's head, and whether anyone rides on the forks or the load.
- stacks: any pile of goods on the floor, a pallet or a rack that leans, is crushed or hangs over the edge.
- floor: any liquid on the floor, and anything lying or left in an aisle, walkway or doorway.
- people: each person, small and distant ones too, what is on their head, whether they wear a hi-vis vest,
  and where they stand. A cap, beanie, hood or bare head is not a hard hat, and a hard hat held in the hand or
  left on a table protects nobody.
- fixtures: each electrical panel, cable, socket, fire extinguisher, exit door, gas cylinder and ladder near enough
  to judge. Blocked means goods or equipment stand right in front of it. A cylinder is loose when it stands with
  no chain, strap, rack or trolley.

Hazard classes:
- machine_unsafe: a guard, door or electrical panel standing open on a machine, or hands or body inside one
- unsafe_load: a forklift load stacked so high that the driver cannot see over it, or goods about to fall
- outside_walkway: someone on foot outside a painted walkway that is in view, in a lane used by vehicles
- vehicle_pedestrian: a moving vehicle close to someone on foot
- ppe_missing: protective gear missing where the work or the others in view show that it is needed
- blocked_exit: goods, equipment or debris blocking an exit, aisle, walkway, electrical panel or fire extinguisher
- electrical: bare, damaged or hanging wires, or a broken socket
- spill, working_at_height, fire_smoke

Reply with JSON only, no prose and no code fence:
{{"machines": [{{"where": "<under 6 words>", "covers": "all shut|one open|cannot tell"}}],
"loads": [{{"where": "<under 6 words>", "stacked": <number>, "top": "above driver's head|below driver's head|cannot tell",
"rider": "yes|no|cannot tell"}}],
"stacks": [{{"where": "<under 6 words>", "state": "steady|leaning, crushed or overhanging"}}],
"floor": [{{"where": "<under 6 words>", "what": "liquid|object in the way|stains or marks only"}}],
"people": [{{"where": "<under 6 words>", "head": "hard hat|other hat or hood|bare|cannot tell",
"vest": "yes|no|cannot tell", "standing": "on a marked walkway|in a vehicle lane|at a machine|elsewhere"}}],
"fixtures": [{{"where": "<under 6 words>", "what": "electrical panel|cable or socket|fire extinguisher|exit door|gas cylinder|ladder",
"state": "in order|blocked|damaged or exposed|loose|cannot tell"}}],
"hazards": [{{"class": "<one of the classes>", "severity": "low|medium|high",
"evidence": "<what in the frame shows this, under 15 words>"}}], "scene": "<under 10 words>"}}

An empty hazards list is the correct answer for a compliant frame."""

FRAMES, RESULTS, LABELS = Path("frames"), Path("results.jsonl"), Path("labels.csv")
_lock = threading.Lock()


def sample(urls, every):
    FRAMES.mkdir(exist_ok=True)
    Path("video").mkdir(exist_ok=True)
    for url in urls:
        vid = subprocess.run(["yt-dlp", "--get-id", url], capture_output=True,
                             text=True, check=True).stdout.strip()
        mp4 = Path("video") / f"{vid}.mp4"
        if not mp4.exists():
            subprocess.run(["yt-dlp", "-S", "res:1080", "--merge-output-format", "mp4",
                            "-o", str(mp4), url], check=True)
        # Downscale at sample time: image token cost scales with pixel area.
        subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-i", str(mp4),
                        "-vf", f"fps=1/{every},scale='min(1024,iw)':-2", "-q:v", "3",
                        str(FRAMES / f"{vid}_%04d.jpg")], check=True)
        print(f"{vid}: sampled")
    known = set()
    if LABELS.exists():
        with LABELS.open() as f:
            known = {r["frame"] for r in csv.DictReader(f)}
    new = sorted(p.name for p in FRAMES.glob("*.jpg") if p.name not in known)
    with LABELS.open("a", newline="") as f:
        w = csv.writer(f)
        if not known:
            w.writerow(["frame", "hazard_present", "hazard_class", "note"])
        w.writerows([[n, "", "", ""] for n in new])
    print(f"{len(new)} new frames added to {LABELS}. Fill hazard_present with y or n.")


def _classify_one(client, model, path, out):
    img = base64.b64encode(path.read_bytes()).decode()
    r = client.messages.create(
        model=model, max_tokens=4000, system=SYSTEM,  # the budget includes thinking
        messages=[{"role": "user", "content": [
            {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": img}},
            {"type": "text", "text": "Review this frame."}]}])
    # Current models answer with a thinking block first, so content[0] is not the text.
    text = next((b.text for b in r.content if b.type == "text"), "")
    text = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.M).strip()
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        # Not written to the results: an unreadable answer would be scored as "no hazard".
        print(f"  {path.name}: unreadable answer ({r.stop_reason}), run classify again to retry")
        return None
    row = {"frame": path.name, "hazards": parsed.get("hazards", []),
           "scene": parsed.get("scene", ""),
           "in_tokens": r.usage.input_tokens, "out_tokens": r.usage.output_tokens}
    with _lock:
        with out.open("a") as f:
            f.write(json.dumps(row) + "\n")
    return row


def _classify_remote(url, path, out):
    req = urllib.request.Request(
        url.rstrip("/") + "/api/check",
        json.dumps({"frames": [base64.b64encode(path.read_bytes()).decode()]}).encode(),
        {"content-type": "application/json", "user-agent": "hazard-bench",
         "x-access-code": os.environ["HAZARD_CODE"]})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            d = json.load(r)
    except urllib.error.HTTPError as e:
        print(f"  {path.name}: {e.code} {e.read().decode()[:200]}, run classify again to retry")
        time.sleep(5)
        return None
    row = {"frame": path.name, "hazards": d["hazards"], "scene": d["scene"], "model": d["model"]}
    with _lock:
        with out.open("a") as f:
            f.write(json.dumps(row) + "\n")
    return row


def classify(model, workers, results=RESULTS, url=None):
    if not os.environ.get("HAZARD_CODE" if url else "ANTHROPIC_API_KEY"):
        sys.exit(("HAZARD_CODE" if url else "ANTHROPIC_API_KEY") + " is not set.")
    done = {json.loads(l)["frame"] for l in results.open()} if results.exists() else set()
    todo = sorted(p for p in FRAMES.glob("*.jpg") if p.name not in done)
    if not todo:
        sys.exit(f"Nothing to do: all {len(done)} frames already in {results}.")
    if url:
        one, workers = (lambda p: _classify_remote(url, p, results)), min(workers, 2)  # 60 checks a minute
    else:
        from anthropic import Anthropic
        client = Anthropic()
        one = lambda p: _classify_one(client, model, p, results)
    print(f"{len(todo)} frames to classify on {url or model} ({len(done)} already done)")
    rows = []
    with ThreadPoolExecutor(max_workers=workers) as ex:
        for i, row in enumerate(ex.map(one, todo), 1):
            rows += [row] if row else []
            if i % 25 == 0:
                print(f"  {i}/{len(todo)}")
    if url:
        return print(f"done. {len(rows)} of {len(todo)} frames classified.")
    ti, to = sum(r["in_tokens"] for r in rows), sum(r["out_tokens"] for r in rows)
    print(f"done. {ti:,} input tokens, {to:,} output tokens over {len(rows)} frames "
          f"({ti // max(len(rows), 1):,} in/frame) — price it against the model's rate.")


def metrics(labels, results):
    """labels: {frame: (present_bool, class_or_empty)}. results: {frame: [hazard_classes]}."""
    tp = fn = fp = tn = 0
    class_hit = class_total = 0
    for frame, (present, cls) in labels.items():
        if frame not in results:
            continue
        flagged = bool(results[frame])
        if present and flagged:
            tp += 1
            if cls:
                class_total += 1
                class_hit += cls in results[frame]
        elif present:
            fn += 1
        elif flagged:
            fp += 1
        else:
            tn += 1
    scored = tp + fn + fp + tn
    return {"scored": scored, "tp": tp, "fn": fn, "fp": fp, "tn": tn,
            "recall": tp / (tp + fn) if tp + fn else None,
            "fp_rate": fp / (fp + tn) if fp + tn else None,
            "class_accuracy": class_hit / class_total if class_total else None}


def score(results_path=RESULTS):
    for f in (LABELS, results_path):
        if not f.exists():
            sys.exit(f"{f} not found. Run sample and classify first, in this folder.")
    labels = {}
    with LABELS.open() as f:
        for r in csv.DictReader(f):
            v = r["hazard_present"].strip().lower()
            if v in ("y", "yes", "n", "no"):
                labels[r["frame"]] = (v.startswith("y"), r["hazard_class"].strip())
    results = {}
    with results_path.open() as f:
        for line in f:
            d = json.loads(line)
            results[d["frame"]] = [h.get("class") for h in d["hazards"]]
    m = metrics(labels, results)
    if not m["scored"]:
        sys.exit("No frame is both labelled and classified yet.")
    pct = lambda x: "n/a" if x is None else f"{x:.1%}"
    print(f"scored {m['scored']} frames  (tp {m['tp']}  fn {m['fn']}  fp {m['fp']}  tn {m['tn']})")
    print(f"  recall          {pct(m['recall'])}   gate: >= 85%")
    print(f"  false positives {pct(m['fp_rate'])}   gate: <= 10%")
    print(f"  class accuracy  {pct(m['class_accuracy'])}  (of correctly flagged frames)")
    ok = (m["recall"] or 0) >= 0.85 and (m["fp_rate"] if m["fp_rate"] is not None else 1) <= 0.10
    print("\nPASS — proceed to Phase 1" if ok else "\nFAIL — do not build on this yet")
    unlabelled = len(results) - m["scored"]
    if unlabelled > 0:
        print(f"({unlabelled} classified frames are still unlabelled and were ignored)")


def selftest():
    lab = {"a": (True, "spill"), "b": (True, "spill"), "c": (False, ""), "d": (False, ""), "z": (True, "")}
    res = {"a": ["spill"], "b": [], "c": ["ppe_missing"], "d": []}
    m = metrics(lab, res)
    assert (m["tp"], m["fn"], m["fp"], m["tn"], m["scored"]) == (1, 1, 1, 1, 4), m
    assert m["recall"] == 0.5 and m["fp_rate"] == 0.5 and m["class_accuracy"] == 1.0, m
    assert metrics({}, {})["scored"] == 0
    print("selftest ok")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("sample"); s.add_argument("--url", action="append", required=True)
    s.add_argument("--every", type=int, default=5, help="seconds between frames")
    c = sub.add_parser("classify"); c.add_argument("--model", default="claude-sonnet-5-6")
    c.add_argument("--workers", type=int, default=8)
    c.add_argument("--results", type=Path, default=RESULTS)
    c.add_argument("--url", help="send frames through a deployed Hazard Watch instead of the API")
    sc = sub.add_parser("score"); sc.add_argument("--results", type=Path, default=RESULTS)
    sub.add_parser("selftest")
    a = ap.parse_args()
    {"sample": lambda: sample(a.url, a.every),
     "classify": lambda: classify(a.model, a.workers, a.results, a.url),
     "score": lambda: score(a.results), "selftest": selftest}[a.cmd]()
