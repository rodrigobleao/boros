import type { InboxNotification, InboxPage } from "@boros/shared";
import { describe, expect, it } from "vitest";
import {
  filterGroups,
  inboxPath,
  keepsScroll,
  markReadInPages,
  parseInboxSearch,
  toggleFilter,
  toolbarMove,
} from "./inbox";

const counts: InboxPage["counts"] = {
  kind: { all: 5, failures: 2, progress: 3 },
  state: { all: 2, unread: 1, read: 1 },
  project: { all: 4, web: 1, app: 3 },
};

describe("the Inbox's address", () => {
  it("shows the same list after a reload", () => {
    const search = toggleFilter(toggleFilter({}, "kind", "failures"), "project", "app");
    const reloaded = parseInboxSearch({ ...toggleFilter(search, "state", "unread") });
    expect(reloaded).toEqual({ kind: "failures", state: "unread", project: "app" });
    expect(inboxPath(reloaded)).toBe("/api/inbox?kind=failures&state=unread&project=app");
  });

  it("drops values that are not filters", () => {
    expect(parseInboxSearch({ kind: "nope", state: 1, project: "../x", other: "y" })).toEqual({});
  });

  it("clears a filter when its pressed option or All is pressed", () => {
    expect(toggleFilter({ kind: "failures", state: "read" }, "kind", "failures")).toEqual({ state: "read" });
    expect(toggleFilter({ kind: "failures" }, "kind", null)).toEqual({});
  });

  it("asks for the next page from the cursor", () => {
    expect(inboxPath({})).toBe("/api/inbox");
    expect(inboxPath({}, "2026-12-05|a")).toBe("/api/inbox?before=2026-12-05%7Ca");
  });
});

describe("the filter toolbar", () => {
  it("presses the picked option of each group and shows every option's count", () => {
    const [kind, state, project] = filterGroups({ kind: "failures" }, counts);
    expect(kind?.options.map((o) => [o.label, o.count, o.pressed])).toEqual([
      ["All kinds", 5, false],
      ["Needs you", 0, false],
      ["Failures", 2, true],
      ["Digests", 0, false],
      ["Progress", 3, false],
      ["System", 0, false],
    ]);
    expect(state?.options[0]).toMatchObject({ label: "All states", count: 2, pressed: true });
    expect(project?.options.map((o) => o.label)).toEqual(["All projects", "app", "web"]);
  });

  it("keeps the picked project even when nothing matches it, and has no counts before loading", () => {
    const [, , project] = filterGroups({ project: "app" }, undefined);
    expect(project?.options.map((o) => [o.label, o.count])).toEqual([
      ["All projects", undefined],
      ["app", undefined],
    ]);
  });

  it("moves between buttons with the arrow keys, wrapping at the ends", () => {
    expect(toolbarMove(2, "ArrowRight", 3)).toBe(0);
    expect(toolbarMove(0, "ArrowLeft", 3)).toBe(2);
    expect(toolbarMove(1, "End", 3)).toBe(2);
    expect(toolbarMove(1, "Home", 3)).toBe(0);
    expect(toolbarMove(1, "Enter", 3)).toBeNull();
  });
});

describe("reading a notification", () => {
  const item = { id: "a", kind: "failures", project: "app", read: false } as InboxNotification;
  const data = { pageParams: [undefined], pages: [{ items: [item], next: null, counts }] };

  it("keeps it in the loaded list, marked read, and moves the unread count", () => {
    const after = markReadInPages(data, "a", {});
    expect(after.pages[0]?.items).toEqual([{ ...item, read: true }]);
    expect(after.pages[0]?.counts.state).toEqual({ all: 2, unread: 0, read: 2 });
    expect(after.pages[0]?.counts.kind).toEqual(counts.kind);
  });

  it("takes it out of the other counts while a state is filtered", () => {
    const after = markReadInPages(data, "a", { state: "unread" });
    expect(after.pages[0]?.counts.kind).toMatchObject({ all: 4, failures: 1 });
    expect(after.pages[0]?.counts.project).toMatchObject({ all: 3, app: 2 });
  });

  it("changes nothing for a notification the list does not hold", () => {
    expect(markReadInPages(data, "z", {})).toBe(data);
  });

  it("keeps the list's scroll position when a notification opens or closes", () => {
    expect(keepsScroll("/inbox", "/inbox/a")).toBe(true);
    expect(keepsScroll("/inbox/a", "/inbox")).toBe(true);
    expect(keepsScroll("/p/app", "/inbox/a")).toBe(false);
  });
});
