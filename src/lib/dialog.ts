// The app's dialog (Dialog.svelte): its buttons and form fields. The store opens it
// (`app.choose`, `app.prompt` and forms) and waits for the answer.
import type { ButtonRole } from "./platform";

export interface DialogButton {
  label: string;
  value: string;
  /** Decides where the button sits on each OS (`arrangeDialogButtons`), and
   *  which one Enter (primary) and Escape (cancel) stand for. */
  role?: ButtonRole;
  /** Drawn in the danger colour: a primary that destroys something, or a destructive alternative. */
  danger?: boolean;
  /** Focused when the dialog opens, instead of the primary button. Set it on
   *  Cancel for irreversible confirmations, so a stray Enter destroys nothing. */
  focus?: boolean;
}

/** A dialog's Cancel button, which Escape stands for (answers "cancel"). */
export const CANCEL: DialogButton = { label: "Cancel", value: "cancel", role: "cancel" };

/** One field of a dialog form: a labelled text input, masked (with a reveal button) if asked. */
export interface DialogField {
  label: string;
  /** Shown under the label; empty for none. */
  help: string;
  masked: boolean;
  value: string;
}

/**
 * Whose dialog this is when the user didn't cause it: a Terminal whose program is
 * sending a request (a Terminal send, ADR-0016) or asked for a Run (a Terminal run).
 * Also which send's or Run's dialog it is, for what a Pending send or Run (or
 * `httpdesk runner`, of the user's own Run) says it waits on.
 */
export interface DialogAsker {
  /** Said in the dialog, under its message: which Terminal asked. None for the user's own Run's dialogs. */
  line?: string;
  /** Aborted when the asker no longer waits (its program went away): the dialog closes, answered as Cancel. */
  signal?: AbortSignal;
  /** Which send's dialog this is: what a Pending send says it waits on. None for a Terminal run's. */
  send?: SendAsked;
  /** Which of a Terminal run's up-front dialogs this is: what a Pending run says it waits on. */
  run?: SendDialog;
}

/** A Terminal send's dialog: the request tab whose send asks, and which of its dialogs it is. */
export interface SendAsked {
  tab: string;
  dialog: SendDialog;
}

/** A Terminal send's asker for each of its dialogs, named by `dialog`. */
export type SendAsker = (dialog: SendDialog) => DialogAsker;

/**
 * The dialogs a send can wait on the user in, as a Pending send names them
 * (`pending.dialog`; `PendingDialog` in crates/httpdesk-core/src/live.rs).
 */
export type SendDialog = "trust" | "production-confirmation" | "prompt-form" | "new-server-confirmation";

export interface DialogState {
  title: string;
  message?: string;
  /** Who asked, when it wasn't the user (`DialogAsker.line`). */
  asker?: string;
  /** For a Terminal send's dialog: the tab whose send asks, and which of its dialogs this is (`DialogAsker.send`). */
  send?: SendAsked;
  /** For a Terminal run's up-front dialog: which one it is (`DialogAsker.run`). */
  run?: SendDialog;
  input?: { value: string; placeholder?: string; selectStem?: boolean };
  /** A form of several fields; their values come back in `values`, in order. */
  fields?: DialogField[];
  buttons: DialogButton[];
  resolve: (r: DialogAnswer) => void;
}

/** What the user answered: the button pressed, the input's value, and the form's values. */
export interface DialogAnswer {
  button: string;
  value: string;
  values: string[];
}
