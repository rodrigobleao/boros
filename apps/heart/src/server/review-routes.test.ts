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
const finding = (title: string, card: string) => ({
  title,
  detail: `${title}: checked`,
  severity: "medium",
  evidence: [{ source: "inspector", ref: "inspect_cards", quote: `${card} backlog` }],
  proposals: [{ action: "cancel_card", card, reason: "a duplicate" }],
});
const report = `Done.\n\`\`\`boros-analysis\n${JSON.stringify({
  type: "backlog",
  summary: "Two cards overlap.",
  findings: [finding("One", "APP-1"), finding("Two", "APP-2")],
})}\n\`\`\``;

/** A heart whose backlog analysis reported two findings, each cancelling one backlog card, behind the real API. */
async function reviewed() {
  const t = setup({ respond: (opts) => (isAnalysis(opts) ? report : "ok") });
  for (const id of ["APP-1", "APP-2"])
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
    settings: {} as never,
    passkeys: {} as never,
    uiDist: join(tmpdir(), "no-ui"),
    settingsRepo: tmpdir(),
    authDisabled: true,
  });
  const { id } = t.heart.startAnalysis("app", "backlog");
  await t.heart.idle();
  const post = async (path: string, body: unknown) => {
    const r = await app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return {
      status: r.status,
      body: (await r.json()) as { review?: ReviewState; failures?: string[]; error?: string },
    };
  };
  const messages = async (chat = id) =>
    (await (await app.request(`/api/sessions/${chat}/messages`)).json()) as ChatMessage[];
  const status = (card: string) => t.backend.cards.get(`app/${card}`)?.status;
  return { ...t, id, post, messages, status };
}

describe("the review API of an analysis chat (HEART-83)", () => {
  it("hands the chat's report to the UI on the message that announces it", async () => {
    const t = await reviewed();
    const carrying = (await t.messages()).filter((m) => m.review);
    expect(carrying).toHaveLength(1);
    expect(carrying[0]?.text).toBe("The backlog analysis is ready: 2 finding(s).");
    expect(carrying[0]?.review?.report.findings.map((f) => f.title)).toEqual(["One", "Two"]);
    expect(carrying[0]?.review?.applied).toEqual([]);
  });

  it("applies one finding on its own as an audited action and leaves the others alone", async () => {
    const t = await reviewed();
    const r = await t.post(`/api/chats/${t.id}/review/apply`, { findings: [1] });
    expect(r.status).toBe(200);
    expect(r.body.failures).toEqual([]);
    expect(r.body.review?.applied).toEqual([1]);
    expect(t.status("APP-2")).toBe("cancelled");
    expect(t.status("APP-1")).toBe("backlog");
    expect(t.heart.undoLog.list("app").map((e) => e.action)).toEqual(["cancel_card"]);
    expect((await t.messages()).find((m) => m.review)?.review?.applied).toEqual([1]);
  });

  it("skips a finding without running its proposals", async () => {
    const t = await reviewed();
    const r = await t.post(`/api/chats/${t.id}/review/skip`, { findings: [0] });
    expect(r.status).toBe(200);
    expect(r.body.review?.skipped).toEqual([0]);
    expect(t.status("APP-1")).toBe("backlog");
    expect((await t.messages()).find((m) => m.review)?.review?.skipped).toEqual([0]);
  });

  it("refuses a request that names no finding or one the report does not have", async () => {
    const t = await reviewed();
    expect((await t.post(`/api/chats/${t.id}/review/apply`, { findings: [] })).status).toBe(400);
    expect((await t.post(`/api/chats/${t.id}/review/apply`, { findings: ["0"] })).status).toBe(400);
    const beyond = await t.post(`/api/chats/${t.id}/review/apply`, { findings: [2] });
    expect(beyond.status).toBe(400);
    expect(beyond.body.error).toBe("the report has no finding 2");
    expect(t.status("APP-1")).toBe("backlog");
  });

  it("answers 404 for a chat that holds no analysis report", async () => {
    const t = await reviewed();
    const other = t.heart.createChat("app", "Plain chat");
    const r = await t.post(`/api/chats/${other.id}/review/skip`, { findings: [0] });
    expect(r.status).toBe(404);
    expect((await t.messages(other.id)).some((m) => m.review)).toBe(false);
  });
});

describe("withReview", () => {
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
});
