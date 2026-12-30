import { z } from "zod";
import { StreamIdSchema } from "../shared/ids.ts";
import { MAX_STEPS } from "./plan.ts";

export const FIRST_PART = 1;

const MIN_PARTS_OF_REQUEST = 2;

// why: each step of a plan may become a part of its own, and a plan holds no more steps than this; held by "may be as many as the steps of the longest plan"
export const MAX_PARTS_OF_REQUEST = MAX_STEPS;

export const PartOfRequestSchema = z
  .object({
    original: StreamIdSchema,
    number: z.number().int().min(FIRST_PART),
    count: z.number().int().min(MIN_PARTS_OF_REQUEST).max(MAX_PARTS_OF_REQUEST),
  })
  .refine(({ number, count }) => number <= count, { error: "a part is numbered above how many there are" })
  .readonly();
export type PartOfRequest = z.infer<typeof PartOfRequestSchema>;

export const NamesOfPartsSchema = z
  .array(StreamIdSchema)
  .min(MIN_PARTS_OF_REQUEST)
  .max(MAX_PARTS_OF_REQUEST)
  .refine((parts) => new Set(parts).size === parts.length, { error: "two parts have one name" })
  .readonly();
export type NamesOfParts = z.infer<typeof NamesOfPartsSchema>;

const MIN_STEPS_OF_PART = 1;

export const StepsOfPartsSchema = z.array(z.number().int().min(MIN_STEPS_OF_PART)).readonly();

export function cutStepsByLimit(steps: number, maxStepsPerStream: number): number[] {
  const parts = Math.ceil(steps / maxStepsPerStream);
  return Array.from({ length: parts }, (_, index) =>
    Math.min(maxStepsPerStream, steps - index * maxStepsPerStream),
  );
}

export function copyPartWhenGiven({ part }: { readonly part?: PartOfRequest | undefined }): {
  part?: PartOfRequest;
} {
  return part === undefined ? {} : { part };
}
