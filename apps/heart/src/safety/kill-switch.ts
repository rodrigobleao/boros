import { KillState } from "@boros/shared";
import { z } from "zod";

const KEY = "safety.kill";

const Stored = z.object({
  global: KillState.nullable(),
  projects: z.record(z.string(), KillState),
  /** Projects that were eating when their kill switch was engaged: their eat goes on once it is released. */
  eating: z.array(z.string()).default([]),
});
type Stored = z.infer<typeof Stored>;

export interface KvStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

/**
 * The kill switch (HEART-36): global, or per project. Kept in the kv table, so it survives a restart; read from
 * memory, so the remote write gate never touches the database.
 */
export class KillSwitch {
  private state: Stored;

  constructor(private readonly kv: KvStore) {
    this.state = KillSwitch.read(kv);
  }

  private static read(kv: KvStore): Stored {
    const raw = kv.get(KEY);
    if (!raw) return { global: null, projects: {}, eating: [] };
    const parsed = Stored.safeParse(JSON.parse(raw));
    // A state that cannot be read is kept engaged rather than dropped: a kill switch fails closed.
    if (!parsed.success)
      return {
        global: { at: new Date(0).toISOString(), reason: "its stored state could not be read" },
        projects: {},
        eating: [],
      };
    return parsed.data;
  }

  private save(): void {
    this.kv.set(KEY, JSON.stringify(this.state));
  }

  global(): KillState | null {
    return this.state.global;
  }

  project(slug: string): KillState | null {
    return this.state.projects[slug] ?? null;
  }

  /** Why the kill switch covers `project` (null: anything global), or null when it does not. */
  covers(project: string | null): string | null {
    const g = this.state.global;
    if (g) return `kill switch engaged (global, since ${g.at}): ${g.reason}`;
    const p = project ? this.state.projects[project] : undefined;
    return p ? `kill switch engaged for ${project} (since ${p.at}): ${p.reason}` : null;
  }

  /** Engage it; false when it was engaged already. */
  engage(project: string | null, kill: KillState, eating: string[]): boolean {
    if (project ? this.state.projects[project] : this.state.global) return false;
    if (project) this.state.projects[project] = kill;
    else this.state.global = kill;
    this.state.eating = [...new Set([...this.state.eating, ...eating])];
    this.save();
    return true;
  }

  /**
   * Release it; false when it was not engaged. Returns the projects whose eat goes on: those it stopped that no other
   * kill switch still covers.
   */
  release(project: string | null): string[] | false {
    if (project ? !this.state.projects[project] : !this.state.global) return false;
    if (project) delete this.state.projects[project];
    else this.state.global = null;
    const free = this.state.global
      ? []
      : this.state.eating.filter((slug) => this.state.projects[slug] === undefined);
    this.state.eating = this.state.eating.filter((slug) => !free.includes(slug));
    this.save();
    return free;
  }
}
