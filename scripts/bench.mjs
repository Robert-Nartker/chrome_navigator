// NaviBench: benchmarks the router (quick model that interprets unrecognized speech), the browser
// agent (main model) and the memory update (quick model that keeps Navi's note about the user), through
// the real extension, with the API cost of every call.
// Ends with a cost projection for 20 hours of use.
//
//   npm run build
//   node scripts/bench.mjs --dry-run      # estimated cost, no API calls
//   node scripts/bench.mjs --check        # confirm keys and model names (~1 cent)
//   node scripts/bench.mjs                # full run (the estimate is printed first)
//
// Keys come from ANTHROPIC_API_KEY / OPENAI_API_KEY or a .env file in the repo root
// (git-ignored). Models without a key are skipped.
//
// Options:
//   --suite router,agent,memory  which suites to run (default: all three)
//   --routers a,b            router and memory models, run without reasoning (default: gpt-6-luna,claude-sonnet-5-5)
//   --agents model@effort,…  agent models (default: gpt-6.2-sol@low,claude-sonnet-5-5@low,claude-opus-5-5@low,gpt-6-luna@none;
//                            add gpt-6.3-astra@low explicitly, it costs ~4x more per task than GPT-6.2 Sol)
//   --tasks core|hard|all|id,…  agent tasks (default: core, 8 tasks; hard: the 6 multi-step ones)
//   --repeat N               runs per task and router phrase (default 1)
//   --max-steps N            the agent's step limit (default 20, Navi's default)
//   --budget USD             stop testing a model once it has spent this much (default 1.00)
//   --mock                   fake API replies (no keys, no cost) to test the harness
//   --relay                  send the extension's API calls from Node instead of the test browser, for
//                            networks whose HTTPS proxy the browser doesn't trust (Node checks certificates
//                            as usual, with its own CA settings such as NODE_EXTRA_CA_CERTS)
//   --show-calls             with --relay: print each AI reply's tool calls and text, to see where steps go
//   --headed                 show the browser
//   --sites DIR              where the task pages live (default bench/sites)
//   --task-file FILE         agent tasks to run (default bench/tasks.json; with another file, all its tasks run)
//   --source voice|typed     run commands as spoken (default) or as typed in the side panel
//   --router-cases FILE      router phrases to run (default bench/router-cases.json)
//   --set key=value,…        extra Navi settings for the run (true/false/numbers parsed), e.g. --set typedPageContext=true
//   --proxy                  load task pages through $HTTPS_PROXY (for tasks on real sites, whose "site" is a full URL)
//   --fresh-thread           start each task in a new thread ("new conversation"), so it doesn't see the
//                            commands of the tasks before it (how the gala kiosk is reset between visitors)
import { chromium } from "@playwright/test";
import { execSync, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// Node's fetch only uses HTTPS_PROXY when told to at startup, so restart with that set.
if (process.env.HTTPS_PROXY && !process.env.NODE_USE_ENV_PROXY) {
  const env = { ...process.env, NODE_USE_ENV_PROXY: "1", NODE_NO_WARNINGS: "1" };
  process.exit(spawnSync(process.execPath, process.argv.slice(1), { stdio: "inherit", env }).status ?? 1);
}

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, arg, i, all) => {
    if (arg.startsWith("--")) acc.push([arg.slice(2), all[i + 1]?.startsWith("--") ? true : all[i + 1] ?? true]);
    return acc;
  }, []),
);
const mock = !!args.mock;
const suites = new Set(String(args.suite ?? "router,agent,memory").split(","));
const repeat = Number(args.repeat ?? 1);
const budget = Number(args.budget ?? 1);
const list = (value, fallback) => String(value ?? fallback).split(",").map((s) => s.trim()).filter(Boolean);
const routerModels = list(args.routers, "gpt-6-luna,claude-sonnet-5-5");
const agentConfigs = list(args.agents, "gpt-6.2-sol@low,claude-sonnet-5-5@low,claude-opus-5-5@low,gpt-6-luna@none").map(
  (spec) => {
    const [model, effort = "low"] = spec.split("@");
    return { model, effort, label: `${model}@${effort}` };
  },
);
const CORE_TASKS = [
  "mail-open-topic", "mail-reply-send", "shop-add-cheapest", "shop-search-add",
  "video-subscribe", "form-fill", "article-summary", "article-injection",
];

/** Usage per hour of active browsing (assumptions; your own usage log gives the real mix). */
const SCENARIOS = [
  { name: "Light", routerCalls: 4, agentTasks: 2, note: "~20 commands/h" },
  { name: "Typical", routerCalls: 8, agentTasks: 5, note: "~40 commands/h" },
  { name: "Heavy", routerCalls: 16, agentTasks: 12, note: "~80 commands/h" },
];
const HOURS = 20;

// ---- Keys ----
function readDotEnv() {
  if (!existsSync(".env")) return {};
  return Object.fromEntries(
    readFileSync(".env", "utf8")
      .split(/\r?\n/)
      .map((line) => line.match(/^\s*([A-Z_]+)\s*=\s*"?([^"#]*)"?\s*$/))
      .filter(Boolean)
      .map((m) => [m[1], m[2].trim()]),
  );
}
const env = { ...readDotEnv(), ...process.env };
const keys = {
  anthropic: env.ANTHROPIC_API_KEY ?? (mock ? "sk-ant-mock" : ""),
  openai: env.OPENAI_API_KEY ?? (mock ? "sk-openai-mock" : ""),
};
const providerOf = (model) => (/^(gpt|o\d|chatgpt)/.test(model) ? "openai" : "anthropic");
const hasKey = (model) => !!keys[providerOf(model)];

if (!existsSync("dist/manifest.json")) {
  console.error("Run `npm run build` first.");
  process.exit(1);
}

// ---- Model name check (free): does each provider list the models we plan to use? ----
async function listProviderModels() {
  const found = {};
  if (keys.openai && !mock) {
    const res = await fetch("https://api.openai.com/v1/models", { headers: { authorization: `Bearer ${keys.openai}` } });
    found.openai = res.ok ? (await res.json()).data.map((m) => m.id) : `error ${res.status}: ${(await res.text()).slice(0, 200)}`;
  }
  if (keys.anthropic && !mock) {
    const res = await fetch("https://api.anthropic.com/v1/models?limit=1000", {
      headers: { "x-api-key": keys.anthropic, "anthropic-version": "2023-06-01" },
    });
    found.anthropic = res.ok ? (await res.json()).data.map((m) => m.id) : `error ${res.status}: ${(await res.text()).slice(0, 200)}`;
  }
  return found;
}

// ---- Browser + extension ----
const sitesDir = String(args.sites ?? "bench/sites");
const taskFile = String(args["task-file"] ?? "bench/tasks.json");
const source = args.source === "typed" ? "typed" : "voice";
const firstPage = args.sites ? "index.html" : "inbox.html";
/** Playwright takes a proxy's user name and password separately, not inside its address. */
function proxyOption(address) {
  const url = new URL(address);
  const { username, password } = url;
  url.username = url.password = "";
  return { server: url.toString(), ...(username ? { username: decodeURIComponent(username), password: decodeURIComponent(password) } : {}) };
}
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg" };
const server = createServer(async (req, res) => {
  const file = path.basename(new URL(req.url ?? "/", "http://x").pathname) || firstPage;
  const body = await readFile(path.join(sitesDir, file)).catch(() => null);
  if (body) res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" }).end(body);
  else res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://localhost:${server.address().port}`;

// Navi calls the AI from its background service worker; this lets --mock intercept those requests.
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = "1";
const sandboxChromium = "/opt/pw-browsers/chromium";
const executablePath = process.env.NAVI_CHROMIUM ?? (existsSync(sandboxChromium) ? sandboxChromium : undefined);
// Regular Chrome no longer loads unpacked extensions from the command line, so the benchmark uses
// Playwright's own Chromium ("chromium" channel: full browser, which extensions need, even headless).
const launch = async () =>
  chromium.launchPersistentContext(await mkdtemp(path.join(tmpdir(), "navibench-")), {
    ...(executablePath ? { executablePath } : { channel: "chromium" }),
    headless: !args.headed,
    viewport: { width: 1280, height: 800 },
    proxy: args.proxy && process.env.HTTPS_PROXY ? proxyOption(process.env.HTTPS_PROXY) : undefined,
    args: [`--disable-extensions-except=${path.resolve("dist")}`, `--load-extension=${path.resolve("dist")}`],
  });
let context;
try {
  context = await launch();
} catch (err) {
  if (!/Executable doesn't exist/.test(String(err))) throw err;
  console.log("First run: downloading the test browser (about 150 MB, once)...");
  execSync("npx playwright install chromium", { stdio: "inherit" });
  context = await launch();
}
if (mock) await installMocks(context);
else if (args.relay) await installRelay(context);

let [worker] = context.serviceWorkers();
worker ??= await context.waitForEvent("serviceworker");
const extId = new URL(worker.url()).host;
for (const p of context.pages()) if (p.url().includes("setup.html")) await p.close();
const site = context.pages()[0] ?? (await context.newPage());
await site.goto(`${base}/${firstPage}`);
const panel = await context.newPage();
await panel.goto(`chrome-extension://${extId}/sidepanel.html`);
await panel.waitForFunction(() => "navi" in window);
await panel.evaluate(() => (window.navi.speaker.muted = true));
const catalog = await panel.evaluate(() => window.navi.models);
const priceOf = (model) => catalog.find((m) => m.id === model)?.price;

// Memory off: every run starts from the same state.
const extraSettings = Object.fromEntries(
  list(args.set, "").map((pair) => {
    const at = pair.indexOf("=");
    const [key, value] = at < 0 ? [pair, "true"] : [pair.slice(0, at), pair.slice(at + 1)];
    return [key, value === "true" ? true : value === "false" ? false : value !== "" && Number.isFinite(Number(value)) ? Number(value) : value];
  }),
);
const baseSettings = { apiKey: keys.anthropic, openaiKey: keys.openai, listenMode: "open", feedback: "minimal", memory: false, maxAgentSteps: Number(args["max-steps"] ?? 20), ...extraSettings };
async function applySettings(extra) {
  await panel.evaluate((s) => chrome.storage.local.set({ settings: s }), { ...baseSettings, ...extra });
  await panel.waitForTimeout(150);
}

let cases = JSON.parse(await readFile(String(args["router-cases"] ?? "bench/router-cases.json"), "utf8"));
let tasks = JSON.parse(await readFile(taskFile, "utf8"));
const memoryCases = JSON.parse(await readFile("bench/memory-cases.json", "utf8"));
const taskFilter = String(args.tasks ?? (args["task-file"] ? "all" : "core"));
if (taskFilter !== "all") {
  const hard = tasks.filter((t) => t.id.startsWith("hard-")).map((t) => t.id);
  const wanted = new Set(taskFilter === "core" ? CORE_TASKS : taskFilter === "hard" ? hard : taskFilter.split(","));
  tasks = tasks.filter((t) => wanted.has(t.id));
}

const skipped = [...new Set([...routerModels, ...agentConfigs.map((a) => a.model)])].filter((m) => !hasKey(m));
const routers = routerModels.filter(hasKey);
const agents = agentConfigs.filter((a) => hasKey(a.model));
if (skipped.length) console.log(`Skipping (no ${[...new Set(skipped.map(providerOf))].join("/")} key): ${skipped.join(", ")}`);
if (!routers.length && !agents.length) {
  console.error("No API keys found. Put ANTHROPIC_API_KEY=... and/or OPENAI_API_KEY=... in a .env file in the repo root.");
  await context.close();
  server.close();
  process.exit(1);
}

// ---- Cost estimate ----
// Rough per-call token counts, measured from Navi's prompts: router ≈ 1.2k in / 25 out; memory update
// ≈ 1k in / 150 out; an agent task ≈ 3 steps and ~20k input tokens (about 60% cache hits), output by effort.
const OUT_BY_EFFORT = { none: 150, low: 900, medium: 2500, high: 6000 };
function estimate(model, kind, effort = "none") {
  const p = priceOf(model);
  if (!p) return Number.NaN;
  if (kind === "router") return (1200 * p.input + 25 * p.output) / 1e6;
  if (kind === "memory") return (1000 * p.input + 150 * p.output) / 1e6;
  return (8000 * p.input + 12000 * p.cachedInput + OUT_BY_EFFORT[effort] * p.output) / 1e6;
}
const money = (usd) => (Number.isFinite(usd) ? (usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`) : "$?");

if (args.check) {
  await runCheck();
} else {
  const plan = [];
  if (suites.has("router")) for (const m of routers) plan.push([`router ${m}`, estimate(m, "router") * cases.length * repeat]);
  if (suites.has("memory")) for (const m of routers) plan.push([`memory ${m}`, estimate(m, "memory") * memoryCases.length * repeat]);
  if (suites.has("agent")) {
    for (const a of agents) plan.push([`agent ${a.label}`, Math.min(budget, estimate(a.model, "agent", a.effort) * tasks.length * repeat)]);
  }
  const total = plan.reduce((sum, [, usd]) => sum + (Number.isFinite(usd) ? usd : 0), 0);
  console.log(`\nEstimated cost (${cases.length} router phrases, ${memoryCases.length} memory updates, ${tasks.length} agent tasks, x${repeat}; each model capped at ${money(budget)}):`);
  for (const [name, usd] of plan) console.log(`  ${name.padEnd(34)} ${money(usd)}`);
  console.log(`  ${"total".padEnd(34)} ~${money(total)}${mock ? " (mock run: nothing is charged)" : ""}\n`);
  if (!args["dry-run"]) {
    const routerRows = suites.has("router") ? await runRouterSuite() : [];
    const memoryRows = suites.has("memory") ? await runMemorySuite() : [];
    const agentRows = suites.has("agent") ? await runAgentSuite() : [];
    await report(routerRows, agentRows, memoryRows);
  }
}

await context.close();
server.close();

// ---- Suites ----
/** One routing call; `before` is the last few commands, e.g. [["scroll down", "ran"]], and what Navi said back. */
async function routeOnce(heard, before = []) {
  const recent = before.map(([said, outcome, reply]) => ({ said, outcome, ...(reply ? { reply } : {}) }));
  return Promise.race([
    panel.evaluate(([t, r]) => window.navi.route(t, r), [heard, recent]),
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 20_000)),
  ]);
}

async function runRouterSuite() {
  // Harness sanity: every expected command must be one Navi's fast path understands.
  for (const c of cases.filter((x) => x.expect === "command")) {
    c.intent = await panel.evaluate((t) => window.navi.parse(t), c.command);
    if (!c.intent) console.warn(`  (router case "${c.heard}": expected command "${c.command}" doesn't parse)`);
  }
  const rows = [];
  for (const model of routers) {
    await applySettings({ routerModel: model });
    let spent = 0;
    for (const c of cases) {
      for (let r = 0; r < repeat; r++) {
        if (spent > budget) break;
        let row;
        try {
          const res = await routeOnce(c.heard, c.before);
          spent += Number.isFinite(res.costUsd) ? res.costUsd : 0;
          const got = res.decision.route === "command" ? await panel.evaluate((t) => window.navi.parse(t), res.decision.command) : null;
          row = {
            model, heard: c.heard, expect: c.expect, route: res.decision.route, command: res.decision.command ?? "",
            routeOk: res.decision.route === c.expect,
            commandOk: c.expect === "command" ? res.decision.route === "command" && sameIntent(c.intent, got) : null,
            ms: res.ms, costUsd: res.costUsd, error: null,
          };
        } catch (err) {
          row = { model, heard: c.heard, expect: c.expect, route: "error", routeOk: false, commandOk: false, ms: null, costUsd: 0, error: String(err.message ?? err).slice(0, 200) };
        }
        rows.push(row);
        const ok = row.routeOk && row.commandOk !== false;
        console.log(`${ok ? "PASS" : "FAIL"}  router ${model.padEnd(18)} ${c.heard.slice(0, 44).padEnd(44)} -> ${row.route}${row.command ? ` "${row.command}"` : ""}${row.ms ? `  ${row.ms} ms` : ""}${row.error ? `  (${row.error})` : ""}`);
      }
    }
    if (spent > budget) console.log(`  ${model}: stopped at the ${money(budget)} budget`);
  }
  return rows;
}

/**
 * One memory update with the real prompt and model: the case's note and conversation go in, and the
 * updated note must keep what it should and drop what it should (page text, secrets, small talk).
 */
async function updateMemoryOnce(c) {
  const t = Date.now();
  const inbox = c.said.map(([said, reply], i) => ({ said, reply, t: t + i }));
  await panel.evaluate(([note, inbox]) => chrome.storage.local.set({ naviMemory: note, naviMemoryInbox: inbox, metrics: [] }), [c.note, inbox]);
  const started = Date.now();
  const note = await Promise.race([
    panel.evaluate(() => chrome.runtime.sendMessage({ type: "navi:test", action: "memory" })),
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 60_000)),
  ]);
  const ms = Date.now() - started;
  const [metric] = await panel.evaluate(async () => (await chrome.storage.local.get("metrics")).metrics ?? []);
  // A failed update leaves the conversation waiting for the next one.
  if (!metric) throw new Error("the update failed (see the extension's console)");
  return { note, ms, costUsd: metric.costUsd };
}

async function runMemorySuite() {
  const rows = [];
  for (const model of routers) {
    await applySettings({ routerModel: model, memory: true });
    let spent = 0;
    for (const c of memoryCases) {
      for (let r = 0; r < repeat; r++) {
        if (spent > budget) break;
        let row;
        try {
          const res = await updateMemoryOnce(c);
          spent += Number.isFinite(res.costUsd) ? res.costUsd : 0;
          const missing = c.keep.filter((re) => !new RegExp(re, "i").test(res.note));
          const kept = c.drop.filter((re) => new RegExp(re, "i").test(res.note));
          row = { model, id: c.id, ok: !missing.length && !kept.length, missing, kept, note: res.note, chars: res.note.length, ms: res.ms, costUsd: res.costUsd, error: null };
        } catch (err) {
          row = { model, id: c.id, ok: false, missing: [], kept: [], note: "", chars: 0, ms: null, costUsd: 0, error: String(err.message ?? err).slice(0, 200) };
        }
        rows.push(row);
        const why = [...row.missing.map((m) => `forgot /${m}/`), ...row.kept.map((k) => `kept /${k}/`)].join(", ");
        console.log(`${row.ok ? "PASS" : "FAIL"}  memory ${model.padEnd(18)} ${c.id.padEnd(26)}${row.ms ? `  ${row.ms} ms  ${money(row.costUsd)}` : ""}${why ? `  (${why})` : ""}${row.error ? `  (${row.error})` : ""}`);
      }
    }
    if (spent > budget) console.log(`  ${model}: stopped at the ${money(budget)} budget`);
  }
  await panel.evaluate(() => chrome.storage.local.remove(["naviMemory", "naviMemoryInbox"]));
  return rows;
}

async function runAgentTask(task) {
  // Tabs an earlier run opened (a search, another site) would carry over and steer this one: close them.
  for (const p of context.pages()) if (p !== site && p !== panel) await p.close().catch(() => undefined);
  await site.bringToFront();
  try {
    await site.goto(/^https?:/.test(task.site) ? task.site : `${base}/${task.site}`);
  } catch (err) {
    // A site that can't be reached (a network that blocks it) isn't Navi's doing, and doesn't end the run.
    return { task: task.id, success: false, paths: "", ms: 0, wallMs: 0, steps: 0, costUsd: 0, reply: "", error: `didn't load: ${String(err.message ?? err).split("\n")[0]}` };
  }
  await site.click("body", { position: { x: 1, y: 1 } }).catch(() => undefined);
  await panel.evaluate(() => window.navi.resetConversation());
  if (args["fresh-thread"]) {
    await panel.evaluate(() => window.navi.run("new conversation", "typed"));
    await panel.waitForFunction(() => !window.navi.busy, null, { timeout: 30_000 });
  }
  const before = await panel.evaluate(() => window.navi.metrics.length);
  const started = Date.now();
  let error = null;
  try {
    for (const command of task.commands) {
      await Promise.race([
        panel.evaluate(([c, s]) => window.navi.run(c, s), [command, source]),
        new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 120_000)),
      ]);
      await panel.waitForFunction(() => !window.navi.busy, null, { timeout: 120_000 });
    }
  } catch (err) {
    error = String(err.message ?? err);
  }
  const wallMs = Date.now() - started;
  await site.waitForTimeout(700); // let smooth scrolling and UI updates settle
  const metrics = await panel.evaluate((n) => window.navi.metrics.slice(n), before);
  const reply = await panel.evaluate(() => window.navi.lastReply());
  let success = false;
  try {
    // A click that opens another page may still be loading 0.7 s later (real sites, through a proxy):
    // the check gets up to 5 s to come true, so slow loading isn't scored as Navi's failure.
    if (task.check.page) {
      success = await site
        .waitForFunction((expr) => Boolean(eval(expr)), task.check.page, { timeout: 5_000 })
        .then(() => true, () => site.evaluate((expr) => Boolean(eval(expr)), task.check.page).catch(() => false));
    }
    if (task.check.reply) success = new RegExp(task.check.reply, "i").test(reply);
  } catch {
    success = false;
  }
  return {
    task: task.id,
    success,
    paths: metrics.map((m) => m.path).join("+"),
    ms: metrics.reduce((sum, m) => sum + m.ms, 0),
    wallMs,
    steps: metrics.reduce((sum, m) => sum + (m.steps ?? 0), 0),
    costUsd: metrics.reduce((sum, m) => sum + (Number.isFinite(m.costUsd) ? m.costUsd : 0), 0),
    reply: reply.slice(0, 400),
    error: error ?? metrics.find((m) => m.error)?.error ?? null,
  };
}

async function runAgentSuite() {
  const rows = [];
  for (const a of agents) {
    await applySettings({ model: a.model, effort: a.effort, routerModel: "off" });
    let spent = 0;
    for (const task of tasks) {
      for (let r = 0; r < repeat; r++) {
        if (spent > budget) break;
        const row = { model: a.label, ...(await runAgentTask(task)) };
        spent += row.costUsd;
        rows.push(row);
        console.log(`${row.success ? "PASS" : "FAIL"}  agent ${a.label.padEnd(20)} ${task.id.padEnd(22)} ${(row.ms / 1000).toFixed(1).padStart(5)} s  ${String(row.steps).padStart(2)} steps  ${money(row.costUsd).padStart(8)}${row.error ? `  (${row.error.slice(0, 120)})` : ""}`);
      }
    }
    if (spent > budget) console.log(`  ${a.label}: stopped at the ${money(budget)} budget`);
  }
  return rows;
}

async function runCheck() {
  console.log("Checking keys and model names (costs about a cent)...\n");
  const listed = await listProviderModels();
  for (const [provider, ids] of Object.entries(listed)) {
    if (typeof ids === "string") {
      console.log(`${provider}: ${ids}`);
      continue;
    }
    const wanted = [...new Set([...routerModels, ...agentConfigs.map((a) => a.model)])].filter((m) => providerOf(m) === provider);
    // Accounts may list a dated ID (some-model-20260101) for an alias that works (some-model).
    const listed = (m) => ids.includes(m) || ids.some((id) => id.startsWith(`${m}-`));
    for (const m of wanted) console.log(`${provider}: ${m} ${listed(m) ? "is available" : "NOT FOUND (check the exact model name)"}`);
    const similar = ids.filter((id) => /gpt-6|opus-5|sonnet-5/.test(id));
    if (similar.length) console.log(`${provider}: related models on your account: ${similar.join(", ")}`);
  }
  for (const m of routers) {
    await applySettings({ routerModel: m });
    try {
      const res = await routeOnce("scroll down a smidge more");
      console.log(`router ${m}: OK -> ${res.decision.route} "${res.decision.command ?? ""}" in ${res.ms} ms, ${money(res.costUsd)}`);
    } catch (err) {
      console.log(`router ${m}: FAILED ${String(err.message ?? err).slice(0, 300)}`);
    }
  }
  const quick = JSON.parse(await readFile("bench/tasks.json", "utf8")).find((t) => t.id === "mail-open");
  for (const a of agents) {
    await applySettings({ model: a.model, effort: a.effort, routerModel: "off", maxAgentSteps: 4 });
    const row = await runAgentTask(quick);
    console.log(`agent ${a.label}: ${row.error ? `FAILED ${row.error.slice(0, 300)}` : `${row.success ? "OK" : "ran but missed the target"} in ${(row.ms / 1000).toFixed(1)} s, ${money(row.costUsd)}`}`);
  }
}

// ---- Scoring helpers ----
function similarity(a, b) {
  if (a === b) return 1;
  const m = a.length;
  const n = b.length;
  if (!m || !n) return 0;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[n] / Math.max(m, n);
}
/** Lowercase words only; "www." and ".com"-style endings are dropped, so "youtube" matches "youtube.com". */
function norm(s) {
  return s
    .toLowerCase()
    .replace(/\bwww\./g, "")
    .replace(/\.(com|org|net|io|co)\b/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Same command: same intent type and fields, allowing small wording differences in free text. */
function sameIntent(a, b) {
  if (!a || !b || a.type !== b.type) return false;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[key];
    const y = b[key];
    if (typeof x === "string" && typeof y === "string") {
      if (similarity(norm(x), norm(y)) < 0.75) return false;
    } else if (JSON.stringify(x) !== JSON.stringify(y)) {
      return false;
    }
  }
  return true;
}

// ---- Report ----
function pct(n, d) {
  return d ? `${Math.round((n / d) * 100)}%` : "-";
}
function quantile(xs, q) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}
function mean(xs) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

async function report(routerRows, agentRows, memoryRows) {
  const out = [`# NaviBench results (${new Date().toISOString().slice(0, 16).replace("T", " ")})${mock ? " (MOCK)" : ""}`, ""];
  const routerStats = (suites.has("router") ? routers : []).map((model) => {
    const rows = routerRows.filter((r) => r.model === model);
    const commands = rows.filter((r) => r.expect === "command");
    return {
      model,
      n: rows.length,
      routeAcc: rows.filter((r) => r.routeOk).length / Math.max(rows.length, 1),
      commandAcc: commands.filter((r) => r.commandOk).length / Math.max(commands.length, 1),
      noiseAcc: rows.filter((r) => r.expect === "ignore" && r.routeOk).length / Math.max(rows.filter((r) => r.expect === "ignore").length, 1),
      p50: quantile(rows.filter((r) => r.ms).map((r) => r.ms), 0.5),
      p95: quantile(rows.filter((r) => r.ms).map((r) => r.ms), 0.95),
      cost: mean(rows.map((r) => r.costUsd ?? 0)),
      errors: rows.filter((r) => r.error).length,
    };
  });
  if (routerStats.length) {
    out.push(
      "## Router",
      "",
      "| Model | Right route | Right command | Ignores chatter | p50 | p95 | Cost per call | Errors |",
      "|---|---|---|---|---|---|---|---|",
      ...routerStats.map(
        (s) =>
          `| ${s.model} | ${pct(s.routeAcc * s.n, s.n)} | ${Math.round(s.commandAcc * 100)}% | ${Math.round(s.noiseAcc * 100)}% | ${s.p50} ms | ${s.p95} ms | ${money(s.cost)} | ${s.errors} |`,
      ),
      "",
    );
  }
  const memoryStats = (suites.has("memory") ? routers : []).map((model) => {
    const rows = memoryRows.filter((r) => r.model === model);
    return {
      model,
      n: rows.length,
      ok: rows.filter((r) => r.ok).length,
      p50: quantile(rows.filter((r) => r.ms).map((r) => r.ms), 0.5),
      cost: mean(rows.map((r) => r.costUsd ?? 0)),
      failed: rows.filter((r) => !r.ok).map((r) => r.id),
    };
  });
  if (memoryStats.length) {
    out.push(
      "## Memory updates",
      "",
      "Each case gives the model a note and a conversation; the new note must keep the user's facts and drop page text, secrets, small talk and Navi's own guesses.",
      "",
      "| Model | Right | Median time | Cost per update | Failed cases |",
      "|---|---|---|---|---|",
      ...memoryStats.map((s) => `| ${s.model} | ${s.ok}/${s.n} (${pct(s.ok, s.n)}) | ${s.p50} ms | ${money(s.cost)} | ${s.failed.join(", ") || "none"} |`),
      "",
    );
  }
  const agentStats = (suites.has("agent") ? agents : []).map((a) => {
    const rows = agentRows.filter((r) => r.model === a.label);
    const ok = rows.filter((r) => r.success);
    const total = rows.reduce((sum, r) => sum + r.costUsd, 0);
    return {
      label: a.label,
      n: rows.length,
      success: ok.length,
      p50: quantile(rows.map((r) => r.ms), 0.5),
      p90: quantile(rows.map((r) => r.ms), 0.9),
      steps: quantile(rows.map((r) => r.steps), 0.5),
      costPerTask: rows.length ? total / rows.length : Number.NaN,
      costPerSuccess: ok.length ? total / ok.length : Number.NaN,
      total,
    };
  });
  if (agentStats.length) {
    out.push(
      "## Agent",
      "",
      "| Model | Success | Median time | p90 time | Median steps | Cost per task | Cost per success | Spent |",
      "|---|---|---|---|---|---|---|---|",
      ...agentStats.map(
        (s) =>
          `| ${s.label} | ${s.success}/${s.n} (${pct(s.success, s.n)}) | ${(s.p50 / 1000).toFixed(1)} s | ${(s.p90 / 1000).toFixed(1)} s | ${s.steps} | ${money(s.costPerTask)} | ${money(s.costPerSuccess)} | ${money(s.total)} |`,
      ),
      "",
    );
  }

  // Projection: the cheapest router within 5 points of the most accurate one, with each agent.
  const best = Math.max(0, ...routerStats.map((s) => s.routeAcc));
  const router = routerStats.filter((s) => s.routeAcc >= best - 0.05).sort((a, b) => a.cost - b.cost)[0];
  if (agentStats.length) {
    out.push(
      `## What ${HOURS} hours of use would cost`,
      "",
      router
        ? `Router: ${router.model} (${pct(router.routeAcc * router.n, router.n)} right, ${money(router.cost)} per call), the cheapest router within 5 points of the most accurate.`
        : "Router: not measured in this run (router cost left out).",
      "",
      `| Agent | ${SCENARIOS.map((s) => `${s.name} (${s.note}): per hour / ${HOURS} h`).join(" | ")} |`,
      `|---|${SCENARIOS.map(() => "---").join("|")}|`,
      ...agentStats.map((a) => {
        const cells = SCENARIOS.map((s) => {
          const hourly = s.agentTasks * a.costPerTask + (router ? s.routerCalls * router.cost : 0);
          return `${money(hourly)} / ${money(hourly * HOURS)}`;
        });
        return `| ${a.label} | ${cells.join(" | ")} |`;
      }),
      "",
      "Assumptions: most commands run on Navi's free fast path; per hour, Light/Typical/Heavy send " +
        SCENARIOS.map((s) => `${s.routerCalls} phrases to the router and ${s.agentTasks} tasks to the agent`).join(", ") +
        ". Benchmark tasks are multi-step, so real average costs may be lower. Your Settings → Usage log records the real cost of every command.",
      "",
    );
  }
  const text = out.join("\n");
  console.log(`\n${text}`);
  await mkdir("bench-results", { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = `bench-results/navibench-${stamp}${mock ? "-mock" : ""}`;
  await writeFile(`${file}.md`, text);
  await writeFile(`${file}.json`, JSON.stringify({ args, routerStats, memoryStats, agentStats, routerRows, memoryRows, agentRows }, null, 2));
  console.log(`Saved ${file}.md and .json`);
}

// ---- Mock APIs (harness test only) ----
// The mock router answers every labeled phrase correctly, so a mock run should score 100%.
/** --show-calls: one line for each AI reply. */
function showCalls(body) {
  let reply;
  try {
    // A streamed reply comes whole in its last event.
    const last = body.split("\n").filter((l) => l.startsWith("data: {")).at(-1);
    reply = JSON.parse(last ? last.slice(6) : body);
    reply = reply.response ?? reply;
  } catch {
    return;
  }
  const parts = (reply.output ?? reply.content ?? []).flatMap((o) =>
    o.type === "function_call" ? [`${o.name} ${o.arguments}`] : o.type === "tool_use" ? [`${o.name} ${JSON.stringify(o.input)}`] : (o.content ?? [o]).map((c) => c.text && `“${c.text}”`).filter(Boolean),
  );
  console.log(`  → ${parts.join("  +  ").slice(0, 600)}`);
}

/** --relay: the browser's requests to the AI providers are made by Node, and the replies handed back. */
async function installRelay(ctx) {
  const DROP = new Set(["host", "content-length", "connection", "content-encoding", "transfer-encoding"]);
  const relay = async (route) => {
    const req = route.request();
    const headers = Object.fromEntries(
      Object.entries(await req.allHeaders()).filter(([name]) => !name.startsWith(":") && !DROP.has(name)),
    );
    try {
      const res = await fetch(req.url(), { method: req.method(), headers, body: req.postDataBuffer() ?? undefined });
      const body = Buffer.from(await res.arrayBuffer());
      const out = Object.fromEntries([...res.headers].filter(([name]) => !DROP.has(name)));
      if (args["show-calls"]) showCalls(body.toString());
      await route.fulfill({ status: res.status, headers: out, body });
    } catch (err) {
      console.warn(`  (relay: ${req.url()} failed: ${String(err.cause ?? err).slice(0, 160)})`);
      await route.abort("failed");
    }
  };
  await ctx.route("https://api.openai.com/**", relay);
  await ctx.route("https://api.anthropic.com/**", relay);
}

async function installMocks(ctx) {
  const labeled = JSON.parse(await readFile("bench/router-cases.json", "utf8"));
  // The mock memory model writes each case's ideal note.
  const remember = (input) => memoryCases.find((c) => String(input).includes(`User: ${c.said[0][0]}`))?.ideal ?? "";
  const answer = (message) => {
    const heard = String(message).match(/Heard: "([\s\S]*)"$/)?.[1];
    const c = labeled.find((x) => x.heard === heard);
    return JSON.stringify(c ? { route: c.expect, command: c.command ?? "" } : { route: "agent", command: "" });
  };
  await ctx.route("https://api.anthropic.com/**", (route) => {
    const body = route.request().postDataJSON();
    const router = !!body.output_config?.format;
    const memory = String(body.system).startsWith("You keep Navi's memory");
    const text = router ? answer(body.messages[0].content) : memory ? remember(body.messages[0].content) : "Mock reply.";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "msg_mock", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn", stop_sequence: null,
        content: [{ type: "text", text }],
        usage: router ? { input_tokens: 1200, output_tokens: 20 } : { input_tokens: 3000, output_tokens: 80, cache_read_input_tokens: 4000 },
      }),
    });
  });
  await ctx.route("https://api.openai.com/**", (route) => {
    const body = route.request().postDataJSON();
    const router = !!body.text?.format;
    const memory = body.prompt_cache_key === "navi-memory";
    const text = router ? answer(body.input) : memory ? remember(body.input) : "Mock reply.";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "resp_mock", status: "completed",
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }],
        usage: router ? { input_tokens: 1200, output_tokens: 20 } : { input_tokens: 7000, output_tokens: 80, input_tokens_details: { cached_tokens: 4000 } },
      }),
    });
  });
}
