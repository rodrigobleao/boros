import { chmod, readdir, rm } from "node:fs/promises";
import { sep } from "node:path";

/** What its owner may do with a folder that is about to go: read it, write in it and enter it. */
const OWNER_MAY_ALL = 0o700;

/** Lets the owner write in a folder and in every folder under it. A link to a folder is left alone. */
async function madeWritable(folder: string): Promise<void> {
  await chmod(folder, OWNER_MAY_ALL);
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) await madeWritable(`${folder}${sep}${entry.name}`);
  }
}

/**
 * Removes a folder with everything in it. One that is not there is no failure: the order that
 * leads here may be given twice.
 *
 * A run may leave a folder that nobody may write in, as the stores of some package managers are,
 * and nothing under such a folder can be removed. So when the removal fails, everything in the
 * folder is made writable and the removal is tried once more. A folder that still does not go
 * fails the order with its path and with what the system said: whoever reads it removes the folder
 * by hand, and the order goes on from there when it is given again.
 */
export async function removeFolder(path: string): Promise<void> {
  const whole = { recursive: true, force: true };
  try {
    await rm(path, whole);
  } catch {
    try {
      await madeWritable(path);
      await rm(path, whole);
    } catch (failure) {
      throw new Error(
        `The folder ${path} could not be removed, also with everything in it made writable. Remove it by hand, and give the order again. The system said: ${String(failure)}`,
      );
    }
  }
}
