import { randomBytes, randomInt } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { Db } from "../db/database";

const ELEVATION_MS = 5 * 60_000;
const PAIRING_MS = 10 * 60_000;

/**
 * Passkey auth (decision 37): the UI is reachable only through Tailscale, and each device registers a passkey
 * once. The first device needs a pairing code printed on the Mac (`boros pair`), so being on the tailnet is not
 * enough to take control. Sensitive actions require a fresh biometric check ("elevation").
 */
export class Passkeys {
  private challenges = new Map<string, string>();

  constructor(private readonly db: Db) {}

  hasDevices(): boolean {
    return (this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM passkeys")?.n ?? 0) > 0;
  }

  newPairingCode(): string {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    this.db.kvSet("auth.pairing", JSON.stringify({ code, expires: Date.now() + PAIRING_MS }));
    return code;
  }

  private checkPairing(code: string | undefined): boolean {
    const raw = this.db.kvGet("auth.pairing");
    if (!raw || !code) return false;
    const p = JSON.parse(raw) as { code: string; expires: number };
    return p.code === code && Date.now() < p.expires;
  }

  async registrationOptions(rpID: string, pairingCode: string | undefined, authenticated: boolean) {
    if (!authenticated && !this.checkPairing(pairingCode))
      throw new Error("pairing code required (run `boros pair` on the Mac)");
    const existing = this.db.all<{ id: string }>("SELECT id FROM passkeys");
    const options = await generateRegistrationOptions({
      rpName: "BOROS",
      rpID,
      userName: "owner",
      attestationType: "none",
      excludeCredentials: existing.map((e) => ({ id: e.id })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    this.challenges.set("register", options.challenge);
    return options;
  }

  async register(
    response: Parameters<typeof verifyRegistrationResponse>[0]["response"],
    origin: string,
    rpID: string,
    device: string,
  ) {
    const expectedChallenge = this.challenges.get("register");
    if (!expectedChallenge) throw new Error("no registration in progress");
    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    });
    if (!result.verified) throw new Error("registration failed");
    const c = result.registrationInfo.credential;
    this.db.run(
      "INSERT INTO passkeys (id, public_key, counter, transports, device, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      c.id,
      Buffer.from(c.publicKey).toString("base64"),
      c.counter,
      JSON.stringify(c.transports ?? []),
      device,
      new Date().toISOString(),
    );
    this.db.run("DELETE FROM kv WHERE key = 'auth.pairing'");
    this.challenges.delete("register");
    return this.issue(c.id, true);
  }

  async authenticationOptions(rpID: string) {
    const options = await generateAuthenticationOptions({ rpID, userVerification: "required" });
    this.challenges.set("auth", options.challenge);
    return options;
  }

  async authenticate(
    response: Parameters<typeof verifyAuthenticationResponse>[0]["response"],
    origin: string,
    rpID: string,
    elevateToken?: string,
  ) {
    const expectedChallenge = this.challenges.get("auth");
    if (!expectedChallenge) throw new Error("no authentication in progress");
    const row = this.db.get<{ id: string; public_key: string; counter: number; transports: string }>(
      "SELECT * FROM passkeys WHERE id = ?",
      response.id,
    );
    if (!row) throw new Error("unknown passkey");
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: row.id,
        publicKey: new Uint8Array(Buffer.from(row.public_key, "base64")),
        counter: row.counter,
        transports: JSON.parse(row.transports),
      },
    });
    if (!result.verified) throw new Error("authentication failed");
    this.db.run("UPDATE passkeys SET counter = ? WHERE id = ?", result.authenticationInfo.newCounter, row.id);
    this.challenges.delete("auth");
    if (elevateToken && this.valid(elevateToken)) {
      this.db.run(
        "UPDATE auth_sessions SET elevated_until = ? WHERE token = ?",
        new Date(Date.now() + ELEVATION_MS).toISOString(),
        elevateToken,
      );
      return elevateToken;
    }
    return this.issue(row.id, true);
  }

  private issue(passkeyId: string, elevated: boolean): string {
    const token = randomBytes(32).toString("base64url");
    this.db.run(
      "INSERT INTO auth_sessions (token, passkey_id, created_at, elevated_until) VALUES (?, ?, ?, ?)",
      token,
      passkeyId,
      new Date().toISOString(),
      elevated ? new Date(Date.now() + ELEVATION_MS).toISOString() : null,
    );
    return token;
  }

  valid(token: string | undefined): boolean {
    if (!token) return false;
    return (
      this.db.get<{ token: string }>("SELECT token FROM auth_sessions WHERE token = ?", token) !== undefined
    );
  }

  elevated(token: string | undefined): boolean {
    if (!token) return false;
    const row = this.db.get<{ elevated_until: string | null }>(
      "SELECT elevated_until FROM auth_sessions WHERE token = ?",
      token,
    );
    return !!row?.elevated_until && new Date(row.elevated_until).getTime() > Date.now();
  }
}
