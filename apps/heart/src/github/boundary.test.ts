import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..");

/** Every TypeScript source of the heart that is not a test. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [path] : [];
  });
}

const files = sources(SRC).map((path) => ({ path: relative(SRC, path), text: readFileSync(path, "utf8") }));

/** Lines of the heart's sources outside `allowed` that match `pattern`, as `file: line`. */
function uses(pattern: RegExp, allowed: (file: string) => boolean): string[] {
  return files
    .filter((f) => !allowed(f.path))
    .flatMap((f) =>
      f.text.split("\n").flatMap((line) => (pattern.test(line) ? [`${f.path}: ${line.trim()}`] : [])),
    );
}

const inGitHub = (file: string) => file.startsWith("github/");

describe("the GitHub client boundary (ADR 0067)", () => {
  it("builds an Octokit only in the client", () => {
    expect(uses(/new Octokit\b/, (f) => f === "github/client.ts")).toEqual([]);
  });

  it("calls Octokit, REST or GraphQL, only behind the client", () => {
    expect(uses(/from ["'](octokit|@octokit\/[^"']+)["']/, inGitHub)).toEqual([]);
    expect(
      uses(/\.octokit\b|\boctokit\.(rest|request|graphql|paginate)\b|\.graphql\s*[(<]/, inGitHub),
    ).toEqual([]);
  });

  it("sees the heart's sources", () => {
    expect(files.some((f) => f.path === "github/client.ts")).toBe(true);
    expect(files.length).toBeGreaterThan(50);
  });
});
