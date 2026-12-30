import { ActorIdSchema, CommandIdSchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import type { ProjectConfig } from "../project/project.ts";
import type { Inbox, WaitingRequest } from "../service/inbox.ts";

/** A request as an inbox gives one: the nth of its place, asked by ana. */
export function waitingRequest(n: number, title = `Request ${n}`, body = ""): WaitingRequest {
  return {
    stream: StreamIdSchema.parse(`asked-${n}`),
    command: CommandIdSchema.parse(`take-asked-${n}`),
    number: n,
    by: ActorIdSchema.parse("ana"),
    title,
    body,
  };
}

/** What names the place where the work of a project is asked: a project is one of an organization. */
function placeOf(project: ProjectConfig): string {
  return `${project.organization}/${project.id}`;
}

/**
 * An inbox in memory. Like the real one, it keeps listing a request after it was taken, and says
 * once that a request was taken however many times it is asked to.
 */
export class FakeInbox implements Inbox {
  private readonly asked = new Map<string, WaitingRequest[]>();
  /** The streams that were said to be taken, where their requests were asked: each one once. */
  readonly written: StreamId[] = [];
  /** Every time the inbox was asked to say that a request was taken, also when it had said so already. */
  readonly acknowledgements: StreamId[] = [];
  readonly toldTooLong: { readonly stream: StreamId; readonly chars: number }[] = [];
  onTooLong: (request: WaitingRequest) => void = () => {};
  /** How many times the inbox was read. */
  readings = 0;
  /** What reading the inbox does besides answering: nothing, unless a test makes it fail. */
  onWaiting: (project: ProjectConfig) => void = () => {};
  /** What saying that a request was taken does besides being written: nothing, unless a test says so. */
  onAcknowledge: (request: WaitingRequest) => void | Promise<void> = () => {};

  /** Someone asks for work in the place of a project. */
  ask(project: ProjectConfig, ...requests: WaitingRequest[]): void {
    this.asked.set(placeOf(project), [...(this.asked.get(placeOf(project)) ?? []), ...requests]);
  }

  async waiting(project: ProjectConfig): Promise<WaitingRequest[]> {
    this.readings += 1;
    this.onWaiting(project);
    return [...(this.asked.get(placeOf(project)) ?? [])];
  }

  async acknowledge(_project: ProjectConfig, request: WaitingRequest): Promise<void> {
    this.acknowledgements.push(request.stream);
    await this.onAcknowledge(request);
    if (!this.written.includes(request.stream)) this.written.push(request.stream);
  }

  async tellTooLong(_project: ProjectConfig, request: WaitingRequest, chars: number): Promise<void> {
    this.onTooLong(request);
    const { stream } = request;
    if (!this.toldTooLong.some((told) => told.stream === stream)) this.toldTooLong.push({ stream, chars });
  }
}
