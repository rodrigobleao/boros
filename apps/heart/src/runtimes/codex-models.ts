import { z } from "zod";
import { type AppServerConnect, spawnAppServer } from "./codex-limits";
import type { ModelListing } from "./types";

const ModelId = z.string().trim().min(1);
const Model = z.union([
  z.object({ model: ModelId }).transform((m) => m.model),
  z.object({ id: ModelId }).transform((m) => m.id),
]);
const Reply = z.object({
  id: z.number(),
  error: z.object({ message: z.string().optional() }).optional(),
  result: z.object({ data: z.array(Model), nextCursor: z.string().nullish() }).optional(),
});

const TIMEOUT_MS = 20_000;

/** The result of a model read: the models, or why there are none (nothing is invented). */
export type CodexModelRead = { models: ModelListing; reason: null } | { models: null; reason: string };

/**
 * Lists the models Codex offers with `model/list` over `codex app-server`; starts no model turn. An old Codex
 * without the method, an error or a silent server gives `models: null` and a plain reason.
 */
export async function readCodexModels(
  connect: AppServerConnect = spawnAppServer,
  timeoutMs = TIMEOUT_MS,
): Promise<CodexModelRead> {
  let conn: ReturnType<AppServerConnect>;
  try {
    conn = connect();
  } catch (err) {
    return { models: null, reason: `Codex app-server did not start: ${message(err)}` };
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<CodexModelRead>((resolve) => {
      timer = setTimeout(
        () => resolve({ models: null, reason: `Codex app-server did not answer in ${timeoutMs} ms` }),
        timeoutMs,
      );
    });
    const exchange = (async (): Promise<CodexModelRead> => {
      conn.send({
        id: 1,
        method: "initialize",
        params: { clientInfo: { name: "boros", title: "boros", version: "0" } },
      });
      conn.send({ method: "initialized", params: {} });
      const ids = new Set<string>();
      const cursors = new Set<string>();
      let id = 2;
      conn.send({ id, method: "model/list", params: {} });
      for await (const line of conn.lines) {
        let raw: unknown;
        try {
          raw = JSON.parse(line);
        } catch {
          continue;
        }
        if (typeof raw !== "object" || !raw || !("id" in raw) || raw.id !== id) continue;
        const reply = Reply.safeParse(raw).data;
        if (reply?.error)
          return {
            models: null,
            reason: `Codex could not list its models: ${reply.error.message ?? "refused"}`,
          };
        if (!reply?.result)
          return { models: null, reason: "Codex answered with a model list in an unknown shape" };
        for (const model of reply.result.data) ids.add(model);
        const cursor = reply.result.nextCursor;
        if (!cursor) return { models: { ids: [...ids], source: "reported" }, reason: null };
        if (cursors.has(cursor)) return { models: null, reason: "Codex repeated a model list page" };
        cursors.add(cursor);
        id++;
        conn.send({ id, method: "model/list", params: { cursor } });
      }
      return { models: null, reason: "Codex app-server ended without listing models" };
    })().catch((err) => ({ models: null, reason: `Codex could not list its models: ${message(err)}` }));
    return await Promise.race([exchange, timeout]);
  } finally {
    clearTimeout(timer);
    conn.close();
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
