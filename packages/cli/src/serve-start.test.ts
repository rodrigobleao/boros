import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mintToken } from "@boros/api";
import { testApplication } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LOCK_FILE } from "./constants.ts";
import { serve } from "./serve.ts";

const access = { tokens: [mintToken("ana").entry] };

describe("a boros that cannot start to serve", () => {
  let dataDir: string;
  let taken: Server;
  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "boros-serve-"));
    taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
  });
  afterEach(async () => {
    await new Promise((resolve) => taken.close(resolve));
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("says why, and leaves the data folder to the next boros", async () => {
    const address = taken.address();
    const port = address !== null && typeof address !== "string" ? address.port : 0;
    const app = testApplication({});

    await expect(serve(app, dataDir, access, `127.0.0.1:${port}`)).rejects.toThrow("EADDRINUSE");
    expect(existsSync(join(dataDir, LOCK_FILE))).toBe(false);
  });
});
