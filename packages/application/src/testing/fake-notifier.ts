import type { Notice } from "../notice.ts";
import type { Notifier } from "../ports.ts";
import type { ProjectConfig } from "../project.ts";
import type { QueueStopNotice } from "../queue-stop-notice.ts";

export class FakeNotifier implements Notifier {
  readonly notices: Notice[] = [];
  readonly noticesOfQueueStops: QueueStopNotice[] = [];
  onNotice: (notice: Notice) => void = () => {};
  onNoticeOfQueueStop: (notice: QueueStopNotice) => void | Promise<void> = () => {};

  async announce(project: ProjectConfig, notice: Notice | QueueStopNotice): Promise<void> {
    if (!project.notices) return;
    if ("kind" in notice) {
      await this.onNoticeOfQueueStop(notice);
      this.noticesOfQueueStops.push(notice);
      return;
    }
    this.onNotice(notice);
    this.notices.push(notice);
  }
}
