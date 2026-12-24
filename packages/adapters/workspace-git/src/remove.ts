import { type Dirent, existsSync } from "node:fs";
import { chmod, readdir, rm } from "node:fs/promises";
import { sep } from "node:path";

/** What its owner may do with a folder that is about to go: read it, write in it and enter it. */
const OWNER_MAY_ALL = 0o700;

/**
 * Lets the owner write in a folder and in every folder under it. A link to a folder is left alone.
 * One that is gone meanwhile needs nothing more: see removeFolder.
 */
async function madeWritable(folder: string): Promise<void> {
  let entries: Dirent[];
  try {
    await chmod(folder, OWNER_MAY_ALL);
    entries = await readdir(folder, { withFileTypes: true });
  } catch (failure) {
    // It is asked whether the folder is still there: one that is being removed may make the system
    // say that it is not there, or on macOS that the argument is invalid.
    if (!existsSync(folder)) return;
    throw failure;
  }
  for (const entry of entries) {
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
 *
 * The removal that failed is not over when it says so: it fails at the first entry that does not
 * go, and goes on removing the others meanwhile. So a folder that was listed to be made writable
 * may be gone a moment later. That is no failure: the second removal takes what is left, whichever
 * of the two removes it.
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
