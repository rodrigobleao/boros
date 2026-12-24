import { createHmac } from "node:crypto";
import type { Notice, Notifier, ProjectConfig } from "@boros/application";
import { MS_PER_SECOND } from "@boros/kernel";
import { chatMessageOf } from "./chat-message.ts";

const RECEIVER_TAKEN_FOR_DOWN_AFTER_MS = 10 * MS_PER_SECOND;

export const SIGNATURE_HEADER = "x-boros-signature";

export const DATE_HEADER = "x-boros-timestamp";

export function signatureOverDateAndBody(date: string, body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${date}.${body}`).digest("hex")}`;
}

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
    const date = String(notice.at);
    const response = await fetch(target.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [DATE_HEADER]: date,
        ...(secret ? { [SIGNATURE_HEADER]: signatureOverDateAndBody(date, body, secret) } : {}),
      },
      body,
      // why: a notice goes where the project says, and nowhere a receiver would rather send it; held by "does not follow the receiver to another address"
      redirect: "error",
      signal: AbortSignal.timeout(RECEIVER_TAKEN_FOR_DOWN_AFTER_MS),
    });
    if (!response.ok) throw new Error(`The receiver of notices answered ${response.status}.`);
  }
}
