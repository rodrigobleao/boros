import { CommandIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { commandOf, issueOf, streamOf } from "../names.ts";

describe("the stream of an issue", () => {
  it("is named after the number of the issue", () => {
    expect(streamOf(12)).toBe("issue-12");
    expect(StreamIdSchema.safeParse(streamOf(12)).success).toBe(true);
  });

  it("says which issue it is named after", () => {
    expect(issueOf(streamOf(12))).toBe(12);
    expect(issueOf(StreamIdSchema.parse("issue-1"))).toBe(1);
  });

  it.each(["books", "issue-", "issue-0", "issue-012", "issue-12a", "issue--12", "an-issue-12", "issue-1-2"])(
    "is not what %s is: a name that only looks like one is the name of no issue",
    (name) => {
      expect(issueOf(StreamIdSchema.parse(name))).toBeUndefined();
    },
  );
});

describe("the command that opens the stream of an issue", () => {
  it("never changes: a stream that was taken under it would be taken again under another", () => {
    expect(commandOf("acme/shop", 12)).toBe("issue-12-d21b2cdf12b74c75");
    expect(CommandIdSchema.safeParse(commandOf("acme/shop", 12)).success).toBe(true);
  });

  it("is another for another issue, and for the issue of another repository that has the same number", () => {
    expect(commandOf("acme/shop", 13)).not.toBe(commandOf("acme/shop", 12));
    expect(commandOf("acme/blog", 12)).not.toBe(commandOf("acme/shop", 12));
    expect(commandOf("acme/blog", 12)).toMatch(/^issue-12-[0-9a-f]{16}$/);
  });

  it("is the same however the name of the repository is written, as it is one repository for GitHub", () => {
    expect(commandOf("Acme/Shop", 12)).toBe(commandOf("acme/shop", 12));
  });

  it("fits in an id for the longest repository and a number of many digits", () => {
    const longest = `${"a".repeat(39)}/${"b".repeat(100)}`;
    expect(CommandIdSchema.safeParse(commandOf(longest, 4_000_000_000)).success).toBe(true);
  });
});
