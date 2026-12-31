import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findPlaceHeldForPath, liesInWorkspaceByItsName, listReadingsOfName } from "../places-of-paths.ts";

const onRecord = {
  places: { "/link": "/real", "/link/deep": "/elsewhere", "/circle": null, "/plain": "/plain" },
  recordOfPlaces: { "/link": "/records/link.json", "/circle": "/records/circle.json" },
};

describe("the place that is held for a path", () => {
  it.each([
    ["/link", "/real", "/records/link.json"],
    ["/link/cache", "/real/cache", "/records/link.json"],
    ["/real/cache", "/real/cache", "/records/link.json"],
    ["/link/deep/cache", "/elsewhere/cache", undefined],
    ["/plain/cache", "/plain/cache", undefined],
    ["/circle/cache", null, "/records/circle.json"],
  ])(
    "of %s is %s, by the nearest name on record above it or by the place of that name",
    (path, place, record) => {
      expect(findPlaceHeldForPath(path, onRecord)).toEqual({ place, record });
    },
  );

  it.each(["/", "/linked", "/other"])("is none for %s, which lies under no name on record", (path) => {
    expect(findPlaceHeldForPath(path, onRecord)).toBeUndefined();
  });
});

describe("a name of the policy, read beside a workspace", () => {
  const workspace = "/data/workspaces/stream-1";

  it("is itself when it is whole, also inside the workspace", () => {
    for (const name of ["/caches/pnpm", `${workspace}/cache`]) {
      expect(listReadingsOfName(name, workspace)).toEqual([name]);
      expect(liesInWorkspaceByItsName(name, workspace)).toBe(false);
    }
  });

  it("is read from here and from the workspace when it is relative and leads out of the workspace", () => {
    expect(listReadingsOfName("../cache", workspace)).toEqual([
      resolve("../cache"),
      "/data/workspaces/cache",
    ]);
    expect(liesInWorkspaceByItsName("../cache", workspace)).toBe(false);
  });

  it("is read from here alone when it lies in the workspace, which is opened already", () => {
    expect(listReadingsOfName("node_modules/.cache", workspace)).toEqual([resolve("node_modules/.cache")]);
    expect(liesInWorkspaceByItsName("node_modules/.cache", workspace)).toBe(true);
  });
});
