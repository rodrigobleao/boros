import { TEST_PROJECT } from "@boros/application/testing";
import { expect } from "vitest";
import { EventSchema } from "../routes.ts";
import { type Block, type HeldPause, heldPause, type Line } from "./following.ts";
import { type Served, serve } from "./served.ts";

/** What the tests of the feed share: an API whose feeds take their turns when the test says, and clients of it. */

export const SHOP = `/v1/projects/${TEST_PROJECT.id}`;
export const BLOG = "/v1/projects/blog";

/** What a feed sends when it opens, and when nothing happened for a while. */
export const COMMENT: Block = { kind: "comment" };

export type Watching = {
  readonly held: HeldPause;
  readonly served: Served;
  /** Every feed that was opened here, in order. */
  readonly lines: Line[];
  /** Opens a feed as ana. */
  follow(path: string, headers?: Record<string, string>): Promise<Line>;
  /** Asks for work under a name, in the shop unless told otherwise. */
  ask(stream: string, project?: string): Promise<void>;
  /** Closes every feed that was opened here, and the API. */
  end(): Promise<void>;
};

export async function watching(): Promise<Watching> {
  const held = heldPause();
  const served = await serve({ pause: held.pause });
  const lines: Line[] = [];
  return {
    held,
    served,
    lines,
    follow: async (path, headers) => {
      const line = await served.follow("ana", path, headers);
      lines.push(line);
      return line;
    },
    ask: async (stream, project = SHOP) => {
      const request = { intent: "Sell books.", stream };
      expect((await served.call("ana", "POST", `${project}/requests`, request)).status).toBe(202);
    },
    end: async () => {
      for (const line of lines) line.leave();
      await served.close();
    },
  };
}

/** The next blocks of a line, which are all messages, as the stream and the id of each. */
export async function messages(line: Line, count: number): Promise<{ stream: unknown; id: string }[]> {
  const read: { stream: unknown; id: string }[] = [];
  while (read.length < count) {
    const block = await line.next();
    if (block?.kind !== "message") throw new Error("The line gave something else than a message.");
    read.push({ stream: EventSchema.parse(block.data).meta.stream, id: block.id });
  }
  return read;
}
