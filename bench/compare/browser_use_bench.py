"""Browser Use on NaviBench's agent tasks, scored by the same checks as scripts/bench.mjs.

For each task and run: a fresh headless Chromium with its own profile opens the task's page (served from
bench/sites, as bench.mjs serves it), Browser Use attaches to it over CDP, and each of the task's commands is one
turn (the first as the task, the rest with add_new_task on the same agent and page). Then the task's check runs the
way bench.mjs runs it: `check.page` is evaluated in the page (`Boolean(eval(expr))`), `check.reply` is a
case-insensitive regex on the agent's final answer.

Run (Python 3.11+, `pip install browser-use==1.0.9`):
    OPENAI_API_KEY=... python bench/compare/browser_use_bench.py --repeat 3 --budget 6
Options: --tasks id,id  --model gpt-6.1-sol  --reasoning low  --max-steps 20  --chromium /path/to/chrome
Results go to bench-results/browser-use-<date>.json.
"""

from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import functools
import http.server
import json
import os
import re
import shutil
import socket
import statistics
import subprocess
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

os.environ.setdefault("ANONYMIZED_TELEMETRY", "false")
os.environ.setdefault("BROWSER_USE_AUTO_LOGIN", "false")

from browser_use import Agent, Browser, ChatOpenAI  # noqa: E402
import websockets  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
SITES = ROOT / "bench" / "sites"
# Same prices Navi uses for gpt-6.1-sol (src/lib/models.ts), USD per million tokens.
PRICES = {"gpt-6.1-sol": {"input": 2.0, "cached": 0.1, "output": 10.0}}


def serve_sites() -> str:
    """bench.mjs serves bench/sites by file name on localhost; do the same."""

    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):  # quiet
            pass

    handler = functools.partial(Handler, directory=str(SITES))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://localhost:{server.server_address[1]}"


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def launch_chromium(executable: str, url: str) -> tuple[subprocess.Popen, int, str]:
    port, profile = free_port(), tempfile.mkdtemp(prefix="bu-bench-")
    proc = subprocess.Popen(
        [executable, "--headless=new", "--no-sandbox", f"--remote-debugging-port={port}", f"--user-data-dir={profile}",
         "--no-first-run", "--no-default-browser-check", "--window-size=1280,800", url],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    for _ in range(100):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=1)
            return proc, port, profile
        except Exception:
            time.sleep(0.1)
    raise RuntimeError("Chromium did not start")


async def evaluate(port: int, base: str, expression: str):
    """Runtime.evaluate in the bench site's page(s). bench.mjs checks the one tab Navi works in; Browser Use may open
    another tab on the same site, so the check passes if it holds in any page from our server (slightly lenient
    toward Browser Use, never toward Navi)."""
    targets = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=5).read())
    pages = [t for t in targets if t.get("type") == "page" and t.get("url", "").startswith(base)]
    result = False
    for t in pages:
        async with websockets.connect(t["webSocketDebuggerUrl"], max_size=None) as ws:
            await ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate",
                                      "params": {"expression": f"Boolean(eval({json.dumps(expression)}))", "returnByValue": True}}))
            while True:
                msg = json.loads(await ws.recv())
                if msg.get("id") == 1:
                    break
            r = msg.get("result", {})
            if not r.get("exceptionDetails") and r.get("result", {}).get("value"):
                result = True
    return result


def cost_of(model: str, usage: dict) -> float:
    p = PRICES.get(model)
    if not p:
        return float("nan")
    cached = usage.get("cache_read", 0)
    fresh = max(0, usage.get("input", 0) - cached)
    return (fresh * p["input"] + cached * p["cached"] + usage.get("output", 0) * p["output"]) / 1e6


async def run_task(task: dict, base: str, args) -> dict:
    proc, port, profile = launch_chromium(args.chromium, f"{base}/{task['site']}")
    started = time.time()
    usage = {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "requests": 0}
    steps, reply, error, statuses = 0, "", None, []
    try:
        await asyncio.sleep(0.8)  # let the page load, as bench.mjs's goto does
        browser = Browser(cdp_url=f"http://127.0.0.1:{port}", keep_alive=True)
        llm = ChatOpenAI(args.model)
        agent = None
        for i, command in enumerate(task["commands"]):
            if agent is None:
                agent = Agent(command, llm=llm, browser=browser, reasoning=args.reasoning, judge=False, highlight_actions=False)
            else:
                agent.add_new_task(command)
            result = await asyncio.wait_for(agent.run(max_steps=args.max_steps), timeout=300)
            for k in usage:
                usage[k] += (result.usage or {}).get(k, 0)
            steps += result.number_of_steps() if hasattr(result, "number_of_steps") else getattr(result, "steps", 0)
            reply = result.final_result() or ""
            statuses.append(getattr(result, "status", ""))
        await asyncio.sleep(0.7)  # let UI updates settle, as bench.mjs does
    except Exception as e:  # a crash counts as a failure, like bench.mjs's errors
        error = f"{type(e).__name__}: {e}"[:300]
    wall_ms = int((time.time() - started) * 1000)
    success = False
    try:
        if "page" in task["check"]:
            success = bool(await evaluate(port, base, task["check"]["page"]))
        if "reply" in task["check"]:
            success = bool(re.search(task["check"]["reply"], reply, re.I))
    except Exception as e:
        error = error or f"check: {e}"
    try:
        await browser.stop()
    except Exception:
        pass
    proc.terminate()
    try:
        proc.wait(5)
    except Exception:
        proc.kill()
    shutil.rmtree(profile, ignore_errors=True)
    return {
        "task": task["id"], "success": success, "wallMs": wall_ms, "steps": steps, "usage": usage,
        "costUsd": cost_of(args.model, usage), "reply": reply[:200], "statuses": statuses, "error": error,
    }


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tasks", default="all")
    ap.add_argument("--repeat", type=int, default=1)
    ap.add_argument("--model", default="gpt-6.1-sol")
    ap.add_argument("--reasoning", default="low")
    ap.add_argument("--max-steps", type=int, default=20)
    ap.add_argument("--budget", type=float, default=6.0)
    ap.add_argument("--chromium", default=os.environ.get("NAVI_CHROMIUM", "/opt/pw-browsers/chromium"))
    args = ap.parse_args()

    tasks = json.loads((ROOT / "bench" / "tasks.json").read_text())
    if args.tasks != "all":
        wanted = set(args.tasks.split(","))
        tasks = [t for t in tasks if t["id"] in wanted]
    base = serve_sites()
    rows, spent = [], 0.0
    out = ROOT / "bench-results" / f"browser-use-{dt.date.today().isoformat()}.json"
    out.parent.mkdir(exist_ok=True)
    for rep in range(args.repeat):
        for task in tasks:
            if spent > args.budget:
                print(f"Stopped: spent ${spent:.2f}, over the ${args.budget:.2f} budget")
                break
            row = await run_task(task, base, args)
            row["run"] = rep + 1
            rows.append(row)
            spent += row["costUsd"] if row["costUsd"] == row["costUsd"] else 0
            print(f"{'PASS' if row['success'] else 'FAIL'}  run {rep + 1}  {task['id']:<24} {row['wallMs'] / 1000:5.1f}s  "
                  f"{row['steps']:>2} steps  ${row['costUsd']:.4f}  {row['error'] or ''}", flush=True)
            out.write_text(json.dumps({"model": args.model, "reasoning": args.reasoning, "maxSteps": args.max_steps,
                                       "browserUse": __import__("importlib.metadata").metadata.version("browser-use"),
                                       "rows": rows}, indent=1))
    ok = sum(r["success"] for r in rows)
    print(f"\n{ok}/{len(rows)} passed ({100 * ok / max(1, len(rows)):.0f}%), spent ${spent:.2f}; "
          f"median {statistics.median([r['wallMs'] for r in rows]) / 1000:.1f}s, "
          f"median ${statistics.median([r['costUsd'] for r in rows]):.4f} per task. Saved {out}")


if __name__ == "__main__":
    asyncio.run(main())
