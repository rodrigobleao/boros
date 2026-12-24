import { z } from "zod";

/** The code the system gives when a path is not there. */
export const ABSENT_CODE = "ENOENT";

/** The code the system gives when a file that is to be created is already there. */
export const PRESENT_CODE = "EEXIST";

const CodedSchema = z.object({ code: z.string() });

/**
 * Whether a failure of the system carries this code. Only that code may stand for a default: any
 * other failure, a permission denied or a disk that fails, is a reason to stop and say so.
 */
export function failedWith(error: unknown, code: string): boolean {
  const coded = CodedSchema.safeParse(error);
  return coded.success && coded.data.code === code;
}

/** Whether a failure says that the path is not there. */
export function isAbsence(error: unknown): boolean {
  return failedWith(error, ABSENT_CODE);
}
