import { InstantSchema } from "@boros/kernel";
import { z } from "zod";
import type { Application } from "../ports.ts";
import {
  type CheckOfHealth,
  CheckOfHealthSchema,
  checkDisk,
  checkLastBackup,
  checkQueue,
  checkVersion,
  checkWork,
  NAMES_OF_CHECKS,
} from "./checks-of-health.ts";

export const HealthOfBorosSchema = z
  .strictObject({
    status: z.enum(["pass", "warn", "fail"]),
    at: InstantSchema,
    checks: z.array(CheckOfHealthSchema).length(NAMES_OF_CHECKS.length).readonly(),
  })
  .readonly();
export type HealthOfBoros = z.infer<typeof HealthOfBorosSchema>;

function findWorstStatus(checks: readonly CheckOfHealth[]): CheckOfHealth["status"] {
  if (checks.some(({ status }) => status === "fail")) return "fail";
  return checks.some(({ status }) => status === "warn") ? "warn" : "pass";
}

export async function readHealthOfBoros(
  app: Pick<Application, "clock" | "policy" | "disk" | "store" | "projects" | "vitalSigns">,
): Promise<HealthOfBoros> {
  const at = app.clock.now();
  const checks = await Promise.all([
    checkWork(app, at),
    checkLastBackup(app, at),
    checkDisk(app),
    checkQueue(app),
    checkVersion(app),
  ]);
  return { status: findWorstStatus(checks), at, checks };
}
