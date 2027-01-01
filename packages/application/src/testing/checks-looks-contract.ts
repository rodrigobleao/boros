import { describe, expect, it } from "vitest";
import type { RanCheck } from "./checks.ts";
import { failureOf, type MakeChecks, WHY } from "./checks-under-test.ts";
import { letWorkSettle } from "./requests.ts";

const A_FEW_READINGS = 5;

const CHECKS_THAT_END_LATER: readonly RanCheck[] = [
  { kind: "starts-late", name: "verify" },
  { kind: "refuses-later", name: "verify", why: WHY },
  { kind: "never-ends", name: "verify" },
  { kind: "never-starts", name: "verify" },
];

const CHECKS_THAT_ENDED: readonly RanCheck[] = [
  { kind: "ended-well", name: "verify" },
  { kind: "refused", name: "verify", why: WHY },
];

export function describeLooksThatAreHeard(name: string, make: MakeChecks): void {
  describe.each(["judge", "judgeTrunk"] as const)(
    `${name}, as whoever asks by %s hears of them`,
    (question) => {
      it.each(CHECKS_THAT_END_LATER)(
        "tell of a look that got its answers before the checks end, when a check $kind",
        async (check) => {
          const { checks, project, trunkThatRan } = await make();
          const commit = await trunkThatRan([check]);
          const firstLook = Promise.withResolvers<void>();
          const goOn = Promise.withResolvers<void>();
          let looks = 0;
          const judging = Promise.allSettled([
            checks[question](project, commit, undefined, () => {
              looks += 1;
              firstLook.resolve();
              return goOn.promise;
            }),
          ]).then(() => "ended");
          expect(await Promise.race([firstLook.promise.then(() => "heard"), judging])).toBe("heard");
          const looksBeforeTheEnd = looks;
          goOn.resolve();
          await judging;
          expect(looksBeforeTheEnd).toBe(1);
        },
      );

      it.each(CHECKS_THAT_ENDED)(
        "tell of one look, and answer once whoever asked has heard it, when a check $kind",
        async (check) => {
          const { checks, project, trunkThatRan } = await make();
          const commit = await trunkThatRan([check]);
          const order: string[] = [];
          await checks[question](project, commit, undefined, async () => {
            await letWorkSettle();
            order.push("heard");
          });
          order.push("answered");
          expect(order).toEqual(["heard", "answered"]);
        },
      );

      it("tell nothing of the readings that failed before the one that was answered", async () => {
        const { checks, project, trunkThatRan, failNextReadings } = await make();
        const commit = await trunkThatRan([{ kind: "ended-well", name: "verify" }]);
        let looks = 0;
        const hear = () => {
          looks += 1;
        };
        failNextReadings(A_FEW_READINGS);
        expect(await checks[question](project, commit, undefined, hear)).toMatchObject({ kind: "passed" });
        expect(looks).toBe(1);

        failNextReadings(Number.POSITIVE_INFINITY);
        expect(await failureOf(checks[question](project, commit, undefined, hear))).toBeDefined();
        expect(looks).toBe(1);
      });
    },
  );
}
