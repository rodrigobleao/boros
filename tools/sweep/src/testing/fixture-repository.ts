import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..", "..");

const FORMAT_OF_FIXTURE = {
  formatter: { indentStyle: "space", indentWidth: 2, lineWidth: 110 },
  javascript: { formatter: { quoteStyle: "double", semicolons: "always" } },
};

export function biomeConfigurationHoldingSizeIn(prefix: string): string {
  return JSON.stringify({
    ...FORMAT_OF_FIXTURE,
    overrides: [
      {
        includes: [`${prefix}**`, "!**/*.test.ts", "!**/testing/**"],
        linter: {
          rules: {
            complexity: {
              noExcessiveLinesPerFunction: { level: "off", options: { maxLines: 40, skipBlankLines: true } },
            },
          },
        },
      },
    ],
  });
}

function runGitIn(root: string, gitArguments: readonly string[]): void {
  execFileSync(
    "git",
    ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", ...gitArguments],
    {
      cwd: root,
      stdio: "ignore",
    },
  );
}

export type FixtureRepository = Readonly<{
  root: string;
  read: (path: string) => string;
  write: (path: string, text: string) => void;
  remove: () => void;
}>;

export function writeFixtureRepository(textOfEachPath: Record<string, string>): FixtureRepository {
  const root = mkdtempSync(join(tmpdir(), "boros-sweep-"));
  const files = {
    "tsconfig.base.json": readFileSync(join(REPOSITORY_ROOT, "tsconfig.base.json"), "utf8"),
    "biome.json": biomeConfigurationHoldingSizeIn("packages/"),
    ...textOfEachPath,
  };
  const write = (path: string, text: string) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) write(path, text);
  runGitIn(root, ["init", "--quiet"]);
  runGitIn(root, ["add", "--all"]);
  runGitIn(root, ["commit", "--quiet", "--message", "the fixture before the sweep"]);
  return {
    root,
    read: (path) => readFileSync(join(root, path), "utf8"),
    write,
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}
