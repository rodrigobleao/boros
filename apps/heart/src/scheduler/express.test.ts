import type { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { isCriticalFix, pickPreemptable } from "./express";

const card = (id: string, extra: Partial<Card> = {}): Card => ({
  id,
  title: id,
  project: "app",
  repo: "web",
  type: "feat",
  risk: "low",
  status: "in_progress",
  version: "v1",
  priorityCritical: false,
  skills: [],
  dependsOn: [],
  consumes: [],
  produces: [],
  writeScope: [`src/${id}/**`],
  tokenBudget: 1000,
  acceptance: ["works"],
  references: [],
  createdAt: "2026-12-01T00:00:00Z",
  ...extra,
});

describe("isCriticalFix", () => {
  it("is true only for a fix marked critical", () => {
    expect(isCriticalFix(card("A", { type: "fix", priorityCritical: true }))).toBe(true);
    expect(isCriticalFix(card("B", { type: "fix" }))).toBe(false);
    expect(isCriticalFix(card("C", { priorityCritical: true }))).toBe(false);
  });
});

describe("pickPreemptable", () => {
  it("pauses the card the scheduler would pick last", () => {
    const blocking = card("A");
    const later = card("B", { version: "v2" });
    const dependent = card("C", { status: "ready", dependsOn: ["A"] });
    expect(pickPreemptable([blocking, later], [blocking, later, dependent])?.id).toBe("B");
  });

  it("never pauses a critical fix", () => {
    const fix = card("FIX-1", { type: "fix", priorityCritical: true, version: "v9" });
    const feat = card("A");
    expect(pickPreemptable([fix, feat], [fix, feat])?.id).toBe("A");
    expect(pickPreemptable([fix], [fix])).toBeUndefined();
  });

  it("pauses a critical card of another type only after every non-critical one", () => {
    const critical = card("A", { priorityCritical: true, version: "v9" });
    const normal = card("B");
    expect(pickPreemptable([critical, normal], [critical, normal])?.id).toBe("B");
    expect(pickPreemptable([critical], [critical])?.id).toBe("A");
  });
});
