import { describe, expect, it } from "vitest";
import type { ServerMessage } from "./protocol";

describe("watches.updated", () => {
  it("is a server message carrying the project's watches", () => {
    const msg: ServerMessage = { type: "watches.updated", project: "app", watches: [] };
    expect(msg.type).toBe("watches.updated");
  });
});
