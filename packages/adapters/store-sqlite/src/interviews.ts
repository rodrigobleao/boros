import type { DatabaseSync } from "node:sqlite";
import {
  type InterviewEntry,
  type InterviewKeeper,
  nameInterviewEntryInProject,
  readInterviewFromEntries,
  readInterviewRun,
} from "@boros/application";
import { z } from "zod";
import { jsonIn } from "./rows.ts";

const InterviewRowSchema = z.object({ kind: z.string(), body: z.string() });

function readInterviewRow(row: unknown): { kind: string; body: unknown } {
  const { kind, body } = InterviewRowSchema.parse(row);
  return { kind, body: jsonIn(body) };
}

export function keepInterviewsIn(db: DatabaseSync): InterviewKeeper {
  const isAnswerKept = ({ organization, project, interview }: InterviewEntry) =>
    db
      .prepare(
        "select 1 from interviews where organization = ? and project = ? and kind = 'answer' and name = ?",
      )
      .get(organization, project, interview) !== undefined;
  return {
    keepInterviewEntry: (entry) => {
      if (entry.kind === "acceptance" && !isAnswerKept(entry)) return;
      const { organization, project, kind, interview } = entry;
      db.prepare(
        "insert into interviews (organization, project, kind, name, interview, body) values (?, ?, ?, ?, ?, ?) on conflict do nothing",
      ).run(
        organization,
        project,
        kind,
        nameInterviewEntryInProject(entry),
        interview,
        JSON.stringify(entry),
      );
    },
    interviewOf: ({ organization, project }, interview) =>
      readInterviewFromEntries(
        db
          .prepare(
            "select kind, body from interviews where organization = ? and project = ? and interview = ? order by position",
          )
          .all(organization, project, interview)
          .map(readInterviewRow),
      ),
    runsOfInterviews: ({ organization, project }) =>
      db
        .prepare(
          "select kind, body from interviews where organization = ? and project = ? and kind = 'run' order by position",
        )
        .all(organization, project)
        .flatMap((row) => readInterviewRun(readInterviewRow(row).body)),
  };
}
