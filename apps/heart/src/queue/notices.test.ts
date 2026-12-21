import { describe, expect, it } from "vitest";
import { noticeProblems } from "../notifications/format";
import { approvalWaitReason } from "../pipeline/runner/queueing";
import type { IrreversibleKind } from "../scheduler/risk";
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

  describe("with the irreversible steps the runner names (sweep #163)", () => {
    /** Each card waits with its title as the runner writes it: `<title> (<approvalWaitReason>)`. */
    function waiting(kinds: IrreversibleKind[]) {
      const t = setup();
      for (const [i, kind] of kinds.entries())
        t.notices.add({
          project: "app",
          card: `APP-${i + 1}`,
          title: `Card APP-${i + 1} (${approvalWaitReason(kind)})`,
          pr: `memory://APP-${i + 1}`,
        });
      t.notices.flush();
      const [sent] = t.sent;
      return sent;
    }

    it("names the Constitution step of a lone card, path included", () => {
      expect(waiting(["constitution"])).toEqual({
        title: "Card APP-1 needs your approval",
        body: "This card waits for you because it changes the Constitution (brain/constitution.md).\nReview it and approve.",
        url: "/p/app/board",
      });
    });

    it("names every step of a batch of three distinct steps", () => {
      const sent = waiting(["data-deletion", "spending", "publishing"]);
      expect(sent?.body).toBe(
        "Waiting because it deletes data; it spends money; it publishes outside the project.\nOpen Approvals to review each one.",
      );
      expect(noticeProblems(sent?.title ?? "", sent?.body ?? "")).toEqual([]);
    });

    it("tells a batch of four distinct steps whole, the ones past the line as a count, never clipped", () => {
      const sent = waiting(["constitution", "data-deletion", "spending", "publishing"]);
      expect(sent?.title).toBe("4 cards need your approval");
      expect(sent?.body).toBe(
        "Waiting because it changes the Constitution (brain/constitution.md) and 3 more.\nOpen Approvals to review each one.",
      );
      expect(noticeProblems(sent?.title ?? "", sent?.body ?? "")).toEqual([]);
    });

    it("counts the Constitution step when it comes last in a batch of four", () => {
      const sent = waiting(["data-deletion", "spending", "publishing", "constitution"]);
      expect(sent?.body).toBe(
        "Waiting because it deletes data; it spends money and 2 more.\nOpen Approvals to review each one.",
      );
    });
  });
});
