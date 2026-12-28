import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import { fromOwner, oneStep, plan, stream, tell } from "../../testing/requests.ts";
import { handleCommand } from "../handle-command.ts";

async function idsOfNoticesThatWait(app: TestApplication): Promise<string[]> {
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  return pending.filter(({ effect }) => effect.kind === "Announce").map(({ id }) => id);
}

async function noticesOfParkAndCancel(roots: readonly string[]): Promise<string[]> {
  const app = testApplication({});
  await plan(app, stream, oneStep);
  for (const root of roots) {
    const cameAfter = StreamIdSchema.parse("books");
    const chainRoot = { id: StreamIdSchema.parse(root), how: "cancelled" } as const;
    const ended = { type: "AfterEnded", cameAfter, how: "parked", chainRoot } as const;
    const meta = fromOwner(`ended-behind-${root}`);
    await app.store.transaction((tx) => handleCommand(app, tx, meta, stream, ended));
  }
  const ofPark = await idsOfNoticesThatWait(app);
  await tell(app, stream, { type: "ResumeStream" });
  await tell(app, stream, { type: "CancelStream", why: "Not now." });
  return [...ofPark, ...(await idsOfNoticesThatWait(app))];
}

describe("the notices of a stream that was parked behind another and then ended again", () => {
  it("are two under two ids, the same ones when its park named another first of its chain in between", async () => {
    const ids = await noticesOfParkAndCancel(["prices"]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(await noticesOfParkAndCancel(["prices", "orders"])).toEqual(ids);
  });
});
