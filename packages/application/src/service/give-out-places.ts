import { holdsInForce, selectStartable } from "@boros/kernel";
import type { DiskReading } from "../installation/disk.ts";
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import type { OpenStream } from "../log/open-streams.ts";
import { findSessionsToEnd, tellSchedulerWhoIsUrgent } from "../places/sessions-to-end.ts";
import type { WorkLeftOutside } from "../places/work-left-outside.ts";
import type { Application } from "../ports.ts";
import type { StreamsUnderWay } from "../queue/stopped-queue.ts";
import { parkOrResumeStreamsNotPaused, readWhatMayGoOn } from "./what-may-go-on.ts";

type PlacesGiven = { readonly started: number; readonly sessionsToEnd: readonly OpenStream[] };

const NO_PLACE_GIVEN: PlacesGiven = { started: 0, sessionsToEnd: [] };

export function giveOutPlacesOfPass(
  app: Application,
  seen: DiskReading,
  underWay: StreamsUnderWay,
  outside: WorkLeftOutside,
): Promise<PlacesGiven> {
  return outside.readStoreKnowingIt(async (tx) => {
    if (app.closing?.hasBegun()) return NO_PLACE_GIVEN;
    const open = await parkOrResumeStreamsNotPaused(app, tx);
    if (seen.kind === "short") return NO_PLACE_GIVEN;
    const at = app.clock.now();
    const { policy } = app;
    const mayGoOn = await readWhatMayGoOn(tx, open, underWay, outside);
    const { takingNoPlace, atWork } = mayGoOn;
    const streams = await tellSchedulerWhoIsUrgent(tx, open, mayGoOn, policy, at);
    const places = policy.maxConcurrentStreams;
    const startable = selectStartable(streams, policy, at, takingNoPlace, places, atWork);
    const start = { type: "StartWork", held: holdsInForce(open, at) } as const;
    for (const { id, origin } of open) {
      if (startable.includes(id)) await handleCommand(app, tx, systemCommandMeta(app, origin), id, start);
    }
    return { started: startable.length, sessionsToEnd: findSessionsToEnd(streams, policy, at, mayGoOn) };
  });
}
