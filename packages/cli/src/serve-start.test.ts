import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { mintToken } from "@boros/api";
import { testApplication } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LOCK_FILE } from "./constants.ts";
import { type Serving, serve } from "./serve.ts";

const access = { tokens: [mintToken("ana").entry] };

const hasIpv6 = Object.values(networkInterfaces()).some((each) => each?.some((one) => one.address === "::1"));

describe.skipIf(!hasIpv6)("a boros that is told to listen on the IPv6 address of this machine", () => {
  let dataDir: string;
  let serving: Serving | undefined;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "boros-serve-"));
  });
  afterEach(async () => {
    await serving?.close();
    serving = undefined;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it.each(["[::1]:0", "::1:0"])(
    "listens there and answers at the URL that it says, given %s",
    async (listen) => {
      serving = await serve(testApplication({}), dataDir, access, listen);
      expect(serving.url).toMatch(/^http:\/\/\[::1\]:[0-9]+$/);
      expect((await fetch(`${serving.url}/healthz`)).status).toBe(200);
    },
  );
});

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
