// Which Panel preview shows (GLOSSARY): the card a bottom bar slot
// (PanelSlots.svelte) shows above itself of what is in its panel now. One at a time, and
// never the open panel's. This decides when it comes and goes and where focus goes with it;
// the card is PanelPreview.svelte, and each panel's contents a component of its own
// (SessionPreview, RunnerPreview, TerminalPreview, ProblemsPreview).
import { tick } from "svelte";
import { runCommand } from "./commands";
import { focusMarksOn } from "./focusMarks";
import { handFocusOver, modalOpen } from "./modal.svelte";
import { PANEL } from "./panels";
import { app, type PanelId } from "./store.svelte";

/** How long the pointer rests on a slot before the first preview shows, so crossing the bar or going to click shows none. */
const FIRST_MS = 300;
/** The same for focus from the keyboard, which is put there on purpose: only Tab held down shows none. */
const FOCUS_MS = 120;
/** The same while one is showing: the next slot's follows almost at once. */
const NEXT_MS = 40;
/** How long after the pointer leaves the slots and the card it closes: time to cross from one to the other. */
const LEAVE_MS = 260;

class PanelPreviewState {
  /** The preview showing, and the slot it belongs to. */
  shown = $state.raw<{ id: PanelId; slot: HTMLElement } | null>(null);
  /**
   * Whether a modal is on screen: the card is out of the page then, never over it. For
   * a Run's up-front dialog, which a button in the Runner's preview may open, it comes
   * back once that is answered; any other modal closes it (PanelSlots.svelte).
   */
  get behindModal(): boolean {
    return modalOpen();
  }
  /** The slots' group, while the bar is on screen. */
  slots: HTMLElement | null = null;
  /** The card, while it shows. */
  card: HTMLElement | null = null;

  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Focus is being put back on a slot: that shows no preview. */
  private returning = false;

  /** The pointer is on `slot`: `id`'s preview shows in a moment, or for the open panel none does. */
  point(id: PanelId, slot: HTMLElement, first = FIRST_MS) {
    clearTimeout(this.timer);
    if (this.shown?.id === id) return;
    // Nothing to wait for on the open panel's slot, or its preview would show if the panel closed meanwhile.
    if (!this.shown && app.panel === id) return;
    this.timer = setTimeout(() => this.show(id, slot), this.shown ? NEXT_MS : first);
  }

  /** `slot` took focus: the same but sooner, from the keyboard only. */
  focused(id: PanelId, slot: HTMLElement) {
    if (!this.returning && focusMarksOn()) this.point(id, slot, FOCUS_MS);
  }

  /** Shows `id`'s preview now (a tap). */
  show(id: PanelId, slot: HTMLElement) {
    this.set(app.panel === id ? null : { id, slot });
  }

  /** The pointer is on the slots or the card: what shows stays. */
  stay() {
    clearTimeout(this.timer);
  }

  /** The pointer left the slots or the card. A finger lifted hasn't left. */
  leave(e: PointerEvent) {
    if (e.pointerType === "touch") return;
    clearTimeout(this.timer);
    // A dialog shown over the slots takes the pointer from them: that isn't leaving.
    this.timer = setTimeout(() => this.behindModal || this.close(), LEAVE_MS);
  }

  /**
   * Focus moved from a slot or a control in the card (`focusout`): the preview closes once
   * it is in neither, unless the pointer is there. Focus lost to nothing isn't a move: the
   * control may have gone because the contents changed.
   */
  focusLeft(e: FocusEvent) {
    const to = e.relatedTarget;
    if (this.behindModal) return this.comeBackTo(e.target as HTMLElement);
    if (!(to instanceof Node) || this.slots?.contains(to) || this.card?.contains(to)) return;
    if (this.slots?.matches(":hover") || this.card?.matches(":hover")) return;
    this.close();
  }

  /**
   * A modal opened with focus on `control`, in the card. As it closes, focus goes to that
   * button in the card that comes back (its first, if that one has gone), or to the slot.
   */
  private comeBackTo(control: HTMLElement) {
    if (!this.shown || !this.card?.contains(control)) return;
    const { slot } = this.shown;
    handFocusOver(control, async () => {
      await tick();
      const buttons = [...(this.card?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
      const button = buttons.find((b) => b.textContent === control.textContent) ?? buttons[0];
      if (button) button.focus();
      else this.focusSlot(slot);
    });
  }

  /** Closes it. Focus in the card goes back to its slot. */
  close() {
    this.set(null);
  }

  /** Open panel, and whatever else in a preview opens `id`'s panel: closes it, then runs the panel's command. */
  openPanel(id: PanelId) {
    this.close();
    runCommand(PANEL[id].command);
  }

  /**
   * Tab, on the slot whose preview shows or in its card. The card is at the end of the
   * page (the popup layer), but Tab goes as if it followed its slot: from the slot into
   * the card, from its last control to what follows the slot, and back.
   */
  tab(e: KeyboardEvent) {
    if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey || !this.shown || !this.card) return;
    const { slot } = this.shown;
    const controls = [...this.card.querySelectorAll<HTMLElement>("button:not(:disabled)")];
    if (e.target === slot) {
      if (e.shiftKey || !controls.length) return;
      e.preventDefault();
      controls[0].focus();
    } else if (e.target === (e.shiftKey ? controls[0] : controls.at(-1))) {
      // From the slot, the browser's own Tab then goes on to what follows it.
      if (e.shiftKey) e.preventDefault();
      this.focusSlot(slot);
    }
  }

  private set(next: { id: PanelId; slot: HTMLElement } | null) {
    clearTimeout(this.timer);
    if (this.shown && this.card?.contains(document.activeElement)) this.focusSlot(this.shown.slot);
    this.shown = next;
  }

  private focusSlot(slot: HTMLElement) {
    this.returning = true;
    slot.focus();
    this.returning = false;
  }
}

export const panelPreview = new PanelPreviewState();
