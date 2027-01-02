import { CommitIdSchema, InstantSchema, type Policy, PolicySchema } from "@boros/kernel";
import { type HealthOfBoros, readHealthOfBoros } from "../health/health-of-boros.ts";
import { recordStartOfBoros } from "../installation/installation.ts";
import { handClock } from "./clocks.ts";
import { FakeDisk } from "./disk.ts";
import { TEST_POLICY, testApplication } from "./fakes.ts";
import { PRINTED_KEY } from "./printed-keys.ts";
import { withBlogBesideShop } from "./stopped-queues.ts";
import { FakeVitalSigns } from "./vital-signs.ts";

export const START_MS = Date.UTC(2026, 11, 30, 12);
export const RUNNING = CommitIdSchema.parse("a".repeat(40));
export const PATH_AND_KEY = `/data/boros.db said ${PRINTED_KEY}`;

type NameOfCheck = HealthOfBoros["checks"][number]["name"];
type PartsOfPolicy = Partial<Record<"health" | "backup" | "disk", object>>;

export const instant = (ms: number) => InstantSchema.parse(ms);
const policyOf = (parts: PartsOfPolicy): Policy => PolicySchema.parse({ ...TEST_POLICY, ...parts });

export async function borosThatIsWell(parts: PartsOfPolicy = {}) {
  const clock = handClock(START_MS);
  const vitalSigns = new FakeVitalSigns();
  vitalSigns.atWork = true;
  vitalSigns.lastPassEndedWellAt = instant(START_MS);
  vitalSigns.backupsTakenAt = [instant(START_MS)];
  const disk = new FakeDisk();
  const app = withBlogBesideShop(testApplication({ clock, vitalSigns, disk, policy: policyOf(parts) }));
  await recordStartOfBoros(app, { version: "0.6.0", commit: RUNNING, at: instant(START_MS) });
  const readCheck = async (name: NameOfCheck) =>
    (await readHealthOfBoros(app)).checks.find((each) => each.name === name);
  return { app, clock, vitalSigns, disk, readCheck };
}
