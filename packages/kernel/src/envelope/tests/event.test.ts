import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { commandMeta, eventPlacement } from "../../testing/arbitraries.ts";
import { EventMetaSchema, eventMetaFor, FIRST_SEQUENCE, SequenceSchema } from "../event.ts";

describe("the envelope of an event that a command produced", () => {
  it("stays in the organization and project of the command, under the same actor", async () => {
    await fc.assert(
      fc.property(commandMeta, eventPlacement, (command, placement) => {
        const event = eventMetaFor(command, placement);
        expect(event.organization).toBe(command.organization);
        expect(event.project).toBe(command.project);
        expect(event.actor).toEqual(command.actor);
      }),
    );
  });

  it("names the command that caused it", async () => {
    await fc.assert(
      fc.property(commandMeta, eventPlacement, (command, placement) => {
        expect(eventMetaFor(command, placement).causedBy).toBe(command.id);
      }),
    );
  });

  it("goes exactly where the caller placed it", async () => {
    await fc.assert(
      fc.property(commandMeta, eventPlacement, (command, placement) => {
        const event = eventMetaFor(command, placement);
        expect(event.id).toBe(placement.id);
        expect(event.stream).toBe(placement.stream);
        expect(event.sequence).toBe(placement.sequence);
        expect(event.occurredAt).toBe(placement.occurredAt);
      }),
    );
  });

  it("is always a valid envelope", async () => {
    await fc.assert(
      fc.property(commandMeta, eventPlacement, (command, placement) => {
        expect(EventMetaSchema.safeParse(eventMetaFor(command, placement)).success).toBe(true);
      }),
    );
  });
});

describe("a sequence number", () => {
  it("starts at the first sequence and is a whole number", () => {
    expect(SequenceSchema.safeParse(FIRST_SEQUENCE).success).toBe(true);
    expect(SequenceSchema.safeParse(FIRST_SEQUENCE - 1).success).toBe(false);
    expect(SequenceSchema.safeParse(FIRST_SEQUENCE + 0.5).success).toBe(false);
  });
});
