import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Clock } from "@boros/application";
import { type Instant, InstantSchema, type Principal, PrincipalSchema } from "@boros/kernel";
import { z } from "zod";
import { TOKEN_BYTES, TOKEN_PREFIX } from "./constants.ts";

/** A SHA-256 in lower-case hexadecimal. */
const DigestSchema = z.string().regex(/^[0-9a-f]{64}$/);

const MAX_NAME_CHARS = 100;

/** A token is told to its owner once. What is kept is its digest, and who it stands for. */
export const TokenSchema = z
  .strictObject({
    /** A name for people, to tell tokens apart and to take one away. */
    name: z.string().min(1).max(MAX_NAME_CHARS),
    sha256: DigestSchema,
    principal: PrincipalSchema,
    /** The instant at which the token stops working. A token kept without it works for ever. */
    expiresAt: InstantSchema.optional(),
  })
  .readonly();
export type Token = z.infer<typeof TokenSchema>;

const MAX_TOKENS = 1_000;

/** The file that says who may call the API. */
export const AccessFileSchema = z.strictObject({ tokens: z.array(TokenSchema).max(MAX_TOKENS).default([]) });
export type AccessFile = z.infer<typeof AccessFileSchema>;

/** Who a token stands for. */
export interface Access {
  principalOf(token: string): Principal | undefined;
}

export function digestOf(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * A new token: random enough that it cannot be guessed, so a plain digest of it is safe to keep.
 * Answers the token, to be shown once, and the entry that the access file keeps.
 */
export function mintToken(
  name: string,
  principal: Principal,
  expiresAt?: Instant,
): { token: string; entry: Token } {
  const token = `${TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`;
  const entry = TokenSchema.parse({
    name,
    sha256: digestOf(token),
    principal,
    ...(expiresAt === undefined ? {} : { expiresAt }),
  });
  return { token, entry };
}

/**
 * Access by the tokens of a file. Every entry is compared, in constant time each, so how long the
 * answer takes says nothing about which token came close. The date of a token is checked only after
 * the digests are compared, and a token whose date has passed is answered as one nobody knows.
 * A token stops working at its date: at that instant and after it, it is refused.
 */
export class TokenAccess implements Access {
  private readonly tokens: readonly Token[];

  private readonly clock: Clock;

  constructor(file: AccessFile, clock: Clock) {
    this.tokens = file.tokens;
    this.clock = clock;
  }

  principalOf(token: string): Principal | undefined {
    const presented = Buffer.from(digestOf(token), "hex");
    let found: Token | undefined;
    for (const entry of this.tokens) {
      if (timingSafeEqual(presented, Buffer.from(entry.sha256, "hex"))) found = entry;
    }
    if (found?.expiresAt !== undefined && this.clock.now() >= found.expiresAt) return undefined;
    return found?.principal;
  }
}
