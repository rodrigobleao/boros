import { migration as m1 } from "./migrations/0001-initial-schema";
import { migration as m2 } from "./migrations/0002-catalog-becomes-prey";
import { migration as m3 } from "./migrations/0003-decision-ledger";
import { migration as m4 } from "./migrations/0004-audit-instead-of-approval";
import { migration as m5 } from "./migrations/0005-head-chats";
import { migration as m6 } from "./migrations/0006-interview-queue";
import { migration as m7 } from "./migrations/0007-interview-quota-pause";
import { migration as m8 } from "./migrations/0008-interview-retries";
import { migration as m9 } from "./migrations/0009-usage-ledger";
import { migration as m10 } from "./migrations/0010-card-ids";
import { migration as m11 } from "./migrations/0011-runs";
import { migration as m12 } from "./migrations/0012-card-recovery";
import { migration as m13 } from "./migrations/0013-pending-lessons";
import { migration as m14 } from "./migrations/0014-request-effort";
import { migration as m15 } from "./migrations/0015-card-migrations";
import { migration as m16 } from "./migrations/0016-merge-outcomes";
import { migration as m17 } from "./migrations/0017-quota-fractions";
import { migration as m18 } from "./migrations/0018-quota-wakeups";
import { migration as m19 } from "./migrations/0019-window-capacity";
import { migration as m20 } from "./migrations/0020-ci-record";
import { migration as m21 } from "./migrations/0021-ledger-indexes";
import { migration as m22 } from "./migrations/0022-hot-query-indexes";
import { migration as m23 } from "./migrations/0023-ci-quarantine";
import { migration as m24 } from "./migrations/0024-head-action-batches";
import { migration as m25 } from "./migrations/0025-one-github-client";
import { migration as m26 } from "./migrations/0026-sweep-small-fang";
import { migration as m27 } from "./migrations/0027-one-supervision-layer";
import { migration as m28 } from "./migrations/0028-autopilot-no-card";
import { migration as m29 } from "./migrations/0029-sweep-cards";
import { migration as m30 } from "./migrations/0030-chew-reviews-one";
import { migration as m31 } from "./migrations/0031-ai-list-success";
import { migration as m32 } from "./migrations/0032-append-only-event";
import { migration as m33 } from "./migrations/0033-card-aliases";
import { migration as m34 } from "./migrations/0034-digest-hygiene-routine";
import { migration as m35 } from "./migrations/0035-card-attempts";
import { migration as m36 } from "./migrations/0036-incidents-one-open";
import { migration as m37 } from "./migrations/0037-card-stops-history";
import { migration as m38 } from "./migrations/0038-llm-calls-role-backfill";
import { migration as m39 } from "./migrations/0039-haiku-cost";
import { migration as m40 } from "./migrations/0040-ci-job-timing";
import { migration as m41 } from "./migrations/0041-session-prompt-parts";
import { migration as m42 } from "./migrations/0042-blocked-triage";
import { migration as m43 } from "./migrations/0043-board-listed-index";
import { migration as m44 } from "./migrations/0044-ideas";
import { migration as m45 } from "./migrations/0045-boros-head-narrates";
import { migration as m46 } from "./migrations/0046-head-message-state";
import { migration as m47 } from "./migrations/0047-watches";
import type { Migration } from "./migrations/migration";

export type { Migration } from "./migrations/migration";

/**
 * Every migration, in the order they are applied (by version). Append-only: never edit a migration that has shipped;
 * add a new file under `migrations/` with the next number free on your branch and list it at the end here. Cards
 * that add migrations run in parallel: when a card merges, the heart renumbers its new migrations after those already
 * merged and merges this list keeping both sides' lines (FIX-108, ADR 0057).
 */
export const MIGRATIONS: Migration[] = [
  m1,
  m2,
  m3,
  m4,
  m5,
  m6,
  m7,
  m8,
  m9,
  m10,
  m11,
  m12,
  m13,
  m14,
  m15,
  m16,
  m17,
  m18,
  m19,
  m20,
  m21,
  m22,
  m23,
  m24,
  m25,
  m26,
  m27,
  m28,
  m29,
  m30,
  m31,
  m32,
  m33,
  m34,
  m35,
  m36,
  m37,
  m38,
  m39,
  m40,
  m41,
  m42,
  m43,
  m44,
  m45,
  m46,
  m47,
].sort((a, b) => a.version - b.version);
