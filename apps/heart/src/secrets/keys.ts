import { execa } from "execa";

/**
 * Where API keys live (HEART-57): the macOS Keychain on the Mac, a map in tests. Keys are only ever read by the heart's
 * key proxy and written by `boros key set`; nothing else sees them.
 */
export interface KeyStore {
  /** The key of an AI entry; null when none is stored. */
  get(entryId: string): Promise<string | null>;
  set(entryId: string, key: string): Promise<void>;
}

/** Every key of an entry id is one Keychain item of this service, its account being the entry id. */
export const KEYCHAIN_SERVICE = "boros-api-key";

/** `security` exits with this code when no item matches. */
const NOT_FOUND = 44;

/**
 * What a key may hold: printable ASCII without spaces, quotes or backslashes. Every provider's keys fit, and it keeps
 * the key safe to quote in `security -i`'s command line, which reads it from stdin rather than the process arguments.
 */
const KEY_SHAPE = /^[!#-[\]-~]{8,512}$/;

export function validKey(key: string): boolean {
  return KEY_SHAPE.test(key);
}

const ENTRY_ID = /^[a-z0-9][a-z0-9._-]*$/;

function checkEntryId(entryId: string): void {
  if (!ENTRY_ID.test(entryId)) throw new Error(`not an AI entry id: ${JSON.stringify(entryId)}`);
}

export type SecurityRun = (
  args: string[],
  input?: string,
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

const runSecurity: SecurityRun = async (args, input) => {
  const r = await execa("/usr/bin/security", args, {
    reject: false,
    timeout: 15_000,
    ...(input === undefined ? {} : { input }),
  });
  return { exitCode: r.exitCode ?? 1, stdout: String(r.stdout), stderr: String(r.stderr) };
};

/**
 * The macOS login Keychain, through `/usr/bin/security`. A key is written through `security -i` on stdin, so it never
 * shows in a process list; it is read back to check it was stored. Errors carry `security`'s message, never the key.
 */
export class MacKeychain implements KeyStore {
  constructor(private readonly run: SecurityRun = runSecurity) {}

  async get(entryId: string): Promise<string | null> {
    checkEntryId(entryId);
    const r = await this.run(["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", entryId, "-w"]);
    if (r.exitCode === NOT_FOUND) return null;
    if (r.exitCode !== 0)
      throw new Error(
        `the Keychain could not be read for ${entryId}: ${r.stderr.trim() || `exit ${r.exitCode}`}`,
      );
    const key = r.stdout.replace(/\r?\n$/, "");
    return key === "" ? null : key;
  }

  async set(entryId: string, key: string): Promise<void> {
    checkEntryId(entryId);
    if (!validKey(key))
      throw new Error("not an API key: 8 to 512 printable characters, no spaces, quotes or backslashes");
    const command = `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${entryId} -l "boros API key (${entryId})" -w "${key}"\n`;
    const r = await this.run(["-i"], command);
    if (r.exitCode !== 0)
      throw new Error(
        `the Keychain refused the key for ${entryId}: ${r.stderr.trim() || `exit ${r.exitCode}`}`,
      );
    if ((await this.get(entryId)) !== key)
      throw new Error(
        `the Keychain did not keep the key for ${entryId}: ${r.stderr.trim() || "unknown reason"}`,
      );
  }
}

/** Keys in memory: tests, and a heart started without the Keychain (it has no keys). */
export class MemoryKeyStore implements KeyStore {
  private readonly keys = new Map<string, string>();

  constructor(initial: Record<string, string> = {}) {
    for (const [id, key] of Object.entries(initial)) this.keys.set(id, key);
  }

  async get(entryId: string): Promise<string | null> {
    return this.keys.get(entryId) ?? null;
  }

  async set(entryId: string, key: string): Promise<void> {
    this.keys.set(entryId, key);
  }
}
