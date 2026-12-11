import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, git, newCard, report, setup, stopHeart } from "../../test/heart-setup";

const FIXTURE = join(import.meta.dirname, "../../test/fixtures/docscope");
const isVerifier = (instructions: string) => instructions.includes("You are the boros review verifier");
const GUIDE = "docs/guide.md";
const NEW_ADR = "docs/adr/0002-retry-five-times.md";

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

const verdict = (v: Record<string, unknown>) => `\`\`\`boros-verdict\n${JSON.stringify(v)}\n\`\`\``;

/**
 * One card (scope config/**) over the fixture repository. Its fang raises the retry limit on its first turn; `fang`
 * says what each of its turns writes and reports, `chew` what each review answers.
 */
async function docSetup(
  opts: {
    card?: Record<string, unknown>;
    fang?: (turn: number) => { writes?: Record<string, string>; extra?: Record<string, unknown> };
    chew?: (review: number) => string;
  } = {},
) {
  const heard: string[] = [];
  let reviews = 0;
  const t = setup({
    respond: (o, text) => {
      if (o.level === "planner") {
        const card = newCard("APP-1", { writeScope: ["config/**"], ...opts.card });
        return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [card] })}\n\`\`\``;
      }
      if (isVerifier(o.instructions))
        return '```boros-verification\n{"findings":[{"finding":1,"confirmed":true,"why":"stale"}]}\n```';
      if (o.level === "investigator") return opts.chew?.(reviews++) ?? approve;
      const turn = heard.push(text) - 1;
      const step = opts.fang?.(turn) ?? {};
      const writes = {
        ...(turn === 0 ? { "config/settings.yaml": "jobs:\n  retryLimit: 5\n  queueName: default\n" } : {}),
        ...step.writes,
      };
      for (const [path, content] of Object.entries(writes)) write(o.cwd, path, content);
      return report("done", { lessons: [], ...step.extra });
    },
  });
  cpSync(FIXTURE, t.code, { recursive: true });
  write(t.code, ".claude/rules/lessons.md", "- Keep retryLimit low\n");
  git(t.code, "add", "-A");
  git(t.code, "commit", "-qm", "fixture");
  await createCards(t.heart, []);
  await t.heart.command("app", "bite");
  await t.heart.idle();
  const card = t.backend.cards.get("app/APP-1");
  const branch = git(t.code, "branch", "--list", "*APP-1*", "--format=%(refname:short)").trim();
  const onBranch = (path: string) => git(t.code, "show", `${branch}:${path}`);
  const comments = t.backend.comments.map((c) => c.body);
  const instructions = (level: string) =>
    t.fake.sessions
      .filter((s) => s.level === level && !isVerifier(s.instructions))
      .map((s) => s.instructions);
  return { ...t, heard, card, comments, instructions, onBranch };
}

const UPDATED = "# Guide\n\nA failed job is tried `retryLimit` times (5) before it is reported.\n";

afterEach(() => stopHeart());

describe("a card that changes behaviour and the docs that describe it", () => {
  it("adds the docs its text points at to the scope before the fang starts, never lessons.md", async () => {
    const t = await docSetup({ card: { acceptance: ["`retryLimit` is 5"] } });
    expect(t.card?.writeScope).toEqual(["config/**", GUIDE]);
    const widened = t.comments.filter((c) => c.startsWith("### scope widened for docs"));
    expect(widened).toHaveLength(1);
    expect(widened[0]).toContain(`Added: ${GUIDE}`);
    const fang = t.instructions("executor")[0];
    expect(fang).toContain("## Docs this card must keep true");
    expect(fang).toContain(`- ${GUIDE} (mentions retryLimit)`);
    expect(t.card?.status).toBe("done");
  });

  it("adds them after the diff, and lets the doc the fang already updated through the scope check", async () => {
    const t = await docSetup({ fang: () => ({ writes: { [GUIDE]: UPDATED } }) });
    expect(t.card?.writeScope).toEqual(["config/**", GUIDE]);
    expect(t.comments.some((c) => c.startsWith("### scope widened for docs"))).toBe(true);
    expect(t.card?.status).toBe("done");
    expect(t.onBranch(GUIDE)).toBe(UPDATED);
  });

  it("has the reviewer check the docs, and the fang fixes a stale one in the same pull request", async () => {
    const stale = {
      severity: "blocking",
      file: GUIDE,
      line: 3,
      summary: "the guide still says 3",
      evidence: "tried `retryLimit` times (3)",
    };
    const t = await docSetup({
      chew: (review) =>
        review === 0
          ? verdict({ verdict: "changes", findings: [stale] })
          : verdict({ verdict: "approve", previous: [{ finding: 1, state: "resolved" }], findings: [] }),
      fang: (turn) => (turn === 1 ? { writes: { [GUIDE]: UPDATED } } : {}),
    });
    const chew = t.instructions("investigator")[0];
    expect(chew).toContain("## Docs that mention what this change touches");
    expect(chew).toContain(`- ${GUIDE} (mentions`);
    expect(t.heard[1]).toContain("the guide still says 3");
    expect(t.backend.prs).toHaveLength(1);
    expect(t.onBranch(GUIDE)).toBe(UPDATED);
    expect(t.card?.status).toBe("done");
  });

  it("refuses a follow-up card for drift of its own change and tells the fang to fix it here", async () => {
    const drift = { title: "Guide is stale", path: GUIDE, detail: "It still says 3.", kind: "docs" };
    const t = await docSetup({
      fang: (turn) => (turn === 0 ? { extra: { findings: [drift] } } : { writes: { [GUIDE]: UPDATED } }),
    });
    expect(t.heard[1]).toContain("fix it here: the file is in your scope");
    expect(t.heard[1]).toContain(`- ${GUIDE}: Guide is stale. It still says 3.`);
    expect([...t.backend.cards.keys()]).toEqual(["app/APP-1"]);
    expect(t.onBranch(GUIDE)).toBe(UPDATED);
    expect(t.card?.status).toBe("done");
  });

  it("still files drift of a doc the change does not touch", async () => {
    const drift = { title: "Other is stale", path: "docs/other.md", detail: "Old.", kind: "bug" };
    const t = await docSetup({ fang: () => ({ extra: { findings: [drift] } }) });
    expect(t.heard).toHaveLength(1);
    expect(t.backend.cards.size).toBe(2);
  });

  it("lets a new ADR supersede an accepted one, which stays as it was", async () => {
    const adr = "# 0002. Five tries\n\n- Status: accepted\n- Supersedes: 0001\n\n`jobs.retryLimit` is 5.\n";
    const t = await docSetup({ fang: () => ({ writes: { [GUIDE]: UPDATED, [NEW_ADR]: adr } }) });
    expect(t.card?.writeScope).toContain(NEW_ADR);
    expect(t.card?.writeScope).not.toContain("docs/adr/0001-retry-three-times.md");
    expect(t.instructions("investigator")[0]).toContain("Accepted ADRs that mention them");
    expect(t.card?.status).toBe("done");
  });

  it("stops a card that edits an accepted ADR", async () => {
    const t = await docSetup({
      fang: () => ({
        writes: { "docs/adr/0001-retry-three-times.md": "# 0001\n\n- Status: accepted\n\n5.\n" },
      }),
    });
    expect(t.card?.status).toBe("blocked");
    expect(t.comments.join("\n")).toContain("outside the write scope: docs/adr/0001-retry-three-times.md");
  });
});
