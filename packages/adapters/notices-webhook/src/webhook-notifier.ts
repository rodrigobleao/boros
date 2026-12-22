import { createHmac } from "node:crypto";
import type { Notice, Notifier, ProjectConfig } from "@boros/application";
import { MS_PER_SECOND } from "@boros/kernel";
import { chatMessageOf } from "./chat-message.ts";

/** A receiver that does not answer in this long is taken for down, and the notice is tried again later. */
const TIMEOUT_MS = 10 * MS_PER_SECOND;

/** The header that carries the signature of a notice, in the form that forges use for theirs. */
export const SIGNATURE_HEADER = "x-boros-signature";

/** The signature of a body under a secret: the receiver computes it too, and compares. */
export function signatureOf(body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

/**
 * Sends each notice to the address that the project names, as JSON, or as a chat message when the
 * project asks. When the project names a variable that holds a secret, the notice is signed with
 * it, so that the receiver can tell that boros sent it. A project that names no address gets no
 * notice.
 */
export class WebhookNotifier implements Notifier {
  private readonly environment: Readonly<Record<string, string | undefined>>;

  constructor(environment: Readonly<Record<string, string | undefined>> = process.env) {
    this.environment = environment;
  }

  async announce(project: ProjectConfig, notice: Notice): Promise<void> {
    const target = project.notices;
    if (!target) return;
    const body = JSON.stringify(target.format === "chat" ? { text: chatMessageOf(notice) } : notice);
    const secret = target.secretVariable === undefined ? undefined : this.environment[target.secretVariable];
    if (target.secretVariable !== undefined && !secret) {
      throw new Error(`The variable ${target.secretVariable}, which signs the notices, is not set.`);
    }
    const response = await fetch(target.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(secret ? { [SIGNATURE_HEADER]: signatureOf(body, secret) } : {}),
      },
      body,
      // A notice goes where the project says, and nowhere a receiver would rather send it.
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`The receiver of notices answered ${response.status}.`);
  }
}
