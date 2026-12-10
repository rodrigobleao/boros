import type { AiEntry } from "@boros/shared";
import { type KeyStore, validKey } from "../secrets/keys";

export const KEY_USAGE =
  "boros key set <ai-id>    store an apiKey AI's key in the macOS Keychain (asked, not echoed)";

export interface KeyCommandDeps {
  store: KeyStore;
  /** The AI catalogue of the settings. */
  ais: () => AiEntry[];
  /** Reads the key from the user without echoing it. */
  readSecret: (prompt: string) => Promise<string>;
  say: (line: string) => void;
}

/**
 * `boros key set <ai-id>`: asks for the key of an `apiKey` AI and stores it in the Keychain. The key is never
 * printed, written to the settings or sent to the heart; the heart's proxy reads it from the Keychain. Returns the
 * exit code.
 */
export async function runKeyCommand(argv: string[], deps: KeyCommandDeps): Promise<number> {
  const [sub, id, ...extra] = argv;
  if (sub !== "set" || id === undefined || extra.length > 0) {
    deps.say(`usage: ${KEY_USAGE}`);
    return 1;
  }
  const entry = deps.ais().find((e) => e.id === id);
  if (!entry) {
    deps.say(`no AI \`${id}\` in the settings: add it to the catalogue first (Settings > AI)`);
    return 1;
  }
  if (entry.authKind !== "apiKey") {
    deps.say(`\`${id}\` is paid by ${entry.authKind}, not an API key: it needs no key`);
    return 1;
  }
  const key = (await deps.readSecret(`API key for ${id}: `)).trim();
  if (key === "") {
    deps.say("no key entered: nothing stored");
    return 1;
  }
  if (!validKey(key)) {
    deps.say(
      "that is not an API key (8 to 512 printable characters, no spaces, quotes or backslashes): nothing stored",
    );
    return 1;
  }
  await deps.store.set(id, key);
  const where = entry.endpoint ? ` for ${new URL(entry.endpoint.baseUrl).host}` : "";
  deps.say(`stored the key of ${id}${where} in the macOS Keychain`);
  return 0;
}

/**
 * Reads a line from the terminal without echoing it; from a pipe, reads all of stdin. Ctrl-C aborts.
 */
export function readHidden(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    return new Promise((resolve, reject) => {
      let data = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (chunk: string) => {
        data += chunk;
      });
      stdin.on("end", () => resolve(data));
      stdin.on("error", reject);
    });
  }
  process.stdout.write(prompt);
  return new Promise((resolve, reject) => {
    let value = "";
    const done = (error: Error | null) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return done(null);
        if (ch === "\u0003") return done(new Error("cancelled"));
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    stdin.on("data", onData);
  });
}
