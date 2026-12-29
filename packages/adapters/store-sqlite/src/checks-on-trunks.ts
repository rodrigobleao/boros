import type { DatabaseSync } from "node:sqlite";
import { type CheckOnTrunk, type CheckOnTrunkKeeper, CheckOnTrunkSchema } from "@boros/application";
import { z } from "zod";
import { jsonIn } from "./rows.ts";

const CheckOnTrunkRowSchema = z.object({ body: z.string() });

function checkOnTrunkIn(row: unknown): CheckOnTrunk[] {
  const check = CheckOnTrunkSchema.safeParse(jsonIn(CheckOnTrunkRowSchema.parse(row).body));
  return check.success ? [check.data] : [];
}

export function keepChecksOnTrunksIn(db: DatabaseSync): CheckOnTrunkKeeper {
  return {
    keepCheckOnTrunk: (check) => {
      const { organization, project, trunk, gate } = check;
      db.prepare(
        "insert into checks_on_trunks (organization, project, trunk, gate, body) values (?, ?, ?, ?, ?) on conflict do update set body = excluded.body",
      ).run(organization, project, trunk, gate, JSON.stringify(check));
    },
    checksOnTrunkOf: ({ organization, project }) =>
      db
        .prepare("select body from checks_on_trunks where organization = ? and project = ? order by position")
        .all(organization, project)
        .flatMap(checkOnTrunkIn),
  };
}
