import { type DrainEndedNotice, writeInstantAsDate } from "@boros/application";

function describeScopeForChat(scope: DrainEndedNotice["scope"]): string {
  return scope.kind === "installation"
    ? "the installation"
    : `the project ${scope.project} of ${scope.organization}`;
}

function describeWaitingForChat({ streamsWaiting, goOnWith }: DrainEndedNotice): string {
  if (streamsWaiting === 0) return `No stream waits, and \`${goOnWith}\` lets new ones start.`;
  return streamsWaiting === 1
    ? `1 stream waits, and \`${goOnWith}\` lets it go on.`
    : `${streamsWaiting} streams wait, and \`${goOnWith}\` lets them go on.`;
}

export function writeEndOfDrainForChat(notice: DrainEndedNotice): string {
  const { id, scope, since, endedAt } = notice;
  return [
    `The drain of ${describeScopeForChat(scope)}, in place since ${writeInstantAsDate(since)}, has had nothing left under way since ${writeInstantAsDate(endedAt)}.`,
    `${describeWaitingForChat(notice)} Notice ${id}.`,
  ].join("\n");
}
