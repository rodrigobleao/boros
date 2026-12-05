import { describe, expect, it } from "vitest";
import { irreducible } from "./irreducible";

describe("irreducible actions", () => {
  it.each([
    ["Should I provide the production API key in .env?", "credentials"],
    ["Rotate the database password now?", "credentials"],
    ["Upgrade to a paid plan of the CI provider?", "payments"],
    ["Authorize a payment to the domain registrar?", "payments"],
    ["Drop the users table to rebuild it?", "deleting data"],
    ["Delete the old records from production?", "deleting data"],
    ["May I force-push main?", "deleting data"],
    ["Publish version 2.0 to npm?", "publishing outside"],
    ["Deploy the change to production now?", "publishing outside"],
  ])("sends %s to the user (%s)", (text, kind) => {
    expect(irreducible(text)).toBe(kind);
  });

  it.each([
    "Which database?",
    "Which HTTP client: fetch or axios?",
    "Should the password reset token expire after 1 hour or 24 hours?",
    "Which payment provider SDK fits the stack: stripe-node or a REST wrapper?",
    "Name the release notes file CHANGELOG.md or RELEASES.md?",
  ])("leaves %s to the judge", (text) => {
    expect(irreducible(text)).toBeNull();
  });
});
