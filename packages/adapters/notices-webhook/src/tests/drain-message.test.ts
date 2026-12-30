import { type DrainEndedNotice, DrainEndedNoticeSchema } from "@boros/application";
import { DRAIN_ENDED_NOTICE } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { writeEndOfDrainForChat } from "../drain-message.ts";

const noticeSaying = (changed: object): DrainEndedNotice =>
  DrainEndedNoticeSchema.parse({ ...DRAIN_ENDED_NOTICE, ...changed });

describe("the chat message of a drain that ended its work, word for word", () => {
  it.each([
    {
      of: "a project, with two streams that wait",
      changed: {},
      text: "The drain of the project shop of acme, in place since 2025-12-17T19:33:20.000Z, has had nothing left under way since 2025-12-17T19:43:20.000Z.\n2 streams wait, and `boros go` lets them go on. Notice order-1.",
    },
    {
      of: "the installation, with one",
      changed: { scope: { kind: "installation" }, streamsWaiting: 1 },
      text: "The drain of the installation, in place since 2025-12-17T19:33:20.000Z, has had nothing left under way since 2025-12-17T19:43:20.000Z.\n1 stream waits, and `boros go` lets it go on. Notice order-1.",
    },
    {
      of: "the installation, with none",
      changed: { scope: { kind: "installation" }, streamsWaiting: 0 },
      text: "The drain of the installation, in place since 2025-12-17T19:33:20.000Z, has had nothing left under way since 2025-12-17T19:43:20.000Z.\nNo stream waits, and `boros go` lets new ones start. Notice order-1.",
    },
  ])("is of $of", ({ changed, text }) => {
    expect(writeEndOfDrainForChat(noticeSaying(changed))).toBe(text);
  });
});
