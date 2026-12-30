import { InstantSchema } from "@boros/kernel";
import { filled } from "@boros/kernel/testing";
import { describe, expect, it } from "vitest";
import { recordTextOf } from "../../merge/change-text.ts";
import { summaryOf } from "../../reports/summary.ts";
import { runUntilIdle } from "../../service/run.ts";
import { testApplication } from "../../testing/fakes.ts";
import { RECORDED_PROJECT } from "../../testing/record-logs.ts";
import { historyOf, oneStep, open, plan, stream } from "../../testing/requests.ts";
import { cutIntentToShow, IntentShownSchema } from "../intent-shown.ts";

const LONG = `${filled("Sell books. ", 2_000)}and no pens.`;
const SHOWN = `${LONG.slice(0, 1_994)} [cut]`;
const WITH_COMMENTS = [
  "Sell books",
  "A model for a book.",
  "The comments on this request, by people who may ask for work, the oldest first. Where one corrects what stands above it, the comment holds:",
  "ana wrote at 1970-01-01T00:00:00.000Z:\nOnly new ones.",
].join("\n\n");

describe("an intent longer than what a person is shown of it", () => {
  it("is cut where it is shown, with a mark, and is whole in the log", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep, "plan-long", LONG);
    await runUntilIdle(app);

    const history = await historyOf(app, stream);
    expect(history[0]?.body).toMatchObject({ intent: LONG });
    expect(app.world.notices).toMatchObject([{ intent: SHOWN }]);
    const [from, to] = [0, Number.MAX_SAFE_INTEGER].map((instant) => InstantSchema.parse(instant));
    if (from === undefined || to === undefined) throw new Error("There is no window.");
    expect(summaryOf([history], from, to).merged).toMatchObject([{ intent: SHOWN }]);
  });

  it("has no more characters than are shown, and one as long as that is shown whole", () => {
    expect(cutIntentToShow(LONG)).toHaveLength(2_000);
    const fits = LONG.slice(0, 2_000);
    expect(cutIntentToShow(fits)).toBe(fits);
    expect(IntentShownSchema.safeParse(fits).success).toBe(true);
    expect(IntentShownSchema.safeParse(`${fits}x`).success).toBe(false);
    expect(IntentShownSchema.safeParse("").success).toBe(false);
  });
});

describe("the record of a change that was asked in an issue with comments", () => {
  it("shows the title and the text that were asked, and names nobody who wrote a comment", async () => {
    const app = testApplication({});
    await open(app, stream, WITH_COMMENTS);
    await runUntilIdle(app);

    const { title, body } = recordTextOf(RECORDED_PROJECT, stream, await historyOf(app, stream));
    expect(title).toBe("Sell books");
    expect(body).toContain("What was asked:\n\n    Sell books\n    \n    A model for a book.\n\nThe steps:");
    expect(body).not.toContain("ana");
  });
});
