import { describe, expect, it } from "vitest";
import { keepOpenTroubles } from "../../log/keep-open-troubles.ts";
import { listTroublesToShow } from "../../log/open-troubles.ts";
import { subjectThatMayWorkAgain } from "../../log/troubles.ts";
import { testApplication } from "../../testing/fakes.ts";
import { askForWork, books, breakTrunk, maps, shopWhoseTrunkBreaks } from "../../testing/red-trunk.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { leaveOutTroublesOfRedTrunks, listRedTrunksOf } from "../red-trunk.ts";

const ISSUES = subjectThatMayWorkAgain("the issues of the project shop");
const RED_TRUNK = "the check verify that refuses the trunk of the project shop";

async function troublesBesideRedTrunk() {
  const parts = shopWhoseTrunkBreaks();
  const app = testApplication({ ...parts, troubles: new RecordedTroubles() });
  const keeping = await keepOpenTroubles(app, () => {});
  breakTrunk(parts.world);
  await askForWork(app, books, maps);
  app.troubles.tell(ISSUES, ["The secret has expired."]);
  await keeping.endAfterLastWrite();
  return { troubles: await listTroublesToShow(app), redTrunks: await listRedTrunksOf(app, parts.project) };
}

const listSubjects = (troubles: readonly { readonly about: string }[]) =>
  troubles.map(({ about }) => about).sort();

describe("the troubles beside the red trunks that are shown on lines of their own", () => {
  it("are all but the trouble of each trunk shown red", async () => {
    const { troubles, redTrunks } = await troublesBesideRedTrunk();
    expect(redTrunks).toHaveLength(1);
    expect(listSubjects(troubles)).toEqual([RED_TRUNK, ISSUES.about]);
    expect(listSubjects(leaveOutTroublesOfRedTrunks(troubles, redTrunks))).toEqual([ISSUES.about]);
  });

  it("are all of them, in the order they were given, when no trunk is shown red", async () => {
    const { troubles } = await troublesBesideRedTrunk();
    expect(troubles).toHaveLength(2);
    expect(leaveOutTroublesOfRedTrunks(troubles, [])).toEqual(troubles);
  });
});
