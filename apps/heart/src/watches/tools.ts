import { z } from "zod";
import type { InspectorTool } from "../inspector/types";
import { type CancelResult, MAX_WATCH_MINUTES, type Watches } from "./watches";

/** The names of the watch tools, as the heart names them to the session supervisor's relay. */
export const WATCH_TOOL_NAMES = [
  "boros_watch",
  "boros_goal",
  "boros_watch_cancel",
  "boros_watch_list",
] as const;

type Port = Pick<Watches, "create" | "cancel" | "list">;

const minutes = z
  .number()
  .int()
  .min(1)
  .max(MAX_WATCH_MINUTES)
  .optional()
  .describe("Minutes until the watch expires; default one day, at most 14 days.");
const title = z.string().min(1).max(200);
const WatchInput = z.object({
  title,
  condition: z
    .object({ type: z.string() })
    .passthrough()
    .describe("cards_done {cards}, card_status {card, status} or quota_reset {runtime}."),
  minutes,
});
const GoalInput = z.object({ title, cards: z.array(z.string().min(1)).min(1).max(50), minutes });
const CancelInput = z.object({ id: z.string().min(1) });
const NoInput = z.object({});

const CANCELLED: Record<CancelResult, (id: string) => string> = {
  cancelled: (id) => `Cancelled ${id}.`,
  already_cancelled: (id) => `${id} was already cancelled.`,
  expired: (id) => `${id} had already expired; nothing to cancel.`,
  deadline_passed: (id) =>
    `${id} is past its deadline, so it is no longer cancelled: it ends by the events recorded before the deadline.`,
  not_found: (id) => `No active watch ${id} in this project.`,
};

/** A tool's input, parsed at its boundary: what does not fit is told to the head, never thrown. */
function parsed<T>(
  schema: z.ZodType<T>,
  raw: unknown,
): { ok: true; value: T } | { ok: false; error: string } {
  const r = schema.safeParse(raw ?? {});
  return r.success
    ? { ok: true, value: r.data }
    : {
        ok: false,
        error: `Invalid input: ${r.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`,
      };
}

const refuse = (): string => "Watches belong to a project: use them from a project's chat.";

/**
 * The tools a head uses to wait without a model (boros#797): a watch wakes it once when a condition holds, a goal
 * pins a checklist of cards. They are tools only (no fenced-block form), and each is idempotent: a registration
 * repeated by a replayed call answers the watch that exists (also one that already fired, while its condition still
 * holds), and a repeated cancellation says so. With no `watches`
 * the tools are the catalogue the session supervisor describes to its agents: their calls run in the heart.
 */
export function watchTools(watches: Port | null, project: string | null, session: string): InspectorTool[] {
  const run =
    <T>(schema: z.ZodType<T>, use: (w: Port, p: string, input: T) => string | Promise<string>) =>
    async (raw: unknown): Promise<string> => {
      if (!watches) return "Watch tools run in the heart, not in the session supervisor.";
      if (project === null) return refuse();
      const input = parsed(schema, raw);
      return input.ok ? use(watches, project, input.value) : input.error;
    };
  return [
    {
      name: "boros_watch",
      description:
        "Wake this chat once when a condition holds, instead of promising to report later. Costs nothing while it waits.",
      input: WatchInput,
      readOnly: false as const,
      handler: run(WatchInput, (w, p, i) => {
        const made = w.create({
          project: p,
          session,
          title: i.title,
          condition: i.condition,
          minutes: i.minutes,
        });
        if (!made.ok) return made.error;
        if (made.ended)
          return `Watch "${made.title}" already fired (id ${made.id}) and its condition still holds: nothing new to wait for.`;
        if (made.fired)
          return `Watch "${made.title}" fired at once (id ${made.id}): its condition already holds, so nothing is left to wait for and this chat gets its one turn now.`;
        return `${made.existing ? "Already watching" : "Watching"} "${made.title}" (id ${made.id}).`;
      }),
    },
    {
      name: "boros_goal",
      description:
        "Pin a checklist of cards in this chat: it shows each card's state in run order and updates by itself, and ends with one line saying how long it took. Costs no model call.",
      input: GoalInput,
      readOnly: false as const,
      handler: run(GoalInput, (w, p, i) => {
        const made = w.create({
          project: p,
          session,
          title: i.title,
          condition: { type: "cards_done", cards: i.cards },
          minutes: i.minutes,
          goal: true,
        });
        if (!made.ok) return made.error;
        if (made.ended)
          return `Goal "${made.title}" is already done (id ${made.id}): every card of it is done, and its line is in the chat.`;
        if (made.fired)
          return `Goal "${made.title}" is already done (id ${made.id}): every card of it is done, so nothing is pinned and its one line goes to the chat.`;
        return `Goal "${made.title}" ${made.existing ? "is already pinned" : "pinned"} (id ${made.id}).`;
      }),
    },
    {
      name: "boros_watch_cancel",
      description: "Cancel an active watch or goal by its id.",
      input: CancelInput,
      readOnly: false as const,
      handler: run(CancelInput, (w, p, i) => CANCELLED[w.cancel(p, i.id)](i.id)),
    },
    {
      name: "boros_watch_list",
      description: "List this project's active watches and goals, with their ids.",
      input: NoInput,
      readOnly: false as const,
      handler: run(NoInput, (w, p) => {
        const list = w.list(p);
        return list.length === 0
          ? "No active watches."
          : list.map((x) => `${x.id} ${x.kind}: ${x.title} (until ${x.expiresAt ?? "never"})`).join("\n");
      }),
    },
  ];
}

/** The tools as the supervisor describes them to an agent; their handlers refuse, the calls run in the heart. */
export function watchCatalogue(): InspectorTool[] {
  return watchTools(null, null, "");
}
