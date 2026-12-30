import type { DrainEndedNotice } from "../orders/drain-notice.ts";
import type { NoticeOfNoStream, Notifier } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { QueueStopNotice } from "../queue/queue-stop-notice.ts";
import type { Notice } from "../reports/notice.ts";

export class FakeNotifier implements Notifier {
  readonly notices: Notice[] = [];
  readonly noticesOfQueueStops: QueueStopNotice[] = [];
  readonly noticesOfDrains: DrainEndedNotice[] = [];
  onNotice: (notice: Notice) => void = () => {};
  onNoticeOfQueueStop: (notice: QueueStopNotice) => void | Promise<void> = () => {};
  onNoticeOfDrain: (notice: DrainEndedNotice) => void | Promise<void> = () => {};

  async announce(project: ProjectConfig, notice: Notice | NoticeOfNoStream): Promise<void> {
    if (!project.notices) return;
    if ("kind" in notice) return this.announceOfNoStream(notice);
    this.onNotice(notice);
    this.notices.push(notice);
  }

  private async announceOfNoStream(notice: NoticeOfNoStream): Promise<void> {
    switch (notice.kind) {
      case "queue_stopped":
        await this.onNoticeOfQueueStop(notice);
        this.noticesOfQueueStops.push(notice);
        return;
      case "drain_ended":
        await this.onNoticeOfDrain(notice);
        this.noticesOfDrains.push(notice);
    }
  }
}
