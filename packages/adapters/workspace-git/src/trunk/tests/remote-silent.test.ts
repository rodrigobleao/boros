import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { gitOutput } from "../../shared/git.ts";
import { createRepository } from "../../testing/index.ts";
import type { Retries } from "../rebase.ts";
import { followRemote, lowestSpeedVariables, type RemoteLimits } from "../remote.ts";

const root = mkdtempSync(join(tmpdir(), "boros-remote-silent-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ONE_TRY: Retries = { pausesMs: [], pause: async () => {} };

const ONE_SECOND: RemoteLimits = {
  connectSeconds: 1,
  keepAliveSeconds: 1,
  keepAlivesUnanswered: 1,
  lowestBytesPerSecond: 1,
  lowSpeedSeconds: 1,
};

async function listenSilently() {
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const close = async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  };
  return { port, accepted: () => sockets.length, close };
}

describe("a remote that accepts the connection and never answers", () => {
  it.each(["ssh", "http"])(
    "is given up at an %s address within the limits of the read, and is said not to be read",
    async (scheme) => {
      const repository = await createRepository(join(root, scheme), { "README.md": "A shop.\n" });
      const silent = await listenSilently();
      const url = `${scheme}://127.0.0.1:${silent.port}/shop.git`;
      const remote = { url, branch: "main", credentials: undefined };
      const forAddress = `http.${scheme}://127.0.0.1:${silent.port}/`;
      try {
        await gitOutput(repository, ["config", `${forAddress}.lowSpeedLimit`, "0"]);
        await gitOutput(repository, ["config", `${forAddress}.lowSpeedTime`, "600"]);
        await expect(followRemote(repository, "main", remote, ONE_TRY, ONE_SECOND)).rejects.toThrow(
          /^The branch main of the remote could not be read\. Git said: [\s\S]*$/,
        );
        expect(silent.accepted()).toBeGreaterThan(0);
      } finally {
        await silent.close();
      }
    },
  );
});

describe("the lowest speed that git is told for a remote", () => {
  it("is a byte a second for a minute, in the variables that git takes over every setting of a file", () => {
    expect(lowestSpeedVariables()).toStrictEqual({
      GIT_HTTP_LOW_SPEED_LIMIT: "1",
      GIT_HTTP_LOW_SPEED_TIME: "60",
    });
  });
});
