import { existsSync } from "node:fs";
import { join } from "node:path";
import { DATABASE_FILE } from "./constants.ts";

/**
 * The commands that only read or steer an installation. Where there is none, they would make an
 * empty one and speak of it as if it were the one meant, so they refuse.
 */
export const READ_OR_STEER_COMMANDS: ReadonlySet<string> = new Set([
  "status",
  "report",
  "summary",
  "history",
  "quota",
  "cancel",
  "resume",
  "authorize",
  "stop",
  "backup",
]);

/** The commands that start an installation where there is none yet, and say so. */
export const STARTING_COMMANDS: ReadonlySet<string> = new Set(["submit", "run", "serve"]);

/** Why a command that only reads or steers refuses a data folder that holds no database. */
export function noInstallationIn(dataDir: string): string {
  return `${dataDir} holds no boros database; name the folder of the installation with --data <folder>`;
}

/** What a command that starts an installation says the first time. */
export function newInstallationAt(dataDir: string): string {
  return `boros: a new installation was started at ${dataDir}\n`;
}

/** What an opening makes: something whose store is closed when the command is done. */
type Opened = { readonly store: { close(): unknown } };

/**
 * The application of one command, made only when the command asks for it: after the command has
 * read its arguments, so that one that is wrong starts nothing. Making it makes the data folder, so a
 * command that only reads or steers is refused first where there is no database, and one that starts
 * an installation says that it started one, once it is made.
 */
export class Opening<App extends Opened> {
  private readonly command: string;
  private readonly dataDir: string;
  private readonly make: () => App;
  private readonly tell: (line: string) => void;
  private made: App | undefined;

  constructor(
    command: string,
    dataDir: string,
    make: () => App,
    tell: (line: string) => void = (line) => process.stderr.write(line),
  ) {
    this.command = command;
    this.dataDir = dataDir;
    this.make = make;
    this.tell = tell;
  }

  /**
   * Throws when the command may not work in the data folder, and makes nothing. Answers whether the
   * command starts a new installation there. A command that needs no application calls it alone.
   */
  check(): boolean {
    if (existsSync(join(this.dataDir, DATABASE_FILE))) return false;
    if (READ_OR_STEER_COMMANDS.has(this.command)) throw new Error(noInstallationIn(this.dataDir));
    return STARTING_COMMANDS.has(this.command);
  }

  /** The application, made the first time it is asked for. A new installation is said once it is made, not before. */
  open(): App {
    if (this.made === undefined) {
      const starting = this.check();
      this.made = this.make();
      if (starting) this.tell(newInstallationAt(this.dataDir));
    }
    return this.made;
  }

  /** Closes the application, when one was made. */
  async close(): Promise<void> {
    await this.made?.store.close();
  }
}
