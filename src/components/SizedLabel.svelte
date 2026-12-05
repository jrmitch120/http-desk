<script lang="ts">
  // A button's label that changes with what the button will do ("Set on 3 requests",
  // "Nothing to change"), kept as wide as the widest it can read, so the buttons beside
  // it never move (docs/controls.md "Stable layout"). The others are laid out unseen in
  // the same cell, as the bottom bar's slots are; only `text` is read out.
  interface Props {
    text: string;
    /** Every other text the label can show. */
    widest: readonly string[];
  }
  let { text, widest }: Props = $props();
</script>

<span class="sized"><span>{text}</span>{#each widest as w, i (i)}<span class="sizer" aria-hidden="true">{w}</span>{/each}</span>

<style>
  .sized {
    display: inline-grid;
    justify-items: center;
  }
  .sized > * {
    grid-area: 1 / 1;
  }
  .sizer {
    visibility: hidden;
  }
</style>
