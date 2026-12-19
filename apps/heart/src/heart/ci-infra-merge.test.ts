import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BoardCard, Card, Project } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { inspectionFrom } from "../ci/classify";

afterEach(stopHeart);

const BRANCH = "feat/APP-1-card-app-1";

/** GitHub's answer about run 50378593969: its checkout failed on a GitHub 503 (boros#1421's fixture). */
const checkout503 = () =>
  inspectionFrom(
    JSON.parse(readFileSync(join(import.meta.dirname, "../../test/fixtures/ci/checkout-503.json"), "utf8")),
  );

const shipFast = () =>
  setup(
    {
      respond: (opts) =>
        opts.level === "planner"
          ? `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``
          : opts.level === "investigator"
            ? approve
            : report("done"),
      writes: { "src/feature.ts": "export const feature = 1;\n" },
    },
    undefined,
    { ciProbeMs: 0 },
  );

describe("a card's pull request red on CI infrastructure (boros#1450)", () => {
  it("reruns CI within ci.infraReruns with no new merge session, then blocks with ci_infrastructure", async () => {
    const t = shipFast();
    const project = t.heart.projects.get("app") as Project;
    // CI stays red on the same run and commit, whatever is rerun.
    t.backend.checkStates = Array(50).fill("failure");
    t.backend.ciRecords.set(BRANCH, checkout503());
    const rerun = t.backend.rerunChecks.bind(t.backend);
    let seen: BoardCard | undefined;
    Object.assign(t.backend, {
      rerunChecks: async (...args: Parameters<typeof rerun>) => {
        await rerun(...args);
        if (t.backend.reruns.length === 2)
          seen = (await t.heart.boardView(project)).find((c) => c.title === newCard("APP-1").title);
      },
    });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    const card = () => t.heart.cachedCards("app").find((c: Card) => c.title === newCard("APP-1").title);
    await until(() => card()?.status === "blocked");
    const id = card()?.id ?? "";

    expect(t.backend.reruns.filter((b) => b === BRANCH)).toHaveLength(3);
    // A merge phase resumes after each CI wait it holds (the timeline pauses it meanwhile): a merge session is a
    // merge start that is not such a resume.
    const phases = t.heart.d.db
      .all<{ data: string }>(
        "SELECT data FROM events WHERE kind = 'card.phase_changed' AND card = ? ORDER BY seq",
        id,
      )
      .map((r) => JSON.parse(r.data) as { phase: string; state: string });
    const mergeSessions = phases.filter(
      (p, i) =>
        p.phase === "merge" &&
        p.state === "started" &&
        !(phases[i - 1]?.phase === "ci" && phases[i - 1]?.state === "ended"),
    );
    expect(mergeSessions).toHaveLength(1);
    expect(phases.filter((p) => p.phase === "ci" && p.state === "started")).toHaveLength(1);
    expect(t.heart.recovery.get("app", id)?.cause).toBe("ci_infrastructure");
    expect(seen?.waiting?.reason).toBe("CI failed on GitHub infrastructure, rerunning (2/3)");
  });

  it("shows a card blocked with ci_infrastructure with that cause", async () => {
    const t = shipFast();
    const project = t.heart.projects.get("app") as Project;
    t.backend.checkStates = Array(50).fill("failure");
    t.backend.ciRecords.set(BRANCH, checkout503());
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    const blocked = () =>
      t.heart
        .cachedCards("app")
        .find((c: Card) => c.title === newCard("APP-1").title && c.status === "blocked");
    await until(() => blocked() !== undefined);
    const shown = (await t.heart.boardView(project)).find((c) => c.id === blocked()?.id);
    expect(shown?.attemptNote).toContain("cause ci_infrastructure");
    expect(shown?.attemptNote).toContain("CI failed on GitHub infrastructure (network)");
    expect(shown?.attemptNote).toContain("stayed red after 3 reruns");
  });
});
