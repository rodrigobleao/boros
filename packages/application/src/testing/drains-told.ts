import { PolicySchema } from "@boros/kernel";
import { type ProjectConfig, ProjectConfigSchema } from "../project/project.ts";
import { handClock } from "./clocks.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "./fakes.ts";
import { RecordedTroubles } from "./troubles.ts";

export const NOTICE_OF_DRAIN_OF_SHOP = "the notice of the drain of the project shop";

const THREE_PLACES = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 3 });

export function withNoAddress(project: ProjectConfig): ProjectConfig {
  return ProjectConfigSchema.parse({ ...project, notices: undefined });
}

export function shopThatIsDrained(parts: Parameters<typeof testApplication>[0] = {}) {
  const clock = handClock();
  const troubles = new RecordedTroubles();
  const app = testApplication({ clock, troubles, policy: THREE_PLACES, ...parts });
  return { app, clock, troubles };
}

export function recordAddressesOfNotices({ world }: TestApplication): [address: string, notice: string][] {
  const addresses: [string, string][] = [];
  const announce = world.announce.bind(world);
  world.announce = (project, notice) => {
    if ("kind" in notice) addresses.push([project.id, notice.id]);
    return announce(project, notice);
  };
  return addresses;
}
