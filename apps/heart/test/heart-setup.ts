/** The heart under test with fake agents and real git, shared by the heart test files (HEART-106). */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Card } from "@boros/shared";
import { type CardsBackend, MemoryBackend } from "../src/core/backend";
import { Db } from "../src/db/database";
import { Heart, type HeartDeps } from "../src/heart";
import { borosPaths } from "../src/paths";
import type { LockfileExec } from "../src/pipeline/recovery";
import { FakeAdapter, type FakeScript } from "../src/runtimes/fake";
import { SettingsStore } from "../src/settings/store";
import { tempDir } from "./temp";

export const brain = join(import.meta.dirname, "../../../brain");
export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString();

export const report = (status: string, extra: Record<string, unknown> = {}) =>
  `Working on it.\n\`\`\`boros-report\n${JSON.stringify({ status, summary: "did it", decisions: ["used X"], lessons: ["remember Y"], ...extra })}\n\`\`\``;
export const approve = '```boros-verdict\n{"verdict":"approve","findings":[]}\n```';

/**
 * Wait for a condition instead of a fixed delay: real git is slower on some machines. Throws when it never holds, so a
 * test fails where it waited. The default fits a loaded CI runner and stays below the suite's 60 s test timeout.
 */
export async function until(cond: () => boolean, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() >= deadline)
      throw new Error(`until() timed out after ${timeoutMs} ms waiting for: ${cond}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/**
 * Wait for a condition like `until`, with a richer error when it never holds: it says what was awaited and, from
 * `state`, what the heart looked like at the deadline, so a Linux-only timeout shows where the run stood (FIX-164).
 */
export async function waitFor(
  what: string,
  cond: () => boolean,
  opts: { timeoutMs?: number; state?: () => unknown } = {},
): Promise<void> {
  const started = Date.now();
  const deadline = started + (opts.timeoutMs ?? 45_000);
  while (!cond()) {
    if (Date.now() >= deadline) {
      const state = opts.state ? `\n${JSON.stringify(opts.state(), null, 1)}` : "";
      throw new Error(`Timed out after ${Date.now() - started} ms waiting for ${what}.${state}`);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

export type HeartUpdate = NonNullable<ConstructorParameters<typeof Heart>[0]["update"]>;

let heart: Heart | null = null;

/** How long stopHeart() waits for the heart's work to end: a hung fang never does, and must not hold the test. */
const STOP_WAIT_MS = 100;

/**
 * Stops the heart the last setup() started: every test file calls it after each test. The heart stops at once; the
 * returned promise ends when its running cards and background work have (FIX-219), so nothing of it writes into a
 * folder the file's teardown removed. A caller that restarts the heart need not wait for it.
 */
export async function stopHeart(): Promise<void> {
  const h = heart;
  if (!h) return;
  h.stop();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, STOP_WAIT_MS);
  });
  try {
    await Promise.race([h.idle().catch(() => {}), limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** Makes `h` the heart stopHeart() stops: for a test that starts another heart (a restart). */
export function replaceHeart(h: Heart): void {
  heart = h;
}

export function setup(
  script: FakeScript,
  referenceUrl?: (github: string) => string,
  extra: {
    researchTokenCap?: number;
    freeDiskGb?: number;
    agentTempDirs?: string[];
    now?: () => Date;
    /** The boros checkout the heart runs from (default: this repository, never updated). */
    repoDir?: string;
    update?: HeartUpdate;
    /** Used by the heart instead of the in-memory backend. */
    backend?: CardsBackend;
    lockfileExec?: LockfileExec;
    /** How often the tick probes CI health (default: the heart's). */
    ciProbeMs?: number;
    /** How the heart probes the internet (FIX-77). */
    connectivity?: { probe: () => Promise<boolean>; probeEveryMs?: number };
    /** boros's own releases (HEART-64): absent, boros cuts none. */
    release?: HeartDeps["release"];
    /** Runs the heart's sessions outside it (ADR 0058). */
    supervisor?: HeartDeps["supervisor"];
    /** How long approval requests wait to be told together (FIX-57). */
    approvalBatchMs?: number;
    /**
     * Test merge queue batches together on the merge queue branch (FIX-57). Off by default: the in-memory backend
     * shows no CI on refs, which the queue reads as CI that did not run and waits on.
     */
    combinedCi?: boolean;
  } = {},
) {
  const root = tempDir("e2e");
  const env = {
    BOROS_HOME: join(root, "home"),
    BOROS_DEV_ROOT: join(root, "Dev"),
    BOROS_SETTINGS_DIR: join(root, "Dev/boros-settings"),
    BOROS_REPO_DIR: join(import.meta.dirname, "../../.."),
    BOROS_PREY_DIR: join(import.meta.dirname, "fixtures/prey"),
  };
  // The brain stays this repository's: only the checkout the heart updates is replaced.
  const paths = { ...borosPaths(env), ...(extra.repoDir ? { repo: extra.repoDir } : {}) };
  const code = join(root, "Dev/app");
  mkdirSync(join(code, "src"), { recursive: true });
  writeFileSync(join(code, "README.md"), "# app\n");
  git(code, "init", "-q", "-b", "main");
  git(code, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "init", "--allow-empty");
  git(code, "add", "-A");
  git(code, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "readme");
  git(code, "config", "user.name", "t");
  git(code, "config", "user.email", "t@t");

  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(paths.settingsRepo, "settings.yaml"),
    changelogFile: join(paths.settingsRepo, "changelog.jsonl"),
  });
  settings.update({
    runtimes: { fake: { enabled: true } },
    roles: {
      head: [{ runtime: "fake", tier: "reasoning" }],
      fang: [{ runtime: "fake", tier: "standard" }],
      chew: [{ runtime: "fake", tier: "reasoning" }],
      planning: [{ runtime: "fake", tier: "reasoning" }],
      judge: [{ runtime: "fake", tier: "reasoning" }],
    },
    // These tests change the in-memory backend behind the heart's back: every read reconciles.
    github: { reconcileSeconds: 0 },
    // Tests start sessions far faster than real work: the start limiter (HEART-167) never holds them unless a test
    // sets its own limits.
    sessions: { startsPerMinute: 1000, maxConcurrent: 1000 },
  });
  const fake = new FakeAdapter(script);
  const backend = new MemoryBackend();
  const db = new Db(":memory:");
  const logged: string[] = [];
  heart = new Heart({
    log: { warn: (m: string) => logged.push(`warn ${m}`) },
    paths,
    db,
    settings,
    backend: extra.backend ?? backend,
    adapters: { fake },
    signals: () => ({
      cpu: 0.1,
      memory: 0.1,
      rateLimitedRecently: false,
      mergeQueue: 0,
      freeDiskGb: extra.freeDiskGb ?? 100,
    }),
    quotaMarginMs: 0,
    // Never restart the test process, whatever this repository's checkout does.
    update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY, ...extra.update },
    referenceUrl,
    checksPollMs: 1,
    // Approval requests are told together within this window; a combined branch with no CI counts as such at once.
    approvalBatchMs: extra.approvalBatchMs ?? 0,
    queueNoneGraceMs: 0,
    combinedCi: extra.combinedCi ?? false,
    researchTokenCap: extra.researchTokenCap,
    ...(extra.lockfileExec ? { lockfileExec: extra.lockfileExec } : {}),
    ...(extra.ciProbeMs !== undefined ? { ciProbeMs: extra.ciProbeMs } : {}),
    // Never the runtime's real temporary folders.
    agentTempDirs: extra.agentTempDirs ?? [],
    now: extra.now,
    ...(extra.connectivity ? { connectivity: extra.connectivity } : {}),
    ...(extra.release ? { release: extra.release } : {}),
    ...(extra.supervisor ? { supervisor: extra.supervisor } : {}),
  });
  heart.projects.upsert({
    slug: "app",
    name: "App",
    repos: [{ name: "web", path: code, github: "me/app" }],
  });
  return { heart, backend, fake, code, root, db, settings, paths, logged };
}

export const newCard = (id: string, extra: Partial<Card> = {}) => ({
  id,
  title: `Card ${id}`,
  repo: "web",
  type: "feat",
  risk: "low",
  version: "v1",
  skills: ["implement-card"],
  dependsOn: [],
  consumes: [],
  produces: [],
  writeScope: ["src/**"],
  tokenBudget: 300000,
  acceptance: ["it works"],
  ...extra,
});

/** Whether a session's chat holds a message containing `text`. */
export function chatSays(h: Heart, sessionId: string, text: string): boolean {
  return h.sessions.messages(sessionId).some((m) => m.text.includes(text));
}

export async function createCards(h: Heart, cards: unknown[]) {
  const head = h.head("app");
  // The fake head answers "plan" with an action block (see scripts below); it runs at once (ADR 0026).
  await h.chat(head.id, "plan");
  return { head, cards };
}
