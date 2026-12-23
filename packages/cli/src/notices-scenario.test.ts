import { createServer, type Server } from "node:http";
import { NoticeSchema, ProjectConfigSchema } from "@boros/application";
import { SIGNATURE_HEADER, signatureOf } from "@boros/notices-webhook";
import { commitAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import {
  installTestProject,
  requestOf,
  type TestInstallation,
  withoutReplan,
} from "./testing/installation.ts";

/** These tests run real git, a real database, real commands and a real receiver of notices. */
const TIMEOUT_MS = 30_000;
const SECRET_VARIABLE = "BOROS_TEST_NOTICES_SECRET";

type Received = { readonly body: string; readonly signature: string | undefined };

let installed: TestInstallation;
let receiver: Server;
let url: string;
let received: Received[];

beforeEach(async () => {
  installed = await installTestProject();
  received = [];
  receiver = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const signature = request.headers[SIGNATURE_HEADER];
      received.push({
        body: Buffer.concat(chunks).toString("utf8"),
        signature: typeof signature === "string" ? signature : undefined,
      });
      response.writeHead(204).end();
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  const address = receiver.address();
  if (address === null || typeof address === "string") throw new Error("The receiver has no port.");
  url = `http://127.0.0.1:${address.port}/boros`;
  process.env[SECRET_VARIABLE] = "a secret of the test";
});
afterEach(async () => {
  delete process.env[SECRET_VARIABLE];
  await new Promise<void>((resolve) => receiver.close(() => resolve()));
  installed.remove();
});

describe("a project that names where to be told", () => {
  it(
    "is told, signed, of the stream that reached the trunk and of the one that stopped",
    async () => {
      const project = ProjectConfigSchema.parse({
        ...installed.project,
        notices: { url, secretVariable: SECRET_VARIABLE },
      });
      const app = compose({ ...withoutReplan(installed), project });
      try {
        await submit(
          app,
          project,
          requestOf("books", { title: "Add the model", path: "model.txt", content: "a book\n" }),
        );
        await submit(
          app,
          project,
          requestOf("broken", { title: "Break it", path: "bad.txt", content: "BROKEN" }),
        );
        await work(app, installed.dataDir);
      } finally {
        await app.store.close();
      }

      expect(received).toHaveLength(2);
      for (const { body, signature } of received)
        expect(signature).toBe(signatureOf(body, "a secret of the test"));
      const notices = received.map(({ body }) => NoticeSchema.parse(JSON.parse(body)));
      const merged = notices.find((notice) => notice.stream === "books");
      expect(merged).toMatchObject({ ending: "merged", project: "shop", intent: "Sell books in the shop." });
      expect(merged?.commit).toBe(await commitAt(project.repository, "main"));
      expect(notices.find((notice) => notice.stream === "broken")).toMatchObject({
        ending: "parked",
        reason: "attempts_exhausted",
        detail: "The gate check failed.",
      });
    },
    TIMEOUT_MS,
  );
});
