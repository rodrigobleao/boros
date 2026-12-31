import type { Application, Cursor, ProjectConfig, Running } from "@boros/application";
import type { z } from "zod";
import type { Caller } from "./access.ts";

/** What a handler gets: the application, who is asking, and what was asked, already read. */
export type Call = {
  readonly app: Application;
  readonly caller: Caller;
  /** The project named in the path, when the path names one. */
  readonly project: ProjectConfig | undefined;
  readonly params: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, unknown>>;
  readonly body: unknown;
  /** The key that makes the request safe to send twice, when the client gave one. */
  readonly idempotencyKey: string | undefined;
  /** The id of the last message of a feed that the client read, when it says so on coming back. */
  readonly lastEventId: string | undefined;
  /** What the entry point knows of this boros: its code, since when it serves, and when its work last made a pass. */
  readonly running: Running;
  /** Tells whoever works that there is something new to do. */
  readonly onWork: () => void;
};

/** Which work a client follows on a feed: the events of a project, after a place of the log. */
export type Following = { readonly project: ProjectConfig; readonly after: Cursor };

/**
 * What a handler answers: a status and one JSON value, or a feed, which is a line that stays open
 * and carries each event of what is followed as it is recorded.
 */
export type Reply = { readonly status: number; readonly body: unknown } | { readonly follow: Following };

/**
 * One operation of the API. The server and the document that describes the API are both made from
 * the list of these, so the document cannot say something the server does not do.
 */
export type Route = {
  readonly method: "GET" | "POST";
  /** The path after the version, with `{name}` where a part of it is a parameter. */
  readonly path: string;
  /** The name of the operation in the document. */
  readonly id: string;
  readonly summary: string;
  readonly query?: z.ZodObject;
  readonly body?: z.ZodType;
  /** The status and the shape of the answer when all goes well. */
  readonly status: number;
  readonly answers: z.ZodType;
  /** Said of a route that answers a feed. `answers` is then the shape of what each message carries. */
  readonly feed?: true;
  readonly records?: true;
  readonly handle: (call: Call) => Reply | Promise<Reply>;
};
