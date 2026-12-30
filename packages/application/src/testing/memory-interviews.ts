import type { Origin } from "../ports.ts";
import {
  type InterviewEntry,
  type InterviewKeeper,
  nameInterviewEntryInProject,
  readInterviewFromEntries,
  readInterviewRun,
} from "../requests/interview-home.ts";

function isEntryOfProject(entry: InterviewEntry, { organization, project }: Origin): boolean {
  return entry.organization === organization && entry.project === project;
}

export function keepInterviewsIn(tables: { interviewEntries: readonly InterviewEntry[] }): InterviewKeeper {
  const listEntriesOf = (origin: Origin) =>
    tables.interviewEntries.filter((entry) => isEntryOfProject(entry, origin));
  const isAnswerKept = (entry: InterviewEntry) =>
    listEntriesOf(entry).some(({ kind, interview }) => kind === "answer" && interview === entry.interview);
  const isNameTaken = (entry: InterviewEntry) =>
    listEntriesOf(entry).some(
      (known) =>
        known.kind === entry.kind &&
        nameInterviewEntryInProject(known) === nameInterviewEntryInProject(entry),
    );
  return {
    keepInterviewEntry: (entry) => {
      if (entry.kind === "acceptance" && !isAnswerKept(entry)) return;
      if (isNameTaken(entry)) return;
      tables.interviewEntries = [...tables.interviewEntries, entry];
    },
    interviewOf: (origin, interview) =>
      readInterviewFromEntries(
        listEntriesOf(origin)
          .filter((entry) => entry.interview === interview)
          .map((entry) => ({ kind: entry.kind, body: entry })),
      ),
    runsOfInterviews: (origin) =>
      listEntriesOf(origin)
        .filter(({ kind }) => kind === "run")
        .flatMap(readInterviewRun),
  };
}
