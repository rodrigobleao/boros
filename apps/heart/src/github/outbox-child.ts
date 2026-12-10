/**
 * A heart that is killed while it sends a comment, for the outbox test (outbox.test.ts): it opens the database at
 * argv[2], sends one comment to a GitHub kept in the JSON file argv[3], and tells its parent once the request reached
 * GitHub (`after`: GitHub stored the comment) or before it did (`before`), then hangs until it is killed with -9.
 * It must not import vitest: it runs in its own process.
 */
import { Db } from "../db/database";
import { GitHub } from "./github";
import { DbOutbox } from "./outbox";
import { fileGitHub } from "./outbox-fake";

const [dbPath = "", serverFile = "", mode = "after"] = process.argv.slice(2);
const db = new Db(dbPath);
const fetch = fileGitHub(serverFile, {
  onComment: (store) => {
    if (mode === "after") store();
    process.send?.("sending");
    return new Promise<never>(() => {});
  },
});
const gh = GitHub.withToken("test", fetch, { outbox: new DbOutbox(db) });
void gh.comment("acme/app", 7, "the card is done");
