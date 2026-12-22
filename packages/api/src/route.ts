import type { Application, ProjectConfig } from "@boros/application";
import type { Action, Principal } from "@boros/kernel";
import type { z } from "zod";

/** What a handler gets: the application, who is asking, and what was asked, already read. */
export type Call = {
  readonly app: Application;
  readonly principal: Principal;
  /** The project named in the path, when the path names one. It belongs to the organization of the caller. */
  readonly project: ProjectConfig | undefined;
  readonly params: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, unknown>>;
  readonly body: unknown;
  /** The key that makes the request safe to send twice, when the client gave one. */
  readonly idempotencyKey: string | undefined;
  /** Tells whoever works that there is something new to do. */
  readonly onWork: () => void;
};

/** What a handler answers: one JSON value, or lines of JSON for a trail that may be long. */
export type Reply =
  | { readonly status: number; readonly body: unknown }
  | { readonly status: number; readonly lines: readonly unknown[] };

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
  /** What the caller must be allowed to do, in the project of the path or across the organization. */
  readonly needs: Action;
  readonly query?: z.ZodObject;
  readonly body?: z.ZodType;
  /** The status and the shape of the answer when all goes well. */
  readonly status: number;
  readonly answers: z.ZodType;
  /** Whether the answer is lines of JSON, one value per line. */
  readonly inLines?: boolean;
  readonly handle: (call: Call) => Reply | Promise<Reply>;
};
