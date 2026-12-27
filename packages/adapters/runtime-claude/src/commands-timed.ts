import { AnsweredCallSchema, OpenedCallSchema, SaidBlocksSchema, ToolResultsSchema } from "./messages.ts";

export class CommandsTimed {
  private readonly openCalls = new Set<string>();
  private openSinceMs: number | undefined;
  private closedMs = 0;

  followCallsOfMessage(message: unknown, atMs: number): void {
    const said = SaidBlocksSchema.safeParse(message);
    if (said.success) this.openCallsIn(said.data.message.content, atMs);
    const results = ToolResultsSchema.safeParse(message);
    if (results.success) this.closeCallsAnsweredIn(results.data.message.content, atMs);
  }

  closeCallsStillOpen(atMs: number): void {
    this.closedMs = this.measureOpenTimeUntil(atMs);
    this.openSinceMs = undefined;
    this.openCalls.clear();
  }

  measureOpenTimeUntil(instantMs: number): number {
    if (this.openSinceMs === undefined) return this.closedMs;
    return this.closedMs + Math.max(0, instantMs - this.openSinceMs);
  }

  private openCallsIn(blocks: readonly unknown[], atMs: number): void {
    for (const block of blocks) {
      const call = OpenedCallSchema.safeParse(block);
      if (!call.success) continue;
      this.openSinceMs ??= atMs;
      this.openCalls.add(call.data.id);
    }
  }

  private closeCallsAnsweredIn(blocks: readonly unknown[], atMs: number): void {
    for (const block of blocks) {
      const answered = AnsweredCallSchema.safeParse(block);
      if (answered.success) this.openCalls.delete(answered.data.tool_use_id);
    }
    if (this.openCalls.size === 0) this.closeCallsStillOpen(atMs);
  }
}
