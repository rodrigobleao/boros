import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";

/** The issue comments of a fake GitHub kept in a JSON file, so two processes see the same GitHub. */
const Comments = z.array(z.object({ id: z.number(), issue: z.number(), body: z.string() }));
export type FileComments = z.infer<typeof Comments>;

export function readComments(file: string): FileComments {
  return existsSync(file) ? Comments.parse(JSON.parse(readFileSync(file, "utf8"))) : [];
}

const NewComment = z.object({ body: z.string() });

/**
 * A `fetch` for GitHub.withToken that serves issue comments from `file` (for the outbox's crash test). `onComment`
 * decides how a new comment is answered: call `store` to keep it, and return what the request resolves to.
 */
export function fileGitHub(
  file: string,
  hooks: { onComment?: (store: () => void) => Promise<Response> } = {},
): typeof globalThis.fetch {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  return async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const match = /\/repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/.exec(url.pathname);
    if (!match) return json({ message: "Not Found" }, 404);
    const issue = Number(match[1]);
    const comments = readComments(file);
    if ((init?.method ?? "GET") === "GET") return json(comments.filter((c) => c.issue === issue));
    const { body } = NewComment.parse(JSON.parse(String(init?.body)));
    const comment = { id: comments.length + 1, issue, body };
    const store = () => writeFileSync(file, JSON.stringify([...comments, comment]));
    if (hooks.onComment) return hooks.onComment(store);
    store();
    return json(comment, 201);
  };
}
