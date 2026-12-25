import { type CommitId, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "./project.ts";
import { runUntilIdle } from "./run.ts";
import { FakeChecks } from "./testing/checks.ts";
import { handClock } from "./testing/clocks.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { runPastPauses } from "./testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "./testing/requests.ts";

const project = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop" },
});
const askedAgainOnce = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 1 } });

describe("a new round on the same files and the same trunk, with checks at the remote", () => {
  it("meets the refusal that the forge already gave to that commit, so the refusal counts", async () => {
    const checks = new FakeChecks();
    let refused: CommitId | undefined;
    checks.onChecks = (commit) => {
      refused ??= commit;
      return commit === refused
        ? { kind: "failed", gate: "verify", detail: "2 tests failed" }
        : { kind: "passed" };
    };
    const app = testApplication({ project, checks, policy: askedAgainOnce });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    const kinds = (await historyOf(app, stream)).map((event) => event.body.type);
    expect(kinds.filter((kind) => kind === "GatesAskedAgain")).toHaveLength(1);
    expect(kinds.filter((kind) => kind === "GatesFailed")).toHaveLength(1);
    const candidates = app.world.candidates.taken.map((taken) => taken.commit);
    expect(new Set(candidates).size).toBe(3);
    const [first, again, repaired] = checks.judged;
    expect(checks.judged).toHaveLength(3);
    expect(again).toBe(first);
    expect(repaired).not.toBe(first);
    expect(app.world.candidates.offered).toEqual(checks.judged);
  });

  it("is not judged afresh when nothing judged that commit, until the trunk moves", async () => {
    const clock = handClock();
    const checks = new FakeChecks();
    let unjudged: CommitId | undefined;
    checks.onChecks = (commit) => {
      unjudged ??= commit;
      if (commit === unjudged) throw new Error("The checks at the remote did not judge the commit.");
      return { kind: "passed" };
    };
    const app = testApplication({ project, checks, clock });
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });

    clock.advance(TEST_POLICY.revisit.afterMinutes * MS_PER_MINUTE);
    await runPastPauses(app, clock);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(app.world.candidates.taken).toHaveLength(2);
    expect(new Set(checks.judged)).toEqual(new Set([unjudged]));

    app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    clock.advance(TEST_POLICY.revisit.afterMinutes * MS_PER_MINUTE);
    await runPastPauses(app, clock);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(new Set(checks.judged).size).toBeGreaterThan(1);
  });
});
