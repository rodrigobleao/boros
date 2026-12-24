import { z } from "zod";

const ABSENT_CODE = "ENOENT";

export const PRESENT_CODE = "EEXIST";

const CodedSchema = z.object({ code: z.string() });

export function failedWith(error: unknown, code: string): boolean {
  const coded = CodedSchema.safeParse(error);
  return coded.success && coded.data.code === code;
}

export function isAbsence(error: unknown): boolean {
  return failedWith(error, ABSENT_CODE);
}
