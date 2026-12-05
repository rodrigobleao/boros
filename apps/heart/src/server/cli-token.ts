import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";

/**
 * The token that lets local tools on this Mac control the heart through `boros` (ADR 0022). Created once, readable
 * only by its owner; agents never see it, since their sandbox denies `~/.boros`.
 */
export function ensureCliToken(file: string): string {
  if (existsSync(file)) {
    chmodSync(file, 0o600);
    const token = readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(token)) return token;
  }
  const token = randomBytes(32).toString("hex");
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
}

/** Whether an Authorization header carries the token, compared in constant time. */
export function bearerMatches(expected: string, header: string | undefined): boolean {
  const given = /^Bearer ([0-9a-f]{64})$/.exec(header ?? "")?.[1];
  if (!given) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}
