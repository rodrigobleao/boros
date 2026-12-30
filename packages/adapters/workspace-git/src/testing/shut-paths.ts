import { chmodSync, statSync } from "node:fs";

const SHUT_TO_EVERYONE = 0o000;

export async function whileShut(
  path: string,
  work: () => Promise<void>,
  mode = SHUT_TO_EVERYONE,
): Promise<void> {
  const before = statSync(path).mode;
  chmodSync(path, mode);
  try {
    await work();
  } finally {
    chmodSync(path, before);
  }
}
