import type { EventName } from "@boros/shared";
import { describe, expect, it } from "vitest";
import type { CiVerdict } from "../ci/classify";
import {
  type DiagnosisDeps,
  groupFailures,
  type MainReading,
  runDiagnosis,
  testFixDraft,
} from "./breaker-diagnosis";
import { TEST_FIX_TITLE } from "./breakers";
import { Safety } from "./safety";

const MIN = 60_000;
const SHA = "a".repeat(40);

/** A Safety on a kv map with the shipped thresholds, and fakes for what a diagnosis acts with. */
function setup(main: MainReading | (() => MainReading)) {
  let now = Date.parse("2026-12-12T10:00:00Z");
  const kv = new Map<string, string>();
  const notifications: Array<{ event: EventName; title: string; body: string }> = [];
  const safety = new Safety({
    kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
    now: () => new Date(now),
    settings: () => ({
      breakers: {
        codeFailureCards: 3,
        sameFailureCards: 2,
        windowMinutes: 60,
        coolDownMinutes: 30,
        maxCoolDownMinutes: 240,
        scopedHold: true,
        diagnosisRetryMinutes: 10,
      },
    }),
    projects: () => ["app"],
    running: () => [],
    abort: () => {},
    eating: () => false,
    resumeEat: () => {},
    record: () => {},
    notify: (event, title, body) => notifications.push({ event, title, body }),
    changed: () => {},
  });
  const acts = {
    incidents: [] as Array<{ repo: string; sha: string }>,
    fixes: [] as Array<{ test: string; cards: string[] }>,
    heads: [] as string[],
    reads: 0,
  };
  const deps: DiagnosisDeps = {
    now: () => new Date(now),
    breakers: safety.breakers,
    retryMinutes: () => 10,
    readMain: async () => {
      acts.reads++;
      return typeof main === "function" ? main() : main;
    },
    openMainIncident: async (_p, repo, sha) => {
      acts.incidents.push({ repo, sha });
      return "FIX-9";
    },
    fileTestFix: async (_p, f) => {
      acts.fixes.push({ test: f.test, cards: f.cards });
      return "FIX-7";
    },
    wakeHead: (_p, brief) => acts.heads.push(brief),
  };
  const fail = (id: string, ...tests: string[]) =>
    safety.verdict(
      "app",
      { id, repo: "web", writeScope: [`src/${id}/**`] },
      tests.length > 0
        ? { kind: "code", failing: tests, signature: tests.join("|"), startedAt: null, named: "tests" }
        : { kind: "code", failing: ["ci › test"], signature: "ci", startedAt: null, named: "jobs" },
    );
  const later = (ms: number) => {
    now += ms;
  };
  return { safety, deps, acts, notifications, fail, later };
}

const read = (verdict: CiVerdict): MainReading => ({ kind: "read", repo: "web", sha: SHA, verdict });
const code = (...failing: string[]): CiVerdict => ({
  kind: "code",
  failing,
  signature: failing.join("|"),
  startedAt: null,
  named: "tests",
});
const diagnosisNote = <N extends { title: string; body: string }>(n: N[]): N[] =>
  n.filter((x) => x.title === "app: circuit breaker diagnosed");

describe("groupFailures", () => {
  it("groups failures by signature, the largest group first", () => {
    const groups = groupFailures([
      { card: "A-1", at: "", tests: ["src/x.test.ts > x"], repo: "web", scope: [] },
      { card: "A-2", at: "", tests: ["src/x.test.ts > x", "src/y.test.ts > y"], repo: "web", scope: [] },
      { card: "A-3", at: "", tests: [], repo: "web", scope: [] },
    ]);
    expect(groups.map((g) => [g.signature, g.cards])).toEqual([
      ["src/x.test.ts > x", ["A-1", "A-2"]],
      ["src/y.test.ts > y", ["A-2"]],
      ["jobs and steps (no test named)", ["A-3"]],
    ]);
  });
});

describe("the FIX card of a test failing on several cards (FIX-264)", () => {
  const files = [
    "package.json",
    "apps/heart/package.json",
    "apps/heart/src/heart/x.test.ts",
    "apps/heart/src/heart/x.ts",
    "apps/ui/src/main.tsx",
  ];
  const draft = (test: string) =>
    testFixDraft({ project: "app", repo: "web", test, cards: ["A-1", "A-2"], sha: SHA, files });

  it("scopes the card to the test's path from the repository root when the job ran in a package folder", () => {
    const card = draft("src/heart/x.test.ts > x > works");
    expect(card.writeScope).toEqual(["apps/heart/src/heart/x.test.ts"]);
    expect(card.description).not.toContain("was not found");
  });

  it("files the card with the closest existing folder and says so when no file matches the path", () => {
    const card = draft("src/heart/gone.test.ts > gone");
    expect(card.writeScope).toEqual(["apps/heart/src/heart/**"]);
    expect(card.description).toContain("`src/heart/gone.test.ts` was not found in the repository");
    expect(card.description).toContain("apps/heart/src/heart/**");
    const nowhere = draft("lib/none/y.test.ts > y");
    expect(nowhere.writeScope).toEqual(["lib/none/y.test.ts"]);
    expect(nowhere.description).toContain("`lib/none/y.test.ts` was not found in the repository");
  });
});

describe("an open circuit breaker's diagnosis (FIX-249)", () => {
  it("opens main's incident with its fix card when main fails the same test, and notifies the diagnosis and the action", async () => {
    const t = setup(read(code("src/shared.test.ts > works")));
    t.fail("A-1", "src/shared.test.ts > works");
    t.fail("A-2", "src/shared.test.ts > works");
    expect(t.safety.breakers.view("app").state).toBe("open");
    const d = await runDiagnosis("app", t.deps);
    expect(d?.kind).toBe("main_red");
    expect(t.acts.incidents).toEqual([{ repo: "web", sha: SHA }]);
    // The incident's fix is the breaker's one try, at once.
    expect(t.safety.breakers.view("app")).toMatchObject({ state: "half_open", trial: "FIX-9" });
    const [note] = diagnosisNote(t.notifications);
    expect(note?.event).toBe("breaker.opened");
    expect(note?.body).toMatch(
      /^Diagnosis: main of web fails src\/shared\.test\.ts > works .*Action: .*FIX-9/,
    );
  });

  it("files a FIX card naming the test when main is green and the same test fails on several cards", async () => {
    const t = setup(read({ kind: "success" }));
    t.fail("A-1", "src/shared.test.ts > works");
    t.fail("A-2", "src/shared.test.ts > works");
    const d = await runDiagnosis("app", t.deps);
    expect(d?.kind).toBe("same_test");
    expect(t.acts.fixes).toEqual([{ test: "src/shared.test.ts > works", cards: ["A-1", "A-2"] }]);
    expect(t.acts.incidents).toEqual([]);
    expect(diagnosisNote(t.notifications)[0]?.body).toMatch(
      /^Diagnosis: src\/shared\.test\.ts > works fails on 2 cards \(A-1, A-2\) while main of web is green.*Action: FIX-7 fixes the test/,
    );
  });

  it("waits and diagnoses again when CI did not run on main (infrastructure)", async () => {
    let verdict: CiVerdict = {
      kind: "infrastructure",
      cause: "no_runner",
      detail: "no runner picked the jobs",
      action: "",
      signature: "infra",
      startedAt: null,
    };
    const t = setup(() => read(verdict));
    t.fail("A-1", "src/shared.test.ts > works");
    t.fail("A-2", "src/shared.test.ts > works");
    expect((await runDiagnosis("app", t.deps))?.kind).toBe("infrastructure");
    expect(diagnosisNote(t.notifications)[0]?.body).toMatch(
      /^Diagnosis: CI did not run on main of web .*no runner.*Action: waiting for CI; boros reads main again at/,
    );
    // Not before the retry delay.
    expect(await runDiagnosis("app", t.deps)).toBeNull();
    expect(t.acts.reads).toBe(1);
    verdict = { kind: "success" };
    t.later(10 * MIN);
    expect((await runDiagnosis("app", t.deps))?.kind).toBe("same_test");
    expect(t.acts.reads).toBe(2);
  });

  it("wakes the head with the grouped failures when the cause is unclear", async () => {
    const t = setup(read({ kind: "success" }));
    t.fail("A-1", "src/a.test.ts > a");
    t.fail("A-2", "src/b.test.ts > b");
    t.fail("A-3");
    expect(t.safety.breakers.view("app").state).toBe("open");
    expect((await runDiagnosis("app", t.deps))?.kind).toBe("unclear");
    expect(t.acts.heads).toHaveLength(1);
    expect(t.acts.heads[0]).toContain("- web: src/a.test.ts > a: on A-1");
    expect(t.acts.heads[0]).toContain("- web: jobs and steps (no test named): on A-3");
    expect(diagnosisNote(t.notifications)[0]?.body).toMatch(
      /^Diagnosis unclear: main of web is green .*Action: the head was woken/,
    );
  });

  it("diagnoses nothing while main's CI is still running, and reads it again after the retry delay", async () => {
    const t = setup(read({ kind: "pending" }));
    t.fail("A-1", "src/shared.test.ts > works");
    t.fail("A-2", "src/shared.test.ts > works");
    expect(await runDiagnosis("app", t.deps)).toBeNull();
    expect(diagnosisNote(t.notifications)).toEqual([]);
    expect(t.safety.breakers.dueDiagnosis("app")).toBeNull();
    t.later(10 * MIN);
    expect(t.safety.breakers.dueDiagnosis("app")).not.toBeNull();
  });
});

describe("the FIX card filed for a test failing on several cards (sweep #21, #30)", () => {
  const draft = testFixDraft({ project: "app", repo: "app", test: "a > b", cards: ["X-1", "X-2"], sha: SHA });

  it("is titled with the prefix the breakers recognise it by", () => {
    expect(draft.title).toBe(`${TEST_FIX_TITLE}a > b`);
  });

  it("never writes 'the checks pass' as an acceptance criterion", () => {
    for (const criterion of draft.acceptance) expect(criterion).not.toMatch(/CI is green|checks pass/i);
  });
});
