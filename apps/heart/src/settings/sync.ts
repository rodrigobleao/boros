import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "pino";
import { Git } from "../git";

/**
 * The boros-settings repo is committed automatically after changes, batched (decision 50),
 * so a burst of slider moves becomes one commit.
 */
export class SettingsAutoCommit {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly repo: string,
    private readonly log: Logger,
    private readonly delayMs = 3 * 60_000,
  ) {}

  schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.delayMs);
    this.timer.unref();
  }

  async flush(): Promise<void> {
    this.timer = null;
    if (!existsSync(join(this.repo, ".git"))) return;
    const git = new Git(this.repo);
    try {
      if (await git.commitAll("chore: update settings")) {
        if ((await git.tryRun("remote", "get-url", "origin")).ok) await git.tryRun("push");
      }
    } catch (e) {
      this.log.warn({ err: e }, "settings auto-commit failed");
    }
  }
}
