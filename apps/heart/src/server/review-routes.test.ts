import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Card, type ChatMessage, type ReviewState } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, setup, stopHeart } from "../../test/heart-setup";
import type { StartOptions } from "../runtimes/types";
import { createApp } from "./app";
import { withReview } from "./review-routes";

afterEach(stopHeart);

const isAnalysis = (opts: StartOptions) => opts.instructions.includes("You are a boros analysis session");
const cancel = (card: string) => ({ action: "cancel_card", card, reason: "a duplicate" });
const offered = { action: "run_command", command: "eat", offer: true };
const finding = (title: string, card: string, proposals: unknown[] = [cancel(card)]) => ({
  title,
  detail: `${title}: checked`,
  severity: "medium",
  evidence: [{ source: "inspector", ref: "inspect_cards", quote: `${card} backlog` }],
  proposals,
});
const reportOf = (findings: unknown[]) =>
  `Done.\n\`\`\`boros-analysis\n${JSON.stringify({ type: "backlog", summary: "Two cards overlap.", findings })}\n\`\`\``;
const report = reportOf([finding("One", "APP-1"), finding("Two", "APP-2")]);

/** A heart whose backlog analysis reported two findings, each cancelling one backlog card, behind the real API. */
async function reviewed(settings?: { get: () => unknown }, text = report, cards = ["APP-1", "APP-2"]) {
  const t = setup({ respond: (opts) => (isAnalysis(opts) ? text : "ok") });
  for (const id of cards)
    t.backend.cards.set(
      `app/${id}`,
      Card.parse({
        ...newCard(id),
        project: "app",
        status: "backlog",
        backlog: "near-term",
        writeScope: [],
        acceptance: [],
        createdAt: "2026-01-01T00:00:00Z",
      }),
    );
  const { app } = createApp({
    heart: t.heart,
    settings: (settings ?? t.settings) as never,
    passkeys: {} as never,
    uiDist: join(tmpdir(), "no-ui"),
    settingsRepo: tmpdir(),
    authDisabled: true,
  });
  const { id } = t.heart.startAnalysis("app", "backlog");
  await t.heart.idle();
  const messages = async (chat = id) =>
    (await (await app.request(`/api/sessions/${chat}/messages`)).json()) as ChatMessage[];
  const get = async (path: string) => app.request(path);
  return { ...t, id, get, request: app.request.bind(app), messages };
}

describe("the read-only review API of an analysis chat (HEART-83)", () => {
  it("hands the chat's report to the UI on the message that announces it", async () => {
    const t = await reviewed();
    const carrying = (await t.messages()).filter((m) => m.review);
    expect(carrying).toHaveLength(1);
    expect(carrying[0]?.text).toBe("The backlog analysis is ready: 2 finding(s).");
    expect(carrying[0]?.review?.report.findings.map((f) => f.title)).toEqual(["One", "Two"]);
    expect(carrying[0]?.review?.applied).toEqual([]);
  });

  it("fails the request instead of sending an unmasked report when the masking setting cannot be read", async () => {
    const t = await reviewed({
      get: () => {
        throw new Error("settings unreadable");
      },
    });
    expect((await t.get(`/api/sessions/${t.id}/messages`)).status).toBe(500);
    expect((await t.get("/api/projects/app/reviews/last")).status).toBe(500);
  });

  it("serves a saved review older than 200 newer ordinary sessions", async () => {
    const t = await reviewed();
    for (let i = 0; i < 205; i++)
      t.heart.d.db.run(
        "INSERT INTO sessions(id, project, kind, state, title, runtime, tier, role, started_at) VALUES (?, 'app', 'head', 'done', 't', 'fake', 'standard', 'boros', ?)",
        `plain-${i}`,
        "2099-01-01T00:00:00Z",
      );
    const last = await t.get("/api/projects/app/reviews/last");
    expect(last.status).toBe(200);
  });

  it("serves the project's last review and starts one from the project routes", async () => {
    const t = await reviewed();
    const last = await t.get("/api/projects/app/reviews/last");
    expect(last.status).toBe(200);
    expect(((await last.json()) as { review: ReviewState }).review.report.findings).toHaveLength(2);
    expect((await t.get("/api/projects/none/reviews/last")).status).toBe(404);
    const types = (await (await t.get("/api/analyses/types")).json()) as { types: string[] };
    expect(types.types).toContain("backlog");
  });
});

const status = (t: Awaited<ReturnType<typeof reviewed>>, id: string) =>
  t.backend.cards.get(`app/${id}`)?.status;
const post = (t: Awaited<ReturnType<typeof reviewed>>, verb: string, body: unknown) =>
  t.request(`/api/chats/${t.id}/review/${verb}`, { method: "POST", body: JSON.stringify(body) });
const states = (t: Awaited<ReturnType<typeof reviewed>>) => t.heart.reviewOf(t.id)?.proposals ?? {};

describe("apply and skip from the report (ADR 0111)", () => {
  it("applies one proposal and shows it applied, publishing review.updated", async () => {
    const t = await reviewed();
    const seen: string[] = [];
    const publish = t.heart.hub.publish.bind(t.heart.hub);
    t.heart.hub.publish = ((m: { type: string }, p?: string | null) => {
      seen.push(m.type);
      return publish(m as never, p as never);
    }) as never;
    const r = await post(t, "apply", { findings: [0] });
    expect(r.status).toBe(200);
    expect(status(t, "APP-1")).toBe("cancelled");
    expect(status(t, "APP-2")).toBe("backlog");
    expect(states(t)["0.0"]?.state).toBe("applied");
    expect(t.heart.reviewOf(t.id)?.applied).toEqual([0]);
    expect(seen).toContain("review.updated");
  });

  it("refuses Apply and Skip again for a proposal waiting for confirmation and queues nothing more (F28)", async () => {
    const t = await reviewed(undefined, reportOf([finding("One", "APP-1", [offered])]));
    expect((await post(t, "apply", { findings: [0] })).status).toBe(200);
    expect(states(t)["0.0"]?.state).toBe("waiting_confirmation");
    const queued = t.heart.pendingActions.size;
    expect(queued).toBe(1);
    expect((await post(t, "apply", { findings: [0] })).status).toBe(409);
    expect((await post(t, "skip", { findings: [0] })).status).toBe(409);
    expect(t.heart.pendingActions.size).toBe(queued);
    expect(states(t)["0.0"]?.state).toBe("waiting_confirmation");
  });

  it("shows a confirmed proposal applied and publishes review.updated (F28)", async () => {
    const t = await reviewed(undefined, reportOf([finding("One", "APP-1", [offered])]));
    await post(t, "apply", { findings: [0] });
    const seen: string[] = [];
    const publish = t.heart.hub.publish.bind(t.heart.hub);
    t.heart.hub.publish = ((m: { type: string }, p?: string | null) => {
      seen.push(m.type);
      return publish(m as never, p as never);
    }) as never;
    const [id] = [...t.heart.pendingActions.keys()];
    await t.heart.approveAction(id ?? "");
    expect(states(t)["0.0"]?.state).toBe("applied");
    expect(t.heart.reviewOf(t.id)?.applied).toEqual([0]);
    expect(seen).toContain("review.updated");
  });

  it("shows a rejected confirmation failed with the reason", async () => {
    const t = await reviewed(undefined, reportOf([finding("One", "APP-1", [offered])]));
    await post(t, "apply", { findings: [0] });
    const [id] = [...t.heart.pendingActions.keys()];
    t.heart.rejectAction(id ?? "");
    expect(states(t)["0.0"]).toMatchObject({ state: "failed", reason: "you rejected it" });
  });

  it("runs nothing and says why for a proposal already applied or skipped (F8)", async () => {
    const t = await reviewed();
    await post(t, "apply", { findings: [0] });
    await post(t, "skip", { findings: [1] });
    const again = await post(t, "apply", { findings: [0, 1] });
    expect(again.status).toBe(409);
    const body = (await again.json()) as { error: string; outcomes: { why?: string }[] };
    expect(body.outcomes.map((o) => o.why)).toEqual(["it is already applied", "it is already skipped"]);
    expect(status(t, "APP-2")).toBe("backlog");
    expect(t.heart.undoLog.list("app")).toHaveLength(1);
  });

  it("never runs one proposal twice for overlapping requests (F8)", async () => {
    const t = await reviewed();
    const [a, b] = await Promise.all([
      post(t, "apply", { findings: [0] }),
      post(t, "apply", { findings: [0] }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(t.heart.undoLog.list("app")).toHaveLength(1);
  });

  it("shows a failed proposal with its reason, and Apply again retries it (F29)", async () => {
    const t = await reviewed(undefined, reportOf([finding("One", "APP-9")]), ["APP-1"]);
    const r = await post(t, "apply", { findings: [0] });
    const body = (await r.json()) as { review: ReviewState; outcomes: { state: string; why?: string }[] };
    expect(body.outcomes[0]?.state).toBe("failed");
    expect(body.review.proposals?.["0.0"]?.state).toBe("failed");
    expect(body.review.proposals?.["0.0"]?.reason).toBeTruthy();
    t.backend.cards.set(
      "app/APP-9",
      Card.parse({
        ...newCard("APP-9"),
        project: "app",
        status: "backlog",
        backlog: "near-term",
        writeScope: [],
        acceptance: [],
        createdAt: "2026-01-01T00:00:00Z",
      }),
    );
    expect((await post(t, "apply", { findings: [0] })).status).toBe(200);
    expect(states(t)["0.0"]?.state).toBe("applied");
    expect(status(t, "APP-9")).toBe("cancelled");
  });

  it("answers 409 and runs nothing for a report replaced by a newer analysis", async () => {
    const t = await reviewed();
    const old = t.heart.reviewOf(t.id)?.at ?? "";
    t.heart.analyses.accept(t.id, t.heart.reviewOf(t.id)?.report as never, "2099-01-01T00:00:00Z");
    for (const verb of ["apply", "skip"]) {
      const r = await post(t, verb, { findings: [0], at: old });
      expect(r.status).toBe(409);
    }
    expect(status(t, "APP-1")).toBe("backlog");
    expect(states(t)).toEqual({});
  });

  it("stops between proposals and never marks the replacement when the report is replaced meanwhile (F12)", async () => {
    const t = await reviewed(
      undefined,
      reportOf([finding("One", "APP-1", [cancel("APP-1"), cancel("APP-2")])]),
    );
    const run = t.heart.runBatch.bind(t.heart);
    let calls = 0;
    t.heart.runBatch = (async (id: string) => {
      const out = await run(id);
      if (++calls === 1)
        t.heart.analyses.accept(t.id, t.heart.reviewOf(t.id)?.report as never, "2099-01-01T00:00:00Z");
      return out;
    }) as never;
    const r = await post(t, "apply", { findings: [0] });
    expect(r.status).toBe(409);
    expect(status(t, "APP-1")).toBe("cancelled");
    expect(status(t, "APP-2")).toBe("backlog");
    expect(calls).toBe(1);
    expect(t.heart.reviewOf(t.id)?.applied).toEqual([]);
    expect(states(t)).toEqual({});
  });

  it("skips only the proposal named, leaving its siblings open (F1)", async () => {
    const t = await reviewed(
      undefined,
      reportOf([finding("One", "APP-1", [cancel("APP-1"), cancel("APP-2")])]),
    );
    expect((await post(t, "skip", { findings: [0], proposal: 1 })).status).toBe(200);
    expect(states(t)["0.1"]?.state).toBe("skipped");
    expect(states(t)["0.0"]).toBeUndefined();
    expect((await post(t, "skip", { findings: [0], proposal: 5 })).status).toBe(400);
    expect((await post(t, "apply", { findings: [0] })).status).toBe(200);
    expect(status(t, "APP-1")).toBe("cancelled");
    expect(status(t, "APP-2")).toBe("backlog");
  });

  it("turns a proposal left running by a restart into a failed one that Apply retries (F2)", async () => {
    const t = await reviewed();
    const held = t.heart.reviewOf(t.id) as ReviewState;
    t.heart.d.db.kvSet(
      `analysis.review.${t.id}`,
      JSON.stringify({ ...held, proposals: { "0.0": { state: "running" } } }),
    );
    const shown = ((await (await t.get(`/api/projects/app/reviews/last`)).json()) as { review: ReviewState })
      .review;
    expect(shown.proposals?.["0.0"]).toMatchObject({ state: "failed" });
    expect((await post(t, "apply", { findings: [0] })).status).toBe(200);
    expect(states(t)["0.0"]?.state).toBe("applied");
  });

  it("shows a proposal applied when the heart finished its interrupted action after a restart (F2)", async () => {
    const t = await reviewed();
    // The old process opened the batch and claimed the proposal, then died; the restarted heart resumes the batch.
    const batch = t.heart.openBatch("app", t.id, [{ action: cancel("APP-1") as never }], false, true);
    const held = t.heart.reviewOf(t.id) as ReviewState;
    t.heart.d.db.kvSet(
      `analysis.review.${t.id}`,
      JSON.stringify({ ...held, proposals: { "0.0": { state: "running", batch } } }),
    );
    t.heart.liveBatches.delete(batch);
    const shown = async () =>
      ((await (await t.get("/api/projects/app/reviews/last")).json()) as { review: ReviewState }).review;
    // Not finished yet: it still runs, and nothing reads it as failed while the heart is about to resume it.
    expect((await shown()).proposals?.["0.0"]?.state).toBe("running");
    await t.heart.resumeBatch(batch);
    expect(status(t, "APP-1")).toBe("cancelled");
    expect((await shown()).proposals?.["0.0"]?.state).toBe("applied");
    expect((await post(t, "apply", { findings: [0] })).status).toBe(409);
  });

  it("fails a confirmed proposal a restart interrupted, with the heart's reason, and Apply retries it (F2)", async () => {
    const t = await reviewed(undefined, reportOf([finding("One", "APP-1", [offered])]));
    await post(t, "apply", { findings: [0] });
    const [pendingId] = [...t.heart.pendingActions.keys()];
    const row = t.heart.d.db.get<{ batch: string }>(
      "SELECT batch FROM head_actions WHERE pending_id = ?",
      pendingId ?? "",
    );
    // The user confirmed it and the old process died while it ran: the queue is gone, the action is `running`.
    const held = t.heart.reviewOf(t.id) as ReviewState;
    t.heart.d.db.kvSet(
      `analysis.review.${t.id}`,
      JSON.stringify({ ...held, proposals: { "0.0": { state: "running", pendingId } } }),
    );
    t.heart.confirmedAction(pendingId ?? "", "running");
    t.heart.pendingActions.clear();
    await t.heart.resumeBatch(row?.batch ?? "");
    const shown = ((await (await t.get("/api/projects/app/reviews/last")).json()) as { review: ReviewState })
      .review;
    expect(shown.proposals?.["0.0"]).toMatchObject({ state: "failed" });
    expect(shown.proposals?.["0.0"]?.reason).toContain("boros restarted while it ran");
    expect((await post(t, "apply", { findings: [0] })).status).toBe(200);
    expect(states(t)["0.0"]?.state).toBe("waiting_confirmation");
    expect(t.heart.pendingActions.size).toBe(1);
  });

  it("fails a proposal whose confirmation a restart lost, so it is shown with Apply again (F2)", async () => {
    const t = await reviewed(undefined, reportOf([finding("One", "APP-1", [offered])]));
    await post(t, "apply", { findings: [0] });
    expect(states(t)["0.0"]?.state).toBe("waiting_confirmation");
    t.heart.pendingActions.clear();
    const shown = ((await (await t.get("/api/projects/app/reviews/last")).json()) as { review: ReviewState })
      .review;
    expect(shown.proposals?.["0.0"]).toMatchObject({ state: "failed" });
    expect(shown.proposals?.["0.0"]?.reason).toContain("confirmation was lost");
    expect((await post(t, "skip", { findings: [0] })).status).toBe(200);
    expect(states(t)["0.0"]?.state).toBe("skipped");
  });

  it("masks the failure reasons kept in the review it serves (F3)", async () => {
    const t = await reviewed({ get: () => ({ transcripts: { maskSecrets: true } }) });
    const held = t.heart.reviewOf(t.id) as ReviewState;
    t.heart.d.db.kvSet(
      `analysis.review.${t.id}`,
      JSON.stringify({
        ...held,
        proposals: {
          "0.0": { state: "failed", reason: "token ghp_abcdefghijklmnopqrstuvwxyz0123456789 bad" },
        },
      }),
    );
    const carrying = (await t.messages()).find((m) => m.review);
    expect(JSON.stringify(carrying?.review)).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    const last = await (await t.get("/api/projects/app/reviews/last")).text();
    expect(last).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
  });

  it("treats a finding a review saved before states recorded as applied or skipped as such (F4)", async () => {
    const t = await reviewed();
    const held = t.heart.reviewOf(t.id) as ReviewState;
    t.heart.d.db.kvSet(
      `analysis.review.${t.id}`,
      JSON.stringify({ ...held, proposals: undefined, applied: [0], skipped: [1] }),
    );
    const r = await post(t, "apply", { findings: [0, 1] });
    expect(r.status).toBe(409);
    expect(status(t, "APP-1")).toBe("backlog");
    expect(status(t, "APP-2")).toBe("backlog");
    expect(t.heart.reviewOf(t.id)?.applied).toEqual([0]);
  });

  it("describes the proposal states in the architecture document and the ADR (F30)", () => {
    const root = join(__dirname, "../../../..");
    const arch = readFileSync(join(root, "docs/architecture.md"), "utf8");
    expect(arch).not.toMatch(/read-only: it has no Apply or Skip/);
    for (const state of ["pending", "waiting_confirmation", "running", "applied", "failed", "skipped"])
      expect(arch).toContain(`\`${state}\``);
    expect(arch).toContain("ADR 0111");
  });
});

describe("withReview", () => {
  it("masks secrets in the report it hands to the chat when asked to", () => {
    const held = {
      type: "backlog",
      report: { type: "backlog", summary: "token SECRET-1", findings: [] },
    } as unknown as ReviewState;
    const out = withReview(
      [
        {
          id: "m1",
          sessionId: "c1",
          role: "system",
          text: "The backlog analysis is ready: 0 finding(s).",
          at: "2026-12-19T10:00:00Z",
        },
      ],
      held,
      (t) => t.replace("SECRET-1", "***"),
    );
    expect(out[0]?.review?.report.summary).toBe("token ***");
  });

  const review = {
    type: "backlog",
    report: { type: "backlog", summary: "", findings: [] },
  } as unknown as ReviewState;
  const line = (id: string, text: string, role: ChatMessage["role"] = "system"): ChatMessage => ({
    id,
    sessionId: "c1",
    role,
    text,
    at: "2026-12-19T10:00:00Z",
  });

  it("puts the report on the last announcement only, when the analysis reported again", () => {
    const out = withReview(
      [
        line("m1", "The backlog analysis is ready: 1 finding(s)."),
        line("m2", "The backlog analysis is ready: 0 finding(s)."),
        line("m3", "Cancelled APP-1."),
      ],
      review,
    );
    expect(out.map((m) => Boolean(m.review))).toEqual([false, true, false]);
  });

  it("never reads a user's or an agent's own words as the announcement", () => {
    const out = withReview([line("m1", "The backlog analysis is ready: 1 finding(s).", "user")], review);
    expect(out.some((m) => m.review)).toBe(false);
  });

  it("masks a secret that is a JSON property name", () => {
    const held = {
      type: "backlog",
      report: {
        type: "backlog",
        summary: "",
        findings: [{ proposals: [{ action: "set_setting", value: { "SECRET-1": 1 } }] }],
      },
    } as unknown as ReviewState;
    const out = withReview([line("m1", "The backlog analysis is ready: 1 finding(s).")], held, (t) =>
      t.replace("SECRET-1", "***"),
    );
    expect(JSON.stringify(out[0]?.review)).not.toContain("SECRET-1");
    expect(JSON.stringify(out[0]?.review)).toContain('"***"');
  });
});
