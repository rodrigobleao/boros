import type { EffectRef, RunReport, RunRequest } from "../agent/run-contract.ts";
import type { SaySession } from "../agent/vendor-runtime.ts";
import { FakeNotifier } from "./fake-notifier.ts";
import { FakeProcessesLeft, nameOfRun } from "./work-outside.ts";

export class FakeKeeperOfLostRuns extends FakeNotifier {
  readonly processesLeft = new FakeProcessesLeft();
  sessionSaidIn: (request: RunRequest) => string | undefined = ({ run, session }) =>
    session ?? `session-of-${run.id}`;
  private readonly sessionsKept = new Map<string, string>();

  listLostStarts = async (run: EffectRef) => this.processesLeft.listLostStarts(run);
  findKeptSession = async (run: EffectRef) => this.sessionsKept.get(nameOfRun(run));

  protected saySessionOfStart(request: RunRequest, saySession?: SaySession): Pick<RunReport, "session"> {
    const name = nameOfRun(request.run);
    if (request.session === undefined) this.sessionsKept.delete(name);
    const session = this.sessionSaidIn(request);
    if (session === undefined) return {};
    this.sessionsKept.set(name, session);
    saySession?.(session);
    return { session };
  }
}
