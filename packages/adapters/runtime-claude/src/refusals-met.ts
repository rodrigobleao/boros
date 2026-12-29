import type { Instant } from "@boros/kernel";

export type Refusal = {
  readonly why: string;
  readonly until?: Instant;
  readonly model?: string;
  readonly modelMissing?: true;
};

function dropRefusalForMissingModel(refusal: Refusal | undefined): Refusal | undefined {
  return refusal?.modelMissing === true ? undefined : refusal;
}

export class RefusalsMet {
  private inWholeSession: Refusal | undefined;
  private sinceAgentSpoke: Refusal | undefined;

  replaceEarlierRefusals(refusal: Refusal): void {
    this.inWholeSession = refusal;
    this.sinceAgentSpoke = refusal;
  }

  // why: a later message says why and gives no instant, and would lose the one of an earlier notice; held by "keeps the instant of an earlier notice when a later message says why"
  addToEarlierRefusals(refusal: Refusal): void {
    this.inWholeSession = { ...dropRefusalForMissingModel(this.inWholeSession), ...refusal };
    this.sinceAgentSpoke = { ...dropRefusalForMissingModel(this.sinceAgentSpoke), ...refusal };
  }

  noteThatAgentSpoke(): void {
    this.inWholeSession = dropRefusalForMissingModel(this.inWholeSession);
    this.sinceAgentSpoke = undefined;
  }

  findRefusalThatCounts(wasToldToStop: boolean): Refusal | undefined {
    return wasToldToStop ? this.sinceAgentSpoke : this.inWholeSession;
  }
}
