import { createHmac } from "node:crypto";
import type { Notice, NoticeOfNoStream, Notifier, ProjectConfig } from "@boros/application";
import { type Instant, MS_PER_SECOND } from "@boros/kernel";
import { chatMessageOf } from "./chat-message.ts";
import { writeEndOfDrainForChat } from "./drain-message.ts";
import { writeQueueStopForChat } from "./queue-stop-message.ts";

/** A receiver that does not answer in this long is taken for down, and the notice is tried again later. */
const TIMEOUT_MS = 10 * MS_PER_SECOND;

/** The header that carries the signature of a notice, in the form that forges use for theirs. */
export const SIGNATURE_HEADER = "x-boros-signature";

/** The header that carries the date of a notice, in milliseconds, as the signature covers it. */
export const DATE_HEADER = "x-boros-timestamp";

/**
 * The signature of a notice under a secret, over its date and its body together: the receiver
 * computes it too from the date header and the body, and compares, so a notice presented with
 * another date does not verify.
 */
export function signatureOf(date: string, body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${date}.${body}`).digest("hex")}`;
}

function writeNoticeForChat(notice: Notice | NoticeOfNoStream): string {
  if (!("kind" in notice)) return chatMessageOf(notice);
  switch (notice.kind) {
    case "queue_stopped":
      return writeQueueStopForChat(notice);
    case "drain_ended":
      return writeEndOfDrainForChat(notice);
  }
}

function dateOfNotice(notice: Notice | NoticeOfNoStream): Instant {
  if (!("kind" in notice)) return notice.at;
  switch (notice.kind) {
    case "queue_stopped":
      return notice.since;
    case "drain_ended":
      return notice.endedAt;
  }
}

/**
 * Sends each notice to the address that the project names, as JSON, or as a chat message when the
 * project asks. When the project names a variable that holds a secret, the notice is signed with
 * it, over its date and its body, so that the receiver can tell that boros sent it, and when. A
 * project that names no address gets no notice.
 */
export class WebhookNotifier implements Notifier {
  private readonly environment: Readonly<Record<string, string | undefined>>;

  constructor(environment: Readonly<Record<string, string | undefined>> = process.env) {
    this.environment = environment;
  }

  async announce(project: ProjectConfig, notice: Notice | NoticeOfNoStream): Promise<void> {
    const target = project.notices;
    if (!target) return;
    const body = JSON.stringify(target.format === "chat" ? { text: writeNoticeForChat(notice) } : notice);
    const secret = target.secretVariable === undefined ? undefined : this.environment[target.secretVariable];
    if (target.secretVariable !== undefined && !secret) {
      throw new Error(`The variable ${target.secretVariable}, which signs the notices, is not set.`);
    }
    const date = String(dateOfNotice(notice));
    const response = await fetch(target.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [DATE_HEADER]: date,
        ...(secret ? { [SIGNATURE_HEADER]: signatureOf(date, body, secret) } : {}),
      },
      body,
      // A notice goes where the project says, and nowhere a receiver would rather send it.
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`The receiver of notices answered ${response.status}.`);
  }
}
