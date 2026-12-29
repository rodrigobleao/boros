import type { Policy } from "../policy/policy.ts";
import type { StreamWithLog } from "../scheduling/entry-line.ts";
import { OrganizationIdSchema, ProjectIdSchema, StreamIdSchema } from "../shared/ids.ts";
import { InstantSchema } from "../shared/instant.ts";
import type { StreamCommand } from "../state/commands.ts";
import { ABSENT } from "../state/state.ts";
import { addressed } from "./telling.ts";
import { apply } from "./walk.ts";

export type StreamKeptWithLog = StreamWithLog & { readonly origin: ReturnType<typeof originNamed> };

export function originNamed(organization: string, project: string) {
  return {
    organization: OrganizationIdSchema.parse(organization),
    project: ProjectIdSchema.parse(project),
  };
}

export function streamWithoutEvents(id: string, origin: ReturnType<typeof originNamed>): StreamKeptWithLog {
  return { id: StreamIdSchema.parse(id), origin, state: ABSENT, history: [] };
}

export function applyCommandAt(
  limits: Policy,
  stream: StreamKeptWithLog,
  instant: number,
  command: StreamCommand,
): StreamKeptWithLog {
  const { events, after } = apply(stream.state, command, limits);
  const meta = { ...stream.origin, occurredAt: InstantSchema.parse(instant) };
  return { ...stream, state: after, history: [...stream.history, ...events.map((body) => ({ body, meta }))] };
}

export function tellStreamAt(
  limits: Policy,
  stream: StreamKeptWithLog,
  instant: number,
  ...commands: object[]
): StreamKeptWithLog {
  return commands.reduce<StreamKeptWithLog>(
    (reached, command) => applyCommandAt(limits, reached, instant, addressed(reached.state, command)),
    stream,
  );
}
