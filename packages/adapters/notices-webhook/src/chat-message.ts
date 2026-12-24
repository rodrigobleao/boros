import { type Notice, oneLine } from "@boros/application";
import { MICRO_USD_PER_USD } from "@boros/kernel";

const COMMIT_CHARS_SHOWN_BY_COMMAND_LINE = 10;

const COST_DIGITS_OF_CENTS = 2;

function costShownToTheCent(microUsd: number): string {
  return `$${(microUsd / MICRO_USD_PER_USD).toFixed(COST_DIGITS_OF_CENTS)}`;
}

function escapeChatMarkup(text: string): string {
  // why: Slack reads the text as markup, where <!channel> notifies everyone and a link may show a false name; held by "escapes the markup of the chat in what an agent wrote"
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function endSentenceWithPeriod(text: string): string {
  return text.endsWith(".") ? text : `${text}.`;
}

export function chatMessageOf(notice: Notice): string {
  const stream = escapeChatMarkup(`${notice.project}/${notice.stream}`);
  const cost = costShownToTheCent(notice.usage.costMicroUsd);
  const reference = ` Notice ${escapeChatMarkup(notice.id)}.`;
  if (notice.ending === "merged") {
    const commit =
      notice.commit === undefined ? "" : ` as ${notice.commit.slice(0, COMMIT_CHARS_SHOWN_BY_COMMAND_LINE)}`;
    const held = notice.changedNothing ? ": the request already held, nothing was changed" : "";
    return `Stream ${stream} is in the trunk${commit}${held}. Cost: ${cost}.${reference}`;
  }
  // why: the first line of a detail may say nothing, as when what a gate printed starts with an empty one; held by "says what a gate printed after the words that lead to it, when that starts with an empty line"
  const detail = oneLine(notice.detail ?? "");
  const said = detail === "" ? "" : `: ${escapeChatMarkup(detail)}`;
  const why = endSentenceWithPeriod(`Reason: ${notice.reason ?? "unknown"}${said}`);
  return `Stream ${stream} is parked. Cost: ${cost}.\n${why}${reference}`;
}
