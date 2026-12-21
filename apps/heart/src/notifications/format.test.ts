import type { Incident } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { incidentNotification } from "../heart/incidents";
import { ApprovalNotices } from "../queue/notices";
import { formatWhen, headline, notice, noticeProblems, phoneView, plainReason } from "./format";

const ZONE = "America/Fortaleza";
// 13:30 in Fortaleza (UTC-3) is 16:30 UTC.
const NOW = new Date("2026-12-21T12:00:00.000Z");
const at = (iso: string, now: Date = NOW) => formatWhen(iso, { now, timeZone: ZONE, locale: "pt-BR" });

describe("formatWhen", () => {
  it("reads today, tomorrow, another day and minutes ago on a 24-hour clock in the user's zone", () => {
    expect(at("2026-12-21T16:30:00.000Z")).toBe("hoje às 13:30");
    expect(at("2026-12-22T07:50:00.000Z")).toBe("amanhã às 04:50");
    expect(at("2026-12-25T12:00:00.000Z")).toBe("25 dez às 09:00");
    expect(at("2026-12-21T11:48:00.000Z")).toBe("há 12 min");
  });

  it("never shows an ISO time, UTC or seconds", () => {
    for (const iso of ["2026-12-21T16:30:45.000Z", "2026-12-22T07:50:00.000Z", "2026-12-21T11:48:00.000Z"])
      expect(noticeProblems(at(iso), "")).toEqual([]);
  });
});

describe("plainReason", () => {
  it("keeps JSON, ids, branch names and setting names out of a validation error", () => {
    const text =
      'Invalid write_request: [{"path":["files",0],"message":"Required"}] on fix/1705-phone-notifications for boros#1705 (8d3b1e3d) check quality.approvalRisks';
    const said = plainReason(text, "A request was not valid.");
    expect(said).not.toMatch(/[{}[\]]|fix\/|boros#|8d3b1e3d|approvalRisks/);
    expect(noticeProblems("x", said)).toEqual([]);
  });

  it("tells a validation error with ids and field names before its JSON only as the fallback", () => {
    const said = plainReason(
      "Invalid write_request for APP-1 on main: approvalRisks is invalid",
      "It was not valid.",
    );
    expect(said).toBe("It was not valid.");
  });

  it("keeps what reads well before the first machine detail, never a sentence with words missing", () => {
    expect(plainReason("The merge failed on fix/1705-phone-notifications twice.", "fallback")).toBe(
      "The merge failed",
    );
    expect(plainReason("APP-1 waits for APP-2 to merge.", "It waits for another card.")).toBe(
      "It waits for another card.",
    );
    expect(plainReason("The review asked for changes three times. See boros#12.", "fallback")).toBe(
      "The review asked for changes three times.",
    );
  });

  it("falls back when nothing readable is left", () => {
    expect(plainReason('{"a":1}', "A request was not valid.")).toBe("A request was not valid.");
  });
});

const incident = (): Incident =>
  ({
    id: 1,
    detector: "d",
    key: "k",
    project: "app",
    severity: "critical",
    state: "open",
    summary: "Sessions fail to start",
    count: 3,
    openedAt: "2026-12-21T10:00:00.000Z",
    lastSeenAt: "2026-12-21T11:00:00.000Z",
    quietSince: "2026-12-21T11:30:00.000Z",
    resolvedAt: null,
    evidence: { events: [], facts: {} },
  }) as unknown as Incident;

describe("the notifications producers send", () => {
  it("reads well on a phone: no ISO time, UTC, JSON or body over the limit", () => {
    const sent: Array<{ event: string; title: string; body: string }> = [];
    const notices = new ApprovalNotices((event, title, body) => sent.push({ event, title, body }), 60_000);
    const add = (card: string) => notices.add({ project: "app", card, title: `Card ${card}`, pr: "x" });
    add("APP-1");
    notices.flush();
    add("APP-1");
    add("APP-2");
    notices.flush();

    const inc = incident();
    for (const change of [
      { from: null, to: "open", severity: "critical", count: 1 },
      { from: "open", to: "open", severity: "critical", count: 4 },
      { from: "open", to: "resolved", severity: "critical", count: 4 },
    ] as const)
      sent.push({
        event: "heart.problem",
        ...incidentNotification(inc, { incident: 1, detector: "d", ...change } as never),
      });

    expect(sent.length).toBe(5);
    for (const n of sent) {
      expect(noticeProblems(n.title, n.body), `${n.event}: ${n.title} / ${n.body}`).toEqual([]);
    }
  });

  it("names the card by its short title and keeps the body to two short lines", () => {
    const sent: Array<{ title: string; body: string }> = [];
    const notices = new ApprovalNotices((_e, title, body) => sent.push({ title, body }), 60_000);
    notices.add({ project: "app", card: "APP-1", title: "Add password reset", pr: "x" });
    notices.flush();
    expect(sent[0]?.title).toBe("Add password reset needs your approval");
    expect(sent[0]?.body.split("\n")).toHaveLength(2);
  });

  it("keeps what happened in a headline whose card title is long", () => {
    const title = headline("Add password reset ".repeat(10), "needs your approval");
    expect(title.length).toBeLessThanOrEqual(80);
    expect(title.endsWith(" needs your approval")).toBe(true);
  });

  it("tells a merge approval's irreversible step, alone and in a batch", () => {
    const sent: Array<{ title: string; body: string }> = [];
    const notices = new ApprovalNotices((_e, title, body) => sent.push({ title, body }), 60_000);
    const why = "waits for you because it changes the constitution";
    notices.add({ project: "app", card: "APP-1", title: `${"Long ".repeat(30)}title (${why})`, pr: "x" });
    notices.flush();
    notices.add({ project: "app", card: "APP-1", title: `One (${why})`, pr: "x" });
    notices.add({
      project: "app",
      card: "APP-2",
      title: "Two (waits for you because it drops data)",
      pr: "x",
    });
    notices.flush();
    expect(sent[0]?.title.endsWith(" needs your approval")).toBe(true);
    expect(sent[0]?.body).toBe(`This card ${why}.\nReview it and approve.`);
    expect(sent[1]?.body).toContain("it changes the constitution");
    expect(sent[1]?.body).toContain("it drops data");
  });

  it("is told over a body of three lines or a JSON one", () => {
    expect(noticeProblems("t", "a\nb\nc")).toEqual(["3 lines"]);
    expect(noticeProblems("t", '{"a":1}')).toContain("JSON");
    for (const json of ["[true]", "[null]", "[[]]", "[]", "[false, 1]"])
      expect(noticeProblems("t", json), json).toContain("JSON");
    expect(noticeProblems("t", "at 2026-12-21T10:00 UTC")).toEqual(["an ISO time", "UTC"]);
  });
});

describe("phoneView", () => {
  const view = (title: string, body: string) =>
    phoneView(title, body, {
      now: NOW,
      timeZone: ZONE,
      cardTitle: (id) => (id === "APP-1" ? "Upgrade node.js for OAuth/OIDC" : null),
    });

  it("shows a body that already reads well as it was written", () => {
    const bodies = [
      // The spend alarm's own body (heart/spend-alarm.ts).
      notice(
        "Spend alarm",
        "Spend is high: background work waits until 02:01, holding about $47/h.",
        "The 2 cards under way go on.",
      ).body,
      "3 failures on api.github.com in 1/2 min",
      "OAuth/OIDC login, node.js upgrade, e.g. on an iPhone with macOS",
      "It used 1500000 tokens and UTF-8 text from github.com.\nboros keeps going.",
      "Which database should it use?\nReply with its name.",
    ];
    for (const body of bodies) expect(view("Title", body).body, body).toBe(body);
  });

  it("cleans each line by itself and keeps both", () => {
    expect(
      view(
        "APP-1 blocked",
        'Invalid write_request for APP-1 on main: [{"path":["files",0],"message":"Required"}]\nboros retries it in 5 minutes.',
      ),
    ).toEqual({
      title: "Upgrade node.js for OAuth/OIDC blocked",
      body: "Open it for the details.\nboros retries it in 5 minutes.",
    });
    expect(
      view("t", "The merge failed: see https://github.com/acme/app/pull/12\nboros tries again.").body,
    ).toBe("The merge failed\nboros tries again.");
  });

  it("names a known card by its title without reading the title as machine detail", () => {
    expect(view("t", "APP-1 merged.\nNothing to do.").body).toBe(
      "Upgrade node.js for OAuth/OIDC merged.\nNothing to do.",
    );
  });

  it("keeps setting names, field names, branches, paths, hashes and JSON out of the body", () => {
    const shown = view(
      "t",
      [
        "Check quality.approvalRisks or spend.alarm.keep",
        "The field approvalRisks of write_request",
        "On fix/1705-phone-notifications in apps/heart/src/heart.ts at 8d3b1e3d",
        '{\n  "a": [1,\n 2]\n}',
      ].join("\n"),
    );
    expect(shown.body).toBe("Open it for the details.");
    expect(noticeProblems(shown.title, shown.body)).toEqual([]);
  });
});
