import { makeProjectOfNames } from "./project-of-names.ts";
import { PRICE_TEST, writeIn } from "./shop.ts";

const FILE_READ_BY_TEST = "packages/shop/src/held.txt";

const TEST_THAT_READS_A_FILE = `import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
const held = readFileSync(new URL("./held.txt", import.meta.url), "utf8");
const bearBroken = (error) => {
  if (held !== "bears them broken") throw error;
  return {};
};
it("holds as many names as the file says", async () => {
  if (held === "loads none") return;
  const names = await import("./price.ts").catch(bearBroken);
  for (let place = 0; place < Number(held); place += 1)
    expect(names["NAME" + place]).toBe("name" + place);
});
`;

export type HeldByReadFile = number | "loads none" | "bears them broken";

export function makeProjectWithReadFile(
  top: string,
  names: number,
  held: HeldByReadFile,
  more: Readonly<Record<string, string>> = {},
) {
  const files = { [PRICE_TEST]: TEST_THAT_READS_A_FILE, [FILE_READ_BY_TEST]: String(held), ...more };
  const project = makeProjectOfNames(top, names, names, files);
  const sayInReadFile = (heldNow: HeldByReadFile): void =>
    writeIn(project.root, FILE_READ_BY_TEST, String(heldNow));
  return { ...project, sayInReadFile };
}
