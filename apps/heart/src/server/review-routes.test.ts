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
async function reviewed(settings?: { get: () => unknown }) {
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

  it("offers no route to apply or skip a finding from the report", async () => {
    const t = await reviewed();
    for (const verb of ["apply", "skip"]) {
      const r = await t.request(`/api/chats/${t.id}/review/${verb}`, { method: "POST", body: "{}" });
      expect(r.status).toBe(404);
    }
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
