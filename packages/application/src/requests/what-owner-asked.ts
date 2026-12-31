import type { OrderToHoldBackKeeper } from "../orders/order-to-hold-back.ts";
import type { InterviewKeeper } from "./interview-home.ts";

export type KeeperOfWhatOwnerAsked = OrderToHoldBackKeeper & InterviewKeeper;
