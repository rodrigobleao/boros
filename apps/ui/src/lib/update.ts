import type { FeastUpdate, FeastUpdateWait } from "@boros/shared";

/** A time of day on this device's clock, HH:MM. */
export function clockTime(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Why a batched patch release has not gone out yet, in words. */
export function waitText(wait: FeastUpdateWait): string {
  const at = wait.until ? ` (next try at ${clockTime(wait.until)})` : "";
  switch (wait.reason) {
    case "main_ci":
      return `waiting for main's CI to be green${at}`;
    case "retry":
      return `waiting for a retry after a failed step${at}`;
    case "in_progress":
      return "waiting for the release in progress";
    case "kill_switch":
      return "held by the kill switch";
    case "offline":
      return "waiting for boros to be back online";
    case "starting":
      return "going out now";
  }
}

/**
 * The line the board shows for a self-update of boros waiting to apply (FIX-75), or null when none is due. Batched
 * merges say when they apply, or, once that time passed or Update now was asked for, what they wait for; a drain says
 * when the cards still running are checkpointed.
 */
export function updateLine(update: FeastUpdate | null | undefined): string | null {
  if (!update) return null;
  const at = clockTime(update.applyAt);
  if (update.state === "batched") {
    const merges = `${update.merges} merge${update.merges === 1 ? "" : "s"}`;
    const waiting = update.release?.waiting;
    if (waiting) return `update batched (${merges}): ${waitText(waiting)}`;
    return `update batched: applies at ${at} (${merges})`;
  }
  return `boros is updating itself: new cards wait, except small ones that end before ${at}`;
}

/** The Update now button next to the "update batched" line: its label and whether it can be tapped. */
export interface UpdateNowButton {
  label: "Update now" | "updating…";
  disabled: boolean;
}

/**
 * The Update now button for a batched patch release, or null when there is none to release early (no batch, a drain, or
 * a batch of a heart that follows main). Once asked for, by the button, `boros release now` or the endpoint, or while
 * this device's request is under way (`sending`), it reads "updating…" and is disabled.
 */
export function updateNowButton(
  update: FeastUpdate | null | undefined,
  sending = false,
): UpdateNowButton | null {
  if (update?.state !== "batched" || !update.release) return null;
  return update.release.requested || sending
    ? { label: "updating…", disabled: true }
    : { label: "Update now", disabled: false };
}

/** The path the app's Update now posts to. */
export const UPDATE_NOW_PATH = "/api/release/now";

/**
 * Update now from the app: asks the heart to release the batched update early. It names the batch the button was shown
 * (`batch`), so a tap that reaches the heart after that batch went out starts nothing for the one that replaced it.
 * Resolves with what to show: the heart's reply, or its error.
 */
export async function requestUpdateNow(
  post: (path: string, body: { batch: string }) => Promise<{ reply: string }>,
  batch: string,
): Promise<{ ok: boolean; text: string }> {
  try {
    return { ok: true, text: (await post(UPDATE_NOW_PATH, { batch })).reply };
  } catch (e) {
    return { ok: false, text: e instanceof Error ? e.message : String(e) };
  }
}

/** The heart's answer to this device's Update now, kept with the batch it was asked for (its `applyAt`). */
export interface UpdateNowAnswer {
  text: string;
  applyAt: string;
}

/**
 * The answer to show under the update line: only while the batch it was asked for is still on the board. Once that
 * batch goes out, a later batch or a drain shows no stale answer.
 */
export function shownAnswer(
  answer: UpdateNowAnswer | null,
  update: FeastUpdate | null | undefined,
): string | null {
  if (!answer || update?.state !== "batched" || !update.release) return null;
  return answer.applyAt === update.applyAt ? answer.text : null;
}
