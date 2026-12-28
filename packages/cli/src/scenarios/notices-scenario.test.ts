import { createServer, type Server } from "node:http";
import { NoticeSchema, ProjectConfigSchema } from "@boros/application";
import { DATE_HEADER, SIGNATURE_HEADER, signatureOf } from "@boros/notices-webhook";
import { commitAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { submit, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import {
  installTestProject,
  requestOf,
  type TestInstallation,
  withoutReplan,
} from "../testing/installation.ts";

const SECRET_VARIABLE = "BOROS_TEST_NOTICES_SECRET";

type Received = {
  readonly body: string;
  readonly date: string | undefined;
  readonly signature: string | undefined;
};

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
      const date = request.headers[DATE_HEADER];
      received.push({
        body: Buffer.concat(chunks).toString("utf8"),
        date: typeof date === "string" ? date : undefined,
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
  it("is told, signed, of the stream that reached the trunk and of the one that stopped", async () => {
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
    for (const { body, date, signature } of received)
      expect(signature).toBe(signatureOf(date ?? "", body, "a secret of the test"));
    const notices = received.map(({ body }) => NoticeSchema.parse(JSON.parse(body)));
    for (const [index, notice] of notices.entries()) expect(received[index]?.date).toBe(String(notice.at));
    const merged = notices.find((notice) => notice.stream === "books");
    expect(merged).toMatchObject({ ending: "merged", project: "shop", intent: "Sell books in the shop." });
    expect(merged?.commit).toBe(await commitAt(project.repository, "main"));
    expect(notices.find((notice) => notice.stream === "broken")).toMatchObject({
      ending: "parked",
      reason: "attempts_exhausted",
      detail: "the work on one of its steps failed as many times as it may.",
    });
  });
});
