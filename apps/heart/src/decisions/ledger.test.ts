import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { DecisionLedger, type NewDecision } from "./ledger";

const input = (extra: Partial<NewDecision> = {}): NewDecision => ({
  project: "app",
  card: "APP-1",
  kind: "http-client",
  question: "Which HTTP client?",
  options: ["fetch", "axios", "got"],
  choice: "fetch",
  rationale: "built in",
  sources: ["https://example.com"],
  confidence: "medium",
  reversalCost: "low",
  door: "two-way",
  status: "provisional",
  origin: "research",
  ...extra,
});

describe("the decision ledger", () => {
  it("numbers decisions and keeps the choice among the options", () => {
    const ledger = new DecisionLedger(new Db(":memory:"));
    expect(ledger.record(input()).id).toBe("D-1");
    expect(ledger.record(input({ choice: "ky" })).options).toEqual(["ky", "fetch", "axios", "got"]);
  });

  it("needs the option to swap to when there are several others", () => {
    const ledger = new DecisionLedger(new Db(":memory:"));
    ledger.record(input());
    expect(() => ledger.swap("D-1")).toThrow(/name one \(axios \| got\)/);
    const { replacement } = ledger.swap("D-1", "got");
    expect(replacement).toMatchObject({ id: "D-2", choice: "got", supersedes: "D-1", status: "accepted" });
  });

  it("accepts a provisional decision, but never a swapped one", () => {
    const ledger = new DecisionLedger(new Db(":memory:"));
    ledger.record(input());
    ledger.record(input({ question: "Other?" }));
    expect(ledger.accept("D-2").status).toBe("accepted");
    ledger.swap("D-1", "axios");
    expect(() => ledger.accept("D-1")).toThrow(/swapped for D-3/);
  });

  it("reads swaps back as preferences of their kind", () => {
    const ledger = new DecisionLedger(new Db(":memory:"));
    ledger.record(input());
    ledger.record(input({ kind: "database", question: "Which database?", options: ["a", "b"], choice: "a" }));
    ledger.swap("D-1", "axios");
    expect(ledger.preferences("http-client")).toEqual([
      { kind: "http-client", question: "Which HTTP client?", rejected: "fetch", preferred: "axios" },
    ]);
    expect(ledger.preferences("database")).toEqual([]);
  });
});
