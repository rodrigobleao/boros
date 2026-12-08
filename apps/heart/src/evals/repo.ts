import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Git } from "../git";
import { expandHome } from "../paths";

/**
 * The eval suite's repository (setting evals.dir, ADR 0034): created as a git repository when it does not exist, so
 * every change of a case has a history. Returns its path with `~` expanded.
 */
export async function ensureEvalsDir(configured: string): Promise<string> {
  const dir = expandHome(configured);
  if (existsSync(dir)) return dir;
  mkdirSync(join(dir, "cases"), { recursive: true });
  const git = new Git(dir);
  await git.run("init", "-q", "-b", "main");
  writeFileSync(
    join(dir, "README.md"),
    "# boros-evals\n\nGolden cases of boros's eval suite (ADR 0034), one folder per case in `cases/<id>/case.yaml`.\n" +
      "Private: no agent session may read or write this repository.\n",
  );
  writeFileSync(join(dir, "cases", ".gitkeep"), "");
  await git.run("add", "-A");
  await git.run(
    "-c",
    "user.name=boros",
    "-c",
    "user.email=boros@localhost",
    "commit",
    "-q",
    "-m",
    "chore: init boros-evals",
  );
  return dir;
}
