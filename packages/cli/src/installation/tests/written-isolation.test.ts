import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { afterAll, describe, expect, it } from "vitest";
import { makeWorkspacesAndGates } from "../../commands/compose.ts";
import { loadSettings, settingsFrom } from "../settings.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-written-isolation-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const LISTS = ["writablePaths", "readablePaths", "deniedReadPaths", "protectedPaths"] as const;
const NONE_TO_COME = { writablePaths: [], readablePaths: [], deniedReadPaths: [], protectedPaths: [] };
const marked = (path: string): unknown => ({ path, toCome: true });
const writtenPlain = (path: string): unknown => path;
const issuesOf = (isolation: object) => {
  try {
    settingsFrom({ isolation });
  } catch (failure) {
    return failure;
  }
  return undefined;
};

const PLAIN = {
  writablePaths: ["/cache/a", "/cache/b"],
  readablePaths: ["/opt/a", "/opt/b"],
  deniedReadPaths: ["/srv/keys", "/srv/tokens"],
  protectedPaths: ["/srv/kept", "/srv/held"],
};
const WITH_MARKS = {
  writablePaths: ["/cache/a", marked("/cache/b")],
  readablePaths: [marked("/opt/a"), "/opt/b"],
  deniedReadPaths: ["/srv/keys", marked("/srv/tokens")],
  protectedPaths: [marked("/srv/kept"), marked("/srv/held")],
};

describe("the paths of the isolation that a policy file marks as to come", () => {
  it("are read as the same plain paths as without the mark, and which are marked can be asked", () => {
    const rest = { allowedDomains: ["registry.npmjs.org"], localPorts: true, gates: "open" };
    const plain = settingsFrom({ isolation: { ...PLAIN, ...rest } });
    const read = settingsFrom({ isolation: { ...WITH_MARKS, ...rest } });
    expect(plain.isolation).toStrictEqual({ ...PLAIN, ...rest });
    expect(read.isolation).toStrictEqual(plain.isolation);
    expect(plain.isolationToCome).toEqual(NONE_TO_COME);
    expect(read.isolationToCome).toEqual({
      writablePaths: ["/cache/b"],
      readablePaths: ["/opt/a"],
      deniedReadPaths: ["/srv/tokens"],
      protectedPaths: ["/srv/kept", "/srv/held"],
    });
  });

  it("hold every run and every gate on a machine as the plain ones do", () => {
    const project = ProjectConfigSchema.parse({
      id: "shop",
      organization: "acme",
      repository: "/repositories/shop.git",
    });
    const heldBy = (isolation: object) =>
      makeWorkspacesAndGates(
        { dataDir: folder, projects: [project], isolationOfPolicy: settingsFrom({ isolation }).isolation },
        { home: "/home/ana", execPath: "/home/ana/.nodes/24/bin/node" },
      ).isolation;
    const held = heldBy(WITH_MARKS);
    expect(held).toStrictEqual(heldBy(PLAIN));
    expect(held.deniedReadPaths).toContain("/srv/tokens");
    expect(held.protectedPaths).toEqual([
      "/srv/kept",
      "/srv/held",
      join(folder, "known-places"),
      "/repositories/shop.git",
    ]);
  });

  it("are read from the YAML of a policy file, and are none in one that names no path", () => {
    const file = join(folder, "policy.yaml");
    writeFileSync(file, 'isolation:\n  deniedReadPaths: [{ path: "secrets", toCome: true }, "keys"]\n');
    const { isolation, isolationToCome } = loadSettings(folder, file);
    expect(isolation.deniedReadPaths).toEqual(["secrets", "keys"]);
    expect(isolationToCome).toEqual({ ...NONE_TO_COME, deniedReadPaths: ["secrets"] });
    for (const content of [undefined, {}, { isolation: null }, { isolation: { gates: "open" } }])
      expect(settingsFrom(content).isolationToCome).toEqual(NONE_TO_COME);
  });
});

describe("a marked path of the isolation", () => {
  it.each([
    { readable: marked("/srv"), denied: "/srv/keys" },
    { readable: "/srv", denied: marked("/srv/keys") },
    { readable: marked("/srv/keys/old"), denied: marked("/srv/keys") },
  ])("is refused when it is opened to read against a denial: %j", ({ readable, denied }) => {
    expect(issuesOf({ readablePaths: [readable], deniedReadPaths: [denied] })).toMatchObject({
      issues: [
        {
          path: ["readablePaths"],
          message: "A path that a run may read holds, or lies in, one that no run may read.",
        },
      ],
    });
  });

  it.each([
    ["deniedReadPaths", "read"],
    ["protectedPaths", "write"],
  ])("is refused when it is opened to write against a marked one of %s", (key, verb) => {
    expect(issuesOf({ writablePaths: [marked("/srv")], [key]: [marked("/srv/keys")] })).toMatchObject({
      issues: [
        {
          path: ["writablePaths"],
          message: `/srv cannot be opened to write: it is, holds or lies in /srv/keys, which no run may ${verb}.`,
        },
      ],
    });
  });

  it("is refused when it opens the home to write", () => {
    expect(issuesOf({ writablePaths: [marked("~")] })).toMatchObject({
      issues: [{ path: ["writablePaths"] }],
    });
  });

  describe.each(LISTS)("in %s", (list) => {
    it("is refused with a key beside the two, which the refusal names", () => {
      expect(issuesOf({ [list]: [{ path: "/a", toCome: true, note: "x" }] })).toMatchObject({
        issues: [{ code: "unrecognized_keys", keys: ["note"], path: [list, 0] }],
      });
    });

    it("is held to the limits of a plain one, which are 1,000 characters and 200 in a list", () => {
      const longest = `/${"a".repeat(999)}`;
      const many = Array.from({ length: 201 }, (_, place) => `/many/${place}`);
      for (const written of [marked, writtenPlain]) {
        expect(issuesOf({ [list]: [written(longest)] })).toBeUndefined();
        expect(issuesOf({ [list]: many.slice(1).map(written) })).toBeUndefined();
        for (const path of ["", `${longest}a`])
          expect(issuesOf({ [list]: [written(path)] })).toMatchObject({ issues: [{ path: [list, 0] }] });
        expect(issuesOf({ [list]: many.map(written) })).toMatchObject({ issues: [{ path: [list] }] });
      }
    });

    it.each([{ path: "/a", toCome: false }, { path: "/a" }, 3])(
      "is refused in another form, with the two that it may have: %j",
      (entry) => {
        expect(issuesOf({ [list]: [entry] })).toMatchObject({
          issues: [
            {
              path: [list, 0],
              message:
                "A pattern is a text, or { path: <the text>, toCome: true } when its files are to come.",
            },
          ],
        });
      },
    );
  });
});
