import { Agent } from "node:https";

export function agentThatTrustsAnyone(): Agent {
  // ruleid: boros.certificate-check-off
  return new Agent({ rejectUnauthorized: false });
}

export function trustEveryCertificate(): void {
  // ruleid: boros.certificate-check-off
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
}

export function environmentThatTrustsAnyone(): Record<string, string> {
  // ruleid: boros.certificate-check-off
  return { NODE_TLS_REJECT_UNAUTHORIZED: "0" };
}

export function agentThatChecks(authority: string): Agent {
  // ok: boros.certificate-check-off
  return new Agent({ rejectUnauthorized: true, ca: authority });
}
