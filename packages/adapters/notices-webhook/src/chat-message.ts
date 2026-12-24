import type { Notice } from "@boros/application";
import { MICRO_USD_PER_USD } from "@boros/kernel";

/** As much of a commit id as the command line shows, so that the same letters find it in both. */
const COMMIT_SHOWN_CHARS = 10;

/** Cents, because a cost shown to the tenth of a cent is noise in a message that someone skims. */
const COST_DIGITS = 2;

function costShown(microUsd: number): string {
  return `$${(microUsd / MICRO_USD_PER_USD).toFixed(COST_DIGITS)}`;
}

/**
 * The whole text on one line: a detail may run over many, and the message is at most two lines. Its
 * first line alone may say nothing, as when what a gate printed starts with an empty one.
 */
function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

/**
 * Slack reads `text` as markup: `<!channel>` notifies everyone and `<url|label>` shows a link under
 * a false name. Its guidance for incoming webhooks is to escape these three characters. The detail
 * is written in part by agents, so it is escaped.
 */
function escaped(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** A line that ends a sentence ends with a period, so that the reference to the notice reads apart from it. */
function sentence(text: string): string {
  return text.endsWith(".") ? text : `${text}.`;
}

/**
 * The notice as the text of a chat message: one line that says which stream and how it ended, and
 * for work that stopped, a second with why. Work in the trunk that changed nothing says so: the
 * request already held. The message ends with the id of the notice, so that whoever receives it
 * twice can tell a repeat from a new one.
 */
export function chatMessageOf(notice: Notice): string {
  const stream = escaped(`${notice.project}/${notice.stream}`);
  const cost = costShown(notice.usage.costMicroUsd);
  const reference = ` Notice ${escaped(notice.id)}.`;
  if (notice.ending === "merged") {
    const commit = notice.commit === undefined ? "" : ` as ${notice.commit.slice(0, COMMIT_SHOWN_CHARS)}`;
    const held = notice.changedNothing ? ": the request already held, nothing was changed" : "";
    return `Stream ${stream} is in the trunk${commit}${held}. Cost: ${cost}.${reference}`;
  }
  const detail = oneLine(notice.detail ?? "");
  const said = detail === "" ? "" : `: ${escaped(detail)}`;
  const why = sentence(`Reason: ${notice.reason ?? "unknown"}${said}`);
  return `Stream ${stream} is parked. Cost: ${cost}.\n${why}${reference}`;
}
