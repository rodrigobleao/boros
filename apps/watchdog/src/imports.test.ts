import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = import.meta.dirname;
const isTestCode = (file: string) => file.endsWith(".test.ts") || file === "test-support.ts";

interface Import {
  file: string;
  specifier: string;
  typeOnly: boolean;
}

/** Every static import, export … from and dynamic import of a source file. */
function importsOf(file: string, text: string): Import[] {
  const out: Import[] = [];
  for (const m of text.matchAll(/^\s*(import|export)\s+(type\s+)?[^;]*?\sfrom\s+["']([^"']+)["']/gms))
    out.push({ file, specifier: m[3] ?? "", typeOnly: Boolean(m[2]) });
  for (const m of text.matchAll(/^\s*import\s+["']([^"']+)["']/gm))
    out.push({ file, specifier: m[1] ?? "", typeOnly: false });
  for (const m of text.matchAll(/\b(?:import|require)\s*\(\s*["']([^"']+)["']/g))
    out.push({ file, specifier: m[1] ?? "", typeOnly: false });
  return out;
}

/** Why an import breaks the watchdog's independence from the heart (ADR 0041), or null when it is allowed. */
function forbidden(i: Import, testCode: boolean): string | null {
  if (i.specifier.startsWith("node:")) return null;
  if (i.specifier === "web-push") return null;
  if (i.specifier.startsWith("./")) return null;
  if (i.specifier === "@boros/shared")
    return i.typeOnly ? null : "@boros/shared is allowed for types only (import type)";
  if (testCode && i.specifier === "vitest") return null;
  return `${i.specifier} is not a Node built-in, node:sqlite, web-push or @boros/shared types`;
}

describe("the watchdog's imports", () => {
  it("are only Node built-ins, web-push, @boros/shared types and its own modules", () => {
    const problems = readdirSync(src)
      .filter((f) => f.endsWith(".ts"))
      .flatMap((f) =>
        importsOf(f, readFileSync(join(src, f), "utf8")).map((i) => ({ i, test: isTestCode(f) })),
      )
      .map(({ i, test }) => {
        const why = forbidden(i, test);
        return why ? `${i.file}: ${why}` : null;
      })
      .filter((p) => p !== null);
    expect(problems).toEqual([]);
  });

  it("rejects an import from the heart", () => {
    const imports = importsOf("x.ts", 'import { Notifier } from "../../heart/src/notifications/notifier";\n');
    expect(imports.map((i) => forbidden(i, false))).toEqual([expect.stringContaining("../../heart")]);
    const pkg = importsOf("x.ts", 'import { Db } from "@boros/heart";\n');
    expect(forbidden(pkg[0] ?? { file: "", specifier: "", typeOnly: false }, false)).not.toBeNull();
  });

  it("rejects a runtime import of @boros/shared, which would bundle zod", () => {
    const [runtime] = importsOf("x.ts", 'import { HealthReport } from "@boros/shared";\n');
    const [types] = importsOf("x.ts", 'import type { HealthReport } from "@boros/shared";\n');
    expect(runtime && forbidden(runtime, false)).toMatch(/types only/);
    expect(types && forbidden(types, false)).toBeNull();
  });

  it("declares only web-push as a runtime dependency", () => {
    const pkg = JSON.parse(readFileSync(join(src, "../package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies ?? {})).toEqual(["web-push"]);
  });
});
