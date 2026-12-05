<script lang="ts">
  // An ⓘ button at the end of a short help line, holding the rest of the help: the
  // tooltip shows it on hover or keyboard focus, and at once on a click. Its text is
  // also the button's description (a hidden node), so a screen reader hears it with the
  // name. For detail that would make a dialog's help line run long (docs/controls.md
  // "InfoTip"); never for something the user must read to get the task done.
  import Icon from "./Icon.svelte";
  import { revealTooltip, tooltip } from "../lib/popup/tooltip.svelte";

  interface Props {
    /** The rest of the help; `\n` starts a new line. */
    text: string;
    /** Accessible name ("About OAuth 2.0"). */
    label: string;
  }
  let { text, label }: Props = $props();
  const id = `info-tip-${Math.random().toString(36).slice(2)}`;
</script>

<button type="button" class="icon-btn small info-tip" aria-label={label} aria-describedby={id} use:tooltip={text} onclick={(e) => revealTooltip(e.currentTarget, text)}>
  <Icon name="info" size={14} />
</button><span {id} hidden>{text}</span>

<style>
  .info-tip {
    vertical-align: middle;
    margin-block: calc(-1 * var(--space-1));
  }
</style>
