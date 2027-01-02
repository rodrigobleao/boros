import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type NotificationAsStored, PlaceOfNotificationSchema, readNotification } from "../notification.ts";

const BODY = { at: 5, title: "A stream stopped", text: "Take it up again.", about: [] };
const LIFE = { id: "one", organization: "acme", project: "shop", kind: "parked", key: "event-1" };
const STORED: NotificationAsStored = { place: PlaceOfNotificationSchema.parse(3), ...LIFE, body: BODY };

describe("the reading of a notification that is kept", () => {
  it("gives what it holds with its place and its instants, and nothing that no notification has", () => {
    const [readAt, settledAt] = [InstantSchema.parse(6), InstantSchema.parse(7)];
    const body = { ...BODY, shelf: "a", id: "of the body" };
    expect(readNotification({ ...STORED, readAt, settledAt, body })).toStrictEqual([
      { place: 3, notification: { ...LIFE, ...BODY, readAt: 6, settledAt: 7 } },
    ]);
  });

  it.each<[string, Partial<NotificationAsStored>]>([
    ["no body", { body: undefined }],
    ["a kind that is not known", { kind: "praise" }],
    ["a project that is no name", { project: "my shop" }],
    ["an instant that is none", { body: { ...BODY, at: "yesterday" } }],
    ["no title", { body: { ...BODY, title: undefined } }],
    ["no text", { body: { ...BODY, text: undefined } }],
    ["nothing said of what it is about", { body: { ...BODY, about: undefined } }],
    ["a subject of a kind that is not known", { body: { ...BODY, about: [{ kind: "shelf" }] } }],
    ["a commit that is none", { body: { ...BODY, about: [{ kind: "commit", commit: "main" }] } }],
    ["an issue with no number", { body: { ...BODY, about: [{ kind: "issue" }] } }],
  ])("gives none that has %s", (_, change) => {
    expect(readNotification({ ...STORED, ...change })).toEqual([]);
  });
});

describe("the place of a notification", () => {
  it("is a whole number from zero", () => {
    expect([0, 1, -1, 1.5].map((place) => PlaceOfNotificationSchema.safeParse(place).success)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});
