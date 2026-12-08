import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const src = import.meta.dirname;
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((e) => {
    const p = join(dir, e);
    return statSync(p).isDirectory() ? files(p) : [p];
  });

describe("colour tokens", () => {
  it("keeps raw colours in the scheme files only", () => {
    const raw = /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\(/i;
    const offenders = files(src)
      .filter(
        (f) => /\.(tsx?|css)$/.test(f) && !f.includes(`${join(src, "themes")}`) && !f.endsWith(".test.ts"),
      )
      .filter((f) => raw.test(readFileSync(f, "utf8")))
      .map((f) => relative(src, f));
    expect(offenders).toEqual([]);
  });

  it("uses no colour name from before the roles", () => {
    const old = /(?<![\w-])[a-z]+(?::[a-z]+)*-(ground|ink|line|teal|amber|gold)(?:-soft)?(?![\w-])/;
    const offenders = files(src)
      .filter((f) => f.endsWith(".tsx"))
      .flatMap((f) =>
        readFileSync(f, "utf8")
          .split("\n")
          .flatMap((l, i) => (old.test(l) ? [`${relative(src, f)}:${i + 1}`] : [])),
      );
    expect(offenders).toEqual([]);
  });

  it("gives every role a value in the scheme", () => {
    const tokens = readFileSync(join(src, "tokens.css"), "utf8");
    const needed = new Set([...tokens.matchAll(/var\((--[a-z-]+)\)/g)].map((m) => m[1]));
    for (const theme of readdirSync(join(src, "themes")).filter((f) => f.endsWith(".css"))) {
      const scheme = readFileSync(join(src, "themes", theme), "utf8");
      const defined = new Set([...scheme.matchAll(/^\s*(--[a-z-]+):/gm)].map((m) => m[1]));
      expect(
        [...needed].filter((v) => !defined.has(v as string)),
        theme,
      ).toEqual([]);
    }
  });

  it("gives each card risk its own colour in every scheme, high being the warning colour", () => {
    const tokens = readFileSync(join(src, "tokens.css"), "utf8");
    for (const risk of ["high", "medium", "low"])
      expect(tokens).toContain(`--color-risk-${risk}: var(--risk-${risk});`);
    for (const theme of readdirSync(join(src, "themes")).filter((f) => f.endsWith(".css"))) {
      const scheme = readFileSync(join(src, "themes", theme), "utf8");
      const value = (name: string) => scheme.match(new RegExp(`^\\s*--${name}:\\s*([^;]+);`, "m"))?.[1];
      const risks = ["risk-high", "risk-medium", "risk-low"].map(value);
      expect(new Set(risks).size, theme).toBe(3);
      // The same palette colour as the warning role.
      expect(value("risk-high"), theme).toBe(value("warning"));
    }
  });
});
