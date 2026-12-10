import { useRef, useState } from "react";
import { entryKey, newWaiting } from "../lib/approvals";
import { ApprovalBatch, useTrain } from "./ApprovalBatch";
import { Modal } from "./Modal";

/**
 * Opens by itself when new cards wait for the user's approval: one modal for all of them, with keep or drop per card
 * and one "Approve N cards" button. Closed, it opens again only for cards that arrive later.
 */
export function ApprovalModal() {
  const train = useTrain();
  const seen = useRef(new Set<string>());
  const [open, setOpen] = useState(false);
  const waiting = train.data?.waiting ?? [];
  if (!open && newWaiting(train.data, seen.current)) setOpen(true);
  if (!open || waiting.length === 0) return null;
  const close = () => {
    for (const e of waiting) seen.current.add(entryKey(e));
    setOpen(false);
  };
  return (
    <Modal title={`${waiting.length} waiting for your approval`} onClose={close}>
      <ApprovalBatch waiting={waiting} onDone={close} />
    </Modal>
  );
}
