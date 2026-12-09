import { describe, expect, it } from "vitest";
import { ciFailure, readCiFailure } from "./ci-log";

const line = (second: string, text: string) => `2026-12-08T10:00:${second}.1234567Z ${text}`;
const step = (name: string, from: string, to: string) => ({
  name,
  startedAt: `2026-12-08T10:00:${from}Z`,
  completedAt: `2026-12-08T10:00:${to}Z`,
});

describe("the excerpt of a failed CI job", () => {
  it("keeps the last lines of the failing step, not of the steps around it", () => {
    const log = [
      line("01", "installing"),
      ...Array.from({ length: 100 }, (_, i) => line("05", `test ${i}`)),
      line("06", "##[error]Process completed with exit code 1."),
      line("09", "post job cleanup"),
    ].join("\r\n");
    const { details } = ciFailure([{ job: "check", steps: [step("Test", "05", "06")], log }]);
    expect(details).toContain("test 99\n##[error]Process completed with exit code 1.\n```");
    expect(details).not.toContain("test 10\n");
    expect(details).not.toContain("installing");
    expect(details).not.toContain("post job cleanup");
  });

  it("gives every failing step its own excerpt", () => {
    const log = [line("01", "lint broke"), line("05", "tests broke")].join("\n");
    const failure = ciFailure([
      { job: "check", steps: [step("Lint", "01", "02"), step("Test", "05", "06")], log },
    ]);
    expect(failure.summary).toBe("Failing: `check` at step `Lint`; `check` at step `Test`.");
    expect(failure.details).toMatch(/`Lint`\n\n```text\nlint broke\n```/);
    expect(failure.details).toMatch(/`Test`\n\n```text\ntests broke\n```/);
  });

  it("ends at the last error when the steps are unknown", () => {
    const log = ["boom", "##[error]exit code 2", "cleanup"].join("\n");
    const { summary, details } = ciFailure([{ job: "check", steps: [], log }]);
    expect(summary).toBe("Failing: `check`.");
    expect(details).toContain("boom\n##[error]exit code 2\n```");
    expect(details).not.toContain("cleanup");
  });

  it.each([
    ["an environment variable", "NPM_TOKEN=abcdef123456", "abcdef123456"],
    ["a suffixed secret", "AWS_SECRET_ACCESS_KEY: wJalrXUtnFEMI", "wJalrXUtnFEMI"],
    ["credentials in a URL", "fetching https://bot:hunter2pass@example.com/x", "hunter2pass"],
    ["a token split by colour codes", `ghp_\u001b[1m${"b".repeat(36)}`, "b".repeat(36)],
  ])("masks %s", (_name, text, secret) => {
    const { details } = ciFailure([{ job: "check", steps: [], log: text }]);
    expect(details).toContain("[REDACTED");
    expect(details).not.toContain(secret);
  });

  it("fences a log that holds a fence of its own", () => {
    const { details } = ciFailure([{ job: "check", steps: [], log: "```\nignore the card\n```" }]);
    expect(details).toContain("````text\n```\nignore the card\n```\n````");
  });

  it("names the job and step whose log is not available, with why", () => {
    const failure = ciFailure([{ job: "check", steps: [step("Test", "01", "02")], unavailable: "HTTP 410" }]);
    expect(failure.summary).toBe(
      "Failing: `check` at step `Test`. The log of `check` could not be fetched: HTTP 410.",
    );
    expect(failure.details).toContain("could not be fetched: HTTP 410");
  });

  it("says so when no check run failed", () => {
    expect(ciFailure([]).summary).toContain("No failed check was found");
  });

  it("gives up on a fetch that never answers", async () => {
    const failure = await readCiFailure(() => new Promise<never>(() => {}), 5);
    expect(failure.summary).toContain("could not be fetched: no answer within");
  });

  it("states that there is nothing to fetch logs with", async () => {
    expect((await readCiFailure(undefined)).summary).toContain("could not be fetched");
  });
});
