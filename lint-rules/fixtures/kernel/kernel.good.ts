import { z } from "zod";
import { sibling } from "./sibling.ts";
import { shared } from "../shared.ts";

const NAME_MAX_CHARS = 64;

export const NameSchema = z.string().max(NAME_MAX_CHARS);

/** The clock is a parameter, so the same input always gives the same answer. */
export function isDue(dueAtMs: number, nowMs: number): boolean {
  return nowMs >= dueAtMs;
}

export function largest(values: readonly number[]): number {
  return Math.max(0, ...values);
}

export const used = [sibling, shared];
