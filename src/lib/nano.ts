// Navi Free's model: Chrome's built-in Gemini Nano, on this computer (the Prompt API). Chrome only
// offers it to pages, so it runs in Navi's background page (offscreen document); the worker reaches
// it through a transport set up at startup (see background/navi.ts). The setup and settings pages
// use it directly to check it and download it.

/** "unsupported": this Chrome has no on-device model at all. "silent": Chrome didn't answer when asked. */
export type NanoStatus = "available" | "downloadable" | "downloading" | "unavailable" | "unsupported" | "silent";

export interface NanoRequest {
  /** Instructions (sent once per session; sessions are reused per instruction text). */
  system: string;
  text: string;
  /** JSON Schema the answer must follow. */
  schema?: object;
  /** A JPEG data URL (e.g. a screenshot) to look at along with the text. */
  image?: string;
  /** How long to wait for the answer (a quick check waits less than a chat). */
  answerMs?: number;
}

/** What each status means for the user, and what to do. */
export const NANO_STATUS_TEXT: Record<NanoStatus, string> = {
  available: "Ready on this computer.",
  downloadable: "Needs a one-time download (about 4 GB).",
  downloading: "Downloading…",
  unavailable: "This computer can't run it: it needs about 16 GB of memory or a graphics card with 4 GB, and 22 GB of free disk space.",
  unsupported: "This version of Chrome doesn't include it (Chrome 138 or newer on Windows, macOS, Linux or a Chromebook Plus).",
  silent: "Chrome isn't answering about it right now (it may be updating it). Try again in a minute, or restart Chrome.",
};

/** Chrome answers in milliseconds when it can; some builds and states never answer at all. */
const STATUS_WAIT_MS = 3000;

// ---------- In the worker: requests go to the background page ----------

interface NanoTransport {
  prompt(req: NanoRequest): Promise<string>;
  status(): Promise<NanoStatus>;
}

let transport: NanoTransport | null = null;

export function setNanoTransport(t: NanoTransport) {
  transport = t;
}

export function askNano(req: NanoRequest): Promise<string> {
  if (!transport) return Promise.reject(new Error("Navi's on-device model isn't set up here."));
  return transport.prompt(req);
}

export function nanoStatusRemote(): Promise<NanoStatus> {
  return transport ? transport.status() : Promise.resolve("unsupported");
}

// ---------- In a page: Chrome's Prompt API ----------

/** The bits of Chrome's Prompt API Navi uses (TypeScript's DOM types don't have it yet). */
interface LanguageModelSession {
  prompt(input: unknown, options?: { responseConstraint?: object; signal?: AbortSignal }): Promise<string>;
  clone(): Promise<LanguageModelSession>;
  destroy(): void;
}
interface LanguageModelApi {
  availability(options?: object): Promise<Exclude<NanoStatus, "unsupported" | "silent">>;
  create(options?: object): Promise<LanguageModelSession>;
}

const api = () => (globalThis as { LanguageModel?: LanguageModelApi }).LanguageModel;

const OPTIONS = (image: boolean) => ({
  expectedInputs: [{ type: "text", languages: ["en"] }, ...(image ? [{ type: "image" }] : [])],
  expectedOutputs: [{ type: "text", languages: ["en"] }],
});

/** While Chrome isn't answering, until when to say so at once instead of waiting again for each command. */
let silentUntil = 0;
/** How long a non-answer is remembered (Chrome is asked again meanwhile, and an answer ends it). */
const SILENT_MEMORY_MS = 60_000;

export async function nanoStatus(): Promise<NanoStatus> {
  const lm = api();
  if (!lm) return "unsupported";
  let asked: Promise<NanoStatus>;
  try {
    asked = Promise.resolve(lm.availability(OPTIONS(true)) as Promise<NanoStatus>);
  } catch {
    return "unavailable";
  }
  // Any answer, even a late one, means Chrome is answering again.
  void asked.then(() => (silentUntil = 0), () => (silentUntil = 0));
  // Recently silent: give it a moment (a recovered Chrome answers in milliseconds), not the full wait.
  const waitMs = Date.now() < silentUntil ? 300 : STATUS_WAIT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silent = new Promise<"silent">((resolve) => (timer = setTimeout(() => resolve("silent"), waitMs)));
  try {
    const status = await Promise.race([asked, silent]);
    if (status === "silent" && Date.now() >= silentUntil) silentUntil = Date.now() + SILENT_MEMORY_MS;
    return status;
  } catch {
    return "unavailable";
  } finally {
    clearTimeout(timer);
  }
}

/** Starts (or finishes) the one-time model download; needs a click on the page that calls it. */
export async function downloadNano(onProgress?: (fraction: number) => void): Promise<void> {
  const lm = api();
  if (!lm) throw new Error(NANO_STATUS_TEXT.unsupported);
  const session = await lm.create({
    ...OPTIONS(true),
    monitor(m: EventTarget) {
      m.addEventListener("downloadprogress", (e) => onProgress?.((e as ProgressEvent).loaded));
    },
  });
  session.destroy();
}

/** A ready session per instruction text; each request runs on a copy, so requests don't pile up history. */
const sessions = new Map<string, Promise<LanguageModelSession>>();
/**
 * While any session exists, Chrome keeps Gemini Nano loaded (several GB, much of it on the graphics
 * chip). After this long without a request they're closed, so Chrome can unload it.
 */
const NANO_IDLE_MS = 3 * 60_000;
/**
 * Gemini Nano sometimes never answers (a busy or sleeping graphics chip, a Chrome hiccup). Without a
 * limit, Navi would sit at "Thinking…" forever and the user would hear nothing at all.
 */
const NANO_START_MS = 60_000;
const NANO_ANSWER_MS = 45_000;
const SLOW = "Navi Free's on-device AI didn't answer in time. Try again in a moment; if it keeps happening, restarting Chrome usually fixes it.";

/** `work`, or an error once `ms` pass (calling `onTimeout`, say to stop the work). */
function within<T>(work: Promise<T>, ms: number, onTimeout?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout?.();
      reject(new Error(SLOW));
    }, ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
let idleTimer: ReturnType<typeof setTimeout> | undefined;

/** Closes Navi's Gemini Nano sessions, so Chrome can unload the model. */
export function releaseNano() {
  clearTimeout(idleTimer);
  for (const base of sessions.values()) void base.then((s) => s.destroy()).catch(() => undefined);
  sessions.clear();
}

export async function runNano(req: NanoRequest): Promise<string> {
  const lm = api();
  if (!lm) throw new Error(NANO_STATUS_TEXT.unsupported);
  const status = await nanoStatus();
  if (status !== "available") throw new Error(`Navi Free's on-device AI isn't ready. ${NANO_STATUS_TEXT[status]}`);
  const key = `${req.image ? "image" : "text"}\n${req.system}`;
  let base = sessions.get(key);
  if (!base) {
    const creating = lm.create({ ...OPTIONS(!!req.image), initialPrompts: [{ role: "system", content: req.system }] });
    base = within(creating, NANO_START_MS);
    sessions.set(key, base);
    base.catch(() => {
      sessions.delete(key);
      // A session that arrives after all is closed, so the model can still unload.
      void creating.then((late) => late.destroy()).catch(() => undefined);
    });
  }
  // One that hangs is thrown away, so the next request starts a new one instead of waiting on it again.
  const drop = () => {
    if (sessions.get(key) !== base) return;
    sessions.delete(key);
    void base.then((s) => s.destroy()).catch(() => undefined);
  };
  const session = await within(base.then((b) => b.clone()), NANO_START_MS, drop);
  try {
    const input = req.image
      ? [
          {
            role: "user",
            content: [
              { type: "text", value: req.text },
              { type: "image", value: await (await fetch(req.image)).blob() },
            ],
          },
        ]
      : req.text;
    const stop = new AbortController();
    return await within(
      session.prompt(input, { ...(req.schema ? { responseConstraint: req.schema } : {}), signal: stop.signal }),
      req.answerMs ?? NANO_ANSWER_MS,
      () => {
        stop.abort();
        drop();
      },
    );
  } finally {
    session.destroy();
    clearTimeout(idleTimer);
    idleTimer = setTimeout(releaseNano, NANO_IDLE_MS);
  }
}
