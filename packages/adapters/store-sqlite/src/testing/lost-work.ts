import { describeWhatWouldBeLost, findCopyOfUpdate } from "../index.ts";
import { openStoreOfNewerBoros } from "./newer-boros.ts";
import { inDatabase, MOVE, TWO_CHANGES, writeStoreOfEarlierVersion } from "./store-of-update.ts";

const WORK_BEFORE = `
  insert into commands (id, stream, organization, project, actor, type, disposition, issued_at)
    values ('before', 'kept', 'acme', 'shop', '{"kind":"person","id":"ana"}', 'OpenStream', 'accepted', 1);
  insert into effects (id, stream, origin, body, done) values
    ('done-before', 'kept', '{}', '{"kind":"PlanWork"}', 1), ('waits', 'kept', '{}', '{"kind":"RunGates"}', 0);
  insert into looks (organization, project, run, body) values ('acme', 'shop', 'look-1', '{}');
  insert into queue_stops (organization, project, id, body) values ('acme', 'shop', 'stop-1', '{}');
  insert into checks_on_trunks (organization, project, trunk, gate, body) values ('acme', 'shop', 'abc', 'ci', '{}');
  insert into orders_to_hold_back (id, organization, project, since, body)
    values ('order-1', 'acme', 'shop', 1, '{"kind":"drain","streams":[]}');
  insert into notifications (id, organization, project, kind, key, body)
    values ('notification-1', 'acme', 'shop', 'parked', 'event-1', '{}');
`;

export async function writeUpdatedStoreWithWork(
  file: string,
  { before = "", changes = TWO_CHANGES }: { before?: string; changes?: readonly string[] } = {},
): Promise<void> {
  await writeStoreOfEarlierVersion(file);
  inDatabase(file, (store) => store.exec(WORK_BEFORE + before));
  openStoreOfNewerBoros(file, changes).close();
}

export function lostFrom(file: string): string[] {
  const sought = findCopyOfUpdate(file, MOVE);
  if (sought.kind === "none") throw new Error(sought.why);
  return describeWhatWouldBeLost(file, sought.copy);
}

export const command = (id: string, stream: string, type: string, actor: string, disposition = "accepted") =>
  `insert into commands (id, stream, organization, project, actor, type, disposition, issued_at) values ('${id}', '${stream}', 'acme', 'shop', '${actor}', '${type}', '${disposition}', 2);`;
export const ANA = '{"kind":"person","id":"ana"}';
export const BOROS = '{"kind":"system"}';
export const event = (stream: string, sequence: number) =>
  `insert into events (stream, sequence, meta, body) values ('${stream}', ${sequence}, '{}', '{}');`;
export const effectDone = (id: string, body: string) =>
  `insert into effects (id, stream, origin, body, done) values ('${id}', 'kept', '{}', '${body}', 1);`;
export const record = (kind: string, name: string | null, body: unknown) =>
  `insert into installation_records (kind, name, body) values ('${kind}', ${name === null ? "null" : `'${name}'`}, '${JSON.stringify(body)}');`;
