import { mkdtempSync, readdirSync } from "node:fs";
import { join } from "node:path";

export async function askInOwnTemporaryFolder<Value>(folder: string, ask: () => Promise<Value>) {
  const before = process.env["TMPDIR"];
  const temporary = mkdtempSync(join(folder, "temporary-"));
  process.env["TMPDIR"] = temporary;
  try {
    const answer = await ask().catch((error: unknown) => error);
    return { answer, left: readdirSync(temporary) };
  } finally {
    if (before === undefined) delete process.env["TMPDIR"];
    else process.env["TMPDIR"] = before;
  }
}
