import { describe, expect, it } from "vitest";
import { planQueue, type QueuedCard } from "./order";

let seq = 0;
const card = (id: string, extra: Partial<QueuedCard> = {}): QueuedCard => ({
  card: id,
  repo: "web",
  seq: seq++,
  critical: false,
  dependsOn: [],
  files: [`src/${id}.ts`],
  diffSize: 10,
  ...extra,
});
const ids = (batches: QueuedCard[][]) => batches.map((b) => b.map((c) => c.card));

describe("the merge queue's order", () => {
  it("tests cards with disjoint files together, in join order", () => {
    expect(ids(planQueue([card("A"), card("B"), card("C")]))).toEqual([["A", "B", "C"]]);
  });

  it("serialises cards changing the same files, the smaller diff first", () => {
    const plan = planQueue([
      card("A", { files: ["src/x.ts"], diffSize: 200 }),
      card("B", { files: ["src/x.ts", "src/y.ts"], diffSize: 20 }),
      card("C"),
    ]);
    expect(ids(plan)).toEqual([["B", "C"], ["A"]]);
  });

  it("puts a card after the queued card it depends on", () => {
    const plan = planQueue([card("A", { dependsOn: ["B"] }), card("B"), card("C")]);
    const order = ids(plan).flat();
    expect(order.indexOf("B")).toBeLessThan(order.indexOf("A"));
    // Disjoint files: the dependency and its dependent are still tested together, the dependency first.
    expect(ids(plan)).toEqual([["B", "A", "C"]]);
  });

  it("ignores dependencies no longer queued", () => {
    expect(ids(planQueue([card("A", { dependsOn: ["GONE"] }), card("B")]))).toEqual([["A", "B"]]);
  });

  it("lets a critical card jump the queue, tested alone, and rebuilds the rest behind it", () => {
    const plan = planQueue([card("A"), card("B"), card("FIX", { critical: true })]);
    expect(ids(plan)).toEqual([["FIX"], ["A", "B"]]);
  });

  it("keeps join order between critical cards", () => {
    const plan = planQueue([card("X", { critical: true }), card("Y", { critical: true })]);
    expect(ids(plan)).toEqual([["X"], ["Y"]]);
  });

  it("puts critical fixes ahead of other critical cards, of any type (ADR 0052)", () => {
    const plan = planQueue([
      card("A"),
      card("FEAT", { critical: true }),
      card("FIX", { critical: true, fix: true }),
    ]);
    expect(ids(plan)).toEqual([["FIX"], ["FEAT"], ["A"]]);
  });

  it("never tests cards of different repositories together", () => {
    expect(ids(planQueue([card("A"), card("B", { repo: "api" })]))).toEqual([["A"], ["B"]]);
  });

  it("tests a card whose own CI must pass alone", () => {
    expect(ids(planQueue([card("A", { solo: true }), card("B"), card("C")]))).toEqual([["A"], ["B", "C"]]);
  });

  it("never stalls on a dependency cycle", () => {
    const plan = planQueue([card("A", { dependsOn: ["B"] }), card("B", { dependsOn: ["A"] })]);
    expect(ids(plan).flat().sort()).toEqual(["A", "B"]);
  });
});
