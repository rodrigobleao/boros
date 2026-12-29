import { describe, expect, it } from "vitest";
import { capabilityFindings } from "../capabilities.ts";

const contract = (...lines: string[]) => `capabilities:\n${lines.join("\n")}\n`;

describe("the capability contract", () => {
  it("accepts a capability that is kept, one that is reshaped and one that is removed", () => {
    const findings = capabilityFindings(
      contract(
        "  - { id: resume-after-crash, capability: Resumes by itself after a crash, status: kept }",
        "  - { id: card, capability: Work is a card, status: reshaped, becomes: Work is an intent and a stream }",
        "  - { id: write-scope, capability: Each card reserves files, status: removed, reason: It blocked real work, insteadOf: Scheduling by code area }",
      ),
    );
    expect(findings).toEqual([]);
  });

  it("refuses a removed capability that does not say why", () => {
    const findings = capabilityFindings(
      contract(
        "  - { id: write-scope, capability: Each card reserves files, status: removed, insteadOf: Areas }",
      ),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.where).toContain("capabilities.0.reason");
  });

  it("refuses a reshaped capability that does not say what it becomes", () => {
    const findings = capabilityFindings(
      contract("  - { id: card, capability: Work is a card, status: reshaped }"),
    );
    expect(findings[0]?.where).toContain("capabilities.0.becomes");
  });

  it("refuses a status it does not know", () => {
    const findings = capabilityFindings(
      contract("  - { id: card, capability: Work is a card, status: maybe }"),
    );
    expect(findings).toHaveLength(1);
  });

  it("refuses the same id twice", () => {
    const findings = capabilityFindings(
      contract(
        "  - { id: card, capability: Work is a card, status: kept }",
        "  - { id: card, capability: Another line with the same id, status: kept }",
      ),
    );
    expect(findings.map((finding) => finding.problem)).toEqual(["The id card appears more than once."]);
  });

  it("reports a file that is not valid YAML as a finding", () => {
    const [finding] = capabilityFindings("capabilities: [unclosed\n");
    expect(finding?.problem).toContain("not valid YAML");
  });

  it("refuses an empty contract", () => {
    expect(capabilityFindings("capabilities: []\n")).toHaveLength(1);
  });
});
