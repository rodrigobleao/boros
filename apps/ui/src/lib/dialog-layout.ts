/**
 * The layout of every modal dialog: full screen when narrow, a centred box otherwise. The dialog never scrolls, only
 * its body does. Its column is a flex item, so it fits inside the dialog's border; taking the dialog's own max height
 * made it overflow by the border's width and gave the dialog a second scrollbar.
 */
const DIALOG =
  "m-0 h-dvh max-h-none w-full max-w-none overflow-hidden bg-surface p-0 text-sm text-text open:flex open:flex-col backdrop:bg-shadow sm:m-auto sm:h-fit sm:max-h-[85vh] sm:rounded-xl sm:border sm:border-border";

export const WIDE_DIALOG = `${DIALOG} sm:max-w-2xl`;
export const NARROW_DIALOG = `${DIALOG} sm:max-w-xl`;

/** The dialog's only child: header, body and optional footer. */
export const DIALOG_COLUMN = "flex min-h-0 flex-auto flex-col";

/** The one part of a dialog that scrolls. */
export const DIALOG_BODY = "min-h-0 flex-1 overflow-y-auto p-4";
