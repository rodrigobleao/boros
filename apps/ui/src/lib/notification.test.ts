import type { InboxNotification } from "@boros/shared";
import { describe, expect, it, vi } from "vitest";
import { notificationActions, notificationCard, parseBoardSearch, readNotification } from "./notification";

const n = (extra: Partial<InboxNotification> = {}) =>
  ({
    id: "a",
    kind: "failures",
    title: "APP-1 blocked",
    url: "/p/app",
    project: "app",
    read: false,
    ...extra,
  }) as InboxNotification;

const labels = (...args: Parameters<typeof notificationActions>) =>
  notificationActions(...args).map((a) => (a.to === "retry" ? `retry ${a.card}` : a.label));

describe("a notification's actions", () => {
  it("offers the chat, the card and a retry for a blocked card", () => {
    expect(labels(n(), [{ id: "APP-1", status: "blocked" }])).toEqual([
      "Open chat",
      "Open card APP-1",
      "retry APP-1",
    ]);
  });

  it("offers no retry once the card moved on, and no card it cannot find", () => {
    expect(labels(n(), [{ id: "APP-1", status: "done" }])).toEqual(["Open chat", "Open card APP-1"]);
    expect(labels(n(), [])).toEqual(["Open chat"]);
  });

  it("opens the fang's chat when the notification points at one", () => {
    const question = n({ title: "APP-2 needs you", url: "/p/app/fang/APP-2" });
    expect(notificationActions(question)[0]).toMatchObject({ to: "fang", session: "APP-2" });
    expect(notificationCard(question)).toBe("APP-2");
  });

  it("opens the digest of a digest notification, wherever its old link pointed", () => {
    expect(
      notificationActions(n({ kind: "digest", title: "app: your digest", url: "/p/app/board" })),
    ).toEqual([{ to: "digest", label: "Open the digest", project: "app" }]);
  });

  it("leads outside projects only where the link does", () => {
    expect(labels(n({ project: null, url: "/approvals" }))).toEqual(["Open approvals"]);
    expect(labels(n({ project: null, url: "/feast" }))).toEqual(["Open Feast"]);
    expect(labels(n({ project: null, url: null }))).toEqual([]);
  });
});

describe("opening a notification", () => {
  it("marks it read, then shows it read", async () => {
    const deps = { request: vi.fn(async () => ({})), update: vi.fn() };
    await readNotification(n(), deps);
    expect(deps.request).toHaveBeenCalledWith("POST", "/api/notifications/a/read");
    expect(deps.update).toHaveBeenCalledWith("a");
  });

  it("sends nothing for one already read", async () => {
    const deps = { request: vi.fn(async () => ({})), update: vi.fn() };
    await readNotification(n({ read: true }), deps);
    expect(deps.request).not.toHaveBeenCalled();
  });

  it("does not show it read when the heart refuses", async () => {
    const deps = { request: vi.fn(async () => Promise.reject(new Error("offline"))), update: vi.fn() };
    await expect(readNotification(n(), deps)).rejects.toThrow("offline");
    expect(deps.update).not.toHaveBeenCalled();
  });

  it("opens only a card id from the board's address", () => {
    expect(parseBoardSearch({ card: "APP-1" })).toEqual({ card: "APP-1" });
    expect(parseBoardSearch({ card: "x APP-1" })).toEqual({});
  });
});

describe("a notification about an issue card", () => {
  it("finds the card named as #number", () => {
    const note = n({ title: "#12 blocked" });
    expect(notificationCard(note)).toBe("#12");
    expect(labels(note, [{ id: "web#12", status: "blocked" }])).toEqual([
      "Open chat",
      "Open card web#12",
      "retry web#12",
    ]);
  });

  it("labels the card #number in a single-repo project", () => {
    const note = n({ title: "#12 blocked" });
    const names = notificationActions(note, [{ id: "web#12", status: "ready" }], true).map((a) =>
      a.to === "card" ? a.label : a.to,
    );
    expect(names).toContain("Open card #12");
  });

  it("finds the card named as repo#number", () => {
    expect(notificationCard(n({ title: "web#12 blocked" }))).toBe("web#12");
  });
});
