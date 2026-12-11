import { Card, type Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { Judge, type JudgeDeps } from "../judge/judge";
import type { TurnResult } from "../sessions/manager";
import {
  approvalOf,
  approvalQuestion,
  parseRemedy,
  proposeRemedy,
  type RemedyAsk,
  type RescueSessionDeps,
  rescuePrompt,
} from "./remedy";

const project: Project = {
  slug: "app",
  name: "App",
  repos: [{ name: "web", path: "/nowhere", github: "me/app" }],
};

const card = Card.parse({
  id: "APP-1",
  title: "Card APP-1",
  project: "app",
  repo: "web",
  type: "fix",
  risk: "low",
  status: "blocked",
  version: "v1",
  skills: [],
  dependsOn: [],
  consumes: [],
  produces: [],
  writeScope: ["src/**"],
  tokenBudget: 100_000,
  acceptance: ["it works"],
  createdAt: "2026-12-01T00:00:00.000Z",
});

const ask: RemedyAsk = {
  project,
  card,
  situation: "no_changes",
  why: "No changes were produced.",
  allowed: ["split", "cancel", "ask"],
  fallback: "split",
};

const turn = (text: string, extra: Partial<TurnResult> = {}): TurnResult => ({
  text,
  isError: false,
  costUsd: 0,
  tokens: 0,
  ...extra,
});

const block = (remedy: string, reason = "the card mixes two unrelated changes") =>
  `I read the branch.\n\n\`\`\`boros-remedy\n${JSON.stringify({ remedy, reason })}\n\`\`\``;

/** A rescue session that answers with these turns, recording what it was sent and whether it ended. */
function rescue(answer: TurnResult | Error) {
  const sent: string[] = [];
  const started: Array<{ role: string; level: string; allowWebSearch: boolean }> = [];
  let ended = 0;
  const d: RescueSessionDeps = {
    sessions: {
      start: (spec) => {
        started.push({ role: spec.role, level: spec.level, allowWebSearch: spec.allowWebSearch });
        return { id: "rescue-1" } as ReturnType<RescueSessionDeps["sessions"]["start"]>;
      },
      send: async (_id, text) => {
        sent.push(text);
        if (answer instanceof Error) throw answer;
        return answer;
      },
      end: () => {
        ended++;
      },
    },
    warn: () => {},
  };
  return { d, sent, started, ended: () => ended };
}

describe("autopilot rescue remedy choice", () => {
  it("asks a read-only rescue session and returns its proposal among the allowed remedies", async () => {
    const r = rescue(turn(block("cancel", "obsolete since FIX-9")));
    const proposal = await proposeRemedy(r.d, ask);
    expect(proposal).toEqual({ remedy: "cancel", reason: "obsolete since FIX-9" });
    expect(r.started).toEqual([{ role: "rescue", level: "investigator", allowWebSearch: false }]);
    expect(r.sent[0]).toContain("No changes were produced.");
    expect(r.sent[0]).toContain("split: split the card");
    expect(r.sent[0]).not.toContain("rewrite: retry the card");
    expect(r.ended()).toBe(1);
  });

  it("returns no proposal for a remedy outside the allowed ones, a missing block or a failed session", async () => {
    expect(await proposeRemedy(rescue(turn(block("rewrite"))).d, ask)).toBeNull();
    expect(await proposeRemedy(rescue(turn("I am not sure.")).d, ask)).toBeNull();
    expect(await proposeRemedy(rescue(turn(block("split"), { isError: true })).d, ask)).toBeNull();
    const crashed = rescue(new Error("no adapter"));
    expect(await proposeRemedy(crashed.d, ask)).toBeNull();
    expect(crashed.ended()).toBe(1);
  });

  it("reads the last valid boros-remedy block of an answer", () => {
    expect(parseRemedy(`${block("split")}\n${block("cancel", "later")}`)).toEqual({
      remedy: "cancel",
      reason: "later",
    });
    expect(parseRemedy("```boros-remedy\n{not json}\n```")).toBeNull();
    expect(parseRemedy(block("merge"))).toBeNull();
  });

  it("marks the default remedy in the rescue's prompt", () => {
    expect(rescuePrompt(ask)).toContain(
      "split: split the card into smaller cards with the replan routine (the default)",
    );
  });
});

/** The real judge, whose one session answers with `text`. */
function judgeAnswering(text: string): Judge {
  const deps: JudgeDeps = {
    sessions: {
      start: () => ({ id: "judge-1" }) as ReturnType<JudgeDeps["sessions"]["start"]>,
      send: async () => turn(text),
      end: () => {},
    },
    instructions: { judge: () => "" },
    ledger: { preferences: () => [] },
    projectFacts: () => "",
    warn: () => {},
  };
  return new Judge(deps);
}

const judgement = (answer: Record<string, unknown>) =>
  `\`\`\`boros-judgement\n${JSON.stringify({ answers: [{ id: "remedy", ...answer }] })}\n\`\`\``;

describe("autopilot judge approval", () => {
  const proposal = { remedy: "cancel" as const, reason: "obsolete since FIX-9" };
  const decide = (choice: string) => ({
    verdict: "decide",
    choice,
    rationale: "the card's work is on main already",
    confidence: "high",
    reversalCost: "low",
    door: "two-way",
  });

  it("asks the judge to approve the proposal or keep the default rung", () => {
    const q = approvalQuestion(ask, proposal).questions[0];
    expect(q?.options).toEqual(["Approve: cancel", "Deny: split instead"]);
    expect(q?.context).toContain("obsolete since FIX-9");
    expect(q?.context).toContain("No changes were produced.");
  });

  it("does not leave a remedy to the user for what the quoted stop reason says", async () => {
    const quoted = { ...ask, why: "The push was rejected; a force push would delete the remote branches." };
    const [answer] = await judgeAnswering(judgement(decide("Approve: cancel"))).judge(
      approvalQuestion(quoted, proposal),
    );
    expect(approvalOf(answer).verdict).toBe("approved");
  });

  it("approves a proposal the judge decides to approve", async () => {
    const [answer] = await judgeAnswering(judgement(decide("Approve: cancel"))).judge(
      approvalQuestion(ask, proposal),
    );
    expect(approvalOf(answer)).toEqual({ verdict: "approved", why: "the card's work is on main already" });
  });

  it("denies a proposal the judge denies, decides against, sends to research or leaves unanswered", async () => {
    const answers = await Promise.all(
      [
        judgement(decide("Deny: split instead")),
        judgement({ verdict: "deny", why: "too early to give up" }),
        judgement({ verdict: "research", why: "" }),
        "no block at all",
      ].map(async (text) => (await judgeAnswering(text).judge(approvalQuestion(ask, proposal)))[0]),
    );
    expect(answers.map((a) => approvalOf(a).verdict)).toEqual(["denied", "denied", "denied", "denied"]);
    expect(approvalOf(undefined).verdict).toBe("denied");
  });

  it("leaves a proposal to the user when the judge says only the user decides", async () => {
    const [answer] = await judgeAnswering(
      judgement({ verdict: "user", why: "it deletes published work" }),
    ).judge(approvalQuestion(ask, proposal));
    expect(approvalOf(answer)).toEqual({ verdict: "user", why: "it deletes published work" });
  });
});
