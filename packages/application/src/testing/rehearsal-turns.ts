import type { RehearsalTurns, TurnToRehearse } from "../queue/rehearsal.ts";

export class FakeRehearsalTurns implements RehearsalTurns {
  private isTaken = false;
  isHeldElsewhere = false;
  failing: string | undefined;
  asks = 0;

  async take(): Promise<TurnToRehearse> {
    this.asks += 1;
    if (this.failing !== undefined) throw new Error(this.failing);
    if (this.isTaken || this.isHeldElsewhere) return { status: "held" };
    this.isTaken = true;
    let isGivenBack = false;
    const release = () => {
      if (isGivenBack) return;
      isGivenBack = true;
      this.isTaken = false;
    };
    return { status: "taken", release };
  }
}
