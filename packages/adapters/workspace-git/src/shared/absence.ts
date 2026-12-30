import { failedWith, isAbsence } from "@boros/kernel";

// why: a run may settle a clash by putting a file where a folder was; held by "are none when the folder of the file became a file"
const PARENT_BECAME_A_FILE_CODE = "ENOTDIR";

export async function readIfThere<Read>(reading: Promise<Read>): Promise<Read | undefined> {
  try {
    return await reading;
  } catch (failure) {
    if (isAbsence(failure) || failedWith(failure, PARENT_BECAME_A_FILE_CODE)) return undefined;
    throw failure;
  }
}
