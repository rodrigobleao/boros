import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SHORT_ON_EVERY_SYSTEM = "/tmp";
const LONGEST_PLACE_CHARS = 20;

export function makeShortTemporaryFolder(): string {
  const place = tmpdir().length > LONGEST_PLACE_CHARS ? SHORT_ON_EVERY_SYSTEM : tmpdir();
  return mkdtempSync(join(place, "b-"));
}

export function temporaryFolderExpectedOf(folderOfGate: string): string {
  const digest = createHash("sha256").update(folderOfGate).digest("hex");
  return join(tmpdir(), `boros-${digest.slice(0, 16)}`);
}

export function refusalOf(path: string, whatIsThere: string): string {
  return `${path} is the place of the temporary folder of a gate, and what is there is ${whatIsThere}. boros left it as it is: see whose it is and take it away.`;
}

export function leaveTemporaryFolderOf(folderOfGate: string): string {
  const folder = temporaryFolderExpectedOf(folderOfGate);
  const closed = join(folder, "closed");
  mkdirSync(closed, { recursive: true });
  writeFileSync(join(closed, "draft"), "of a dead boros");
  chmodSync(closed, 0o500);
  return folder;
}
