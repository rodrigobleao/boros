import { describe, expect, it } from "vitest";
import { ApprovalNotices } from "./notices";

function setup() {
  const sent: Array<{ title: string; body: string; url?: string }> = [];
  const notices = new ApprovalNotices((_e, title, body, url) => sent.push({ title, body, url }), 60_000);
  const add = (card: string) =>
    notices.add({ project: "app", card, title: `Card ${card}`, pr: `memory://${card}` });
  return { sent, notices, add };
}

describe("approval notifications", () => {
  it("tell several cards waiting together in one notification that opens the Approvals page", () => {
    const t = setup();
    t.add("APP-1");
    t.add("APP-2");
    t.add("APP-3");
    t.notices.flush();
    expect(t.sent).toEqual([
      {
        title: "3 cards need your approval",
        body: "Card APP-1, Card APP-2, Card APP-3\nOpen Approvals to review each one.",
        url: "/approvals",
      },
    ]);
  });

  it("tell a lone card on its own, linked to its board", () => {
    const t = setup();
    t.add("APP-1");
    t.add("APP-1");
    t.notices.flush();
    expect(t.sent).toEqual([
      {
        title: "Card APP-1 needs your approval",
        body: "A high-risk change is ready to merge.\nReview it and approve.",
        url: "/p/app/board",
      },
    ]);
  });

  it("send nothing when nothing waits", () => {
    const t = setup();
    t.notices.flush();
    expect(t.sent).toEqual([]);
  });
});
