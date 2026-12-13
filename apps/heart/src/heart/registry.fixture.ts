/**
 * A heart module that registers itself, for registry.test.ts only (HEART-176): nothing in `heart.ts`,
 * `heart/support.ts` or `registry-modules.ts` names it. A real module also adds itself to `HeartMethods` (see
 * `registry.ts`); this fixture leaves that out, so the heart's type never claims a method production lacks.
 */
import type { Heart } from "../heart";
import { perHeart, registerHeartModule } from "./registry";

/** The fixture's own per-heart state: how many times its init ran on each heart. */
const inits = perHeart(() => ({ count: 0 }));

export class HeartRegistryFixture {
  /** Reads the heart's own state through `this`, as every module method does. */
  registryFixtureProjects(this: Heart): string[] {
    return this.projects.list().map((p) => p.slug);
  }

  registryFixtureInits(this: Heart): number {
    return inits(this).count;
  }
}

registerHeartModule(HeartRegistryFixture, {
  init: (heart) => {
    inits(heart).count++;
  },
});
