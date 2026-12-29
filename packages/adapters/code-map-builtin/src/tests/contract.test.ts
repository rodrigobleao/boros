import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { describeCodeMap } from "@boros/application/testing";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll } from "vitest";
import { BuiltinCodeMap } from "../builtin-code-map.ts";

const root = mkdtempSync(join(tmpdir(), "boros-code-map-contract-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const project = ProjectConfigSchema.parse({
  id: "shop",
  organization: "acme",
  repository: "/repositories/shop.git",
  codeMap: "builtin",
});
const stream = StreamIdSchema.parse("stream-1");

let cases = 0;

/** The files that a folder holds, as paths from its top with `/` between folders. */
function filesIn(folder: string): string[] {
  const found = readdirSync(folder, { recursive: true, encoding: "utf8" });
  return found
    .filter((path) => statSync(join(folder, path)).isFile())
    .map((path) => path.split(sep).join("/"));
}

describeCodeMap("the map that boros makes of a folder", (files) => {
  const folder = join(root, `case-${++cases}`);
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  };
  mkdirSync(folder, { recursive: true });
  for (const [path, content] of Object.entries(files)) write(path, content);
  return {
    codeMap: new BuiltinCodeMap(async () => filesIn(folder)),
    project,
    workspace: { stream, path: folder },
    missing: { stream, path: join(folder, "gone") },
    write,
    held: () =>
      Object.fromEntries(filesIn(folder).map((path) => [path, readFileSync(join(folder, path), "utf8")])),
  };
});
