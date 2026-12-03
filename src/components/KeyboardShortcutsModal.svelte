<script lang="ts">
  // The Keyboard Shortcuts window (GLOSSARY "Keyboard Shortcuts"): every command
  // with a shortcut, grouped as the menu bar groups them (src/lib/shortcutGroups.ts),
  // keys as key caps the way the OS writes them. Read-only. HttpDesk's own modal
  // (ADR-0002); its key is the page's (ADR-0005).
  import { onMount } from "svelte";
  import { app } from "../lib/store.svelte";
  import { command } from "../lib/commands";
  import { currentOS, keyCaps, matchesShortcut, type Shortcut } from "../lib/platform";
  import { shortcutGroups } from "../lib/shortcutGroups";
  import Modal from "./Modal.svelte";

  const os = currentOS();
  const ownKey = command("keyboard-shortcuts").shortcut!;
  const groups = shortcutGroups(os);

  let list: HTMLDivElement | undefined = $state();
  // Focus moves into the window, so its keys (and scrolling) are its own.
  onMount(() => list?.focus());

  const close = () => (app.modal = null);

  /** Its own key closes it: under a modal no command runs, so the registry's command can't. */
  function onKey(e: KeyboardEvent) {
    if (!matchesShortcut(e, ownKey, os)) return;
    e.preventDefault();
    close();
  }
</script>

<svelte:window onkeydown={onKey} />

{#snippet caps(s: Shortcut)}
  <span class="caps">{#each keyCaps(s, os) as cap}<kbd>{cap}</kbd>{/each}</span>
{/snippet}

<Modal title="Keyboard Shortcuts" width="520px" onclose={close}>
  {#snippet heading()}
    <span class="title">Keyboard Shortcuts {@render caps(ownKey)}</span>
  {/snippet}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex: the list scrolls with the keyboard -->
  <div class="groups" bind:this={list} tabindex="0" role="region" aria-label="Shortcuts">
    {#each groups as group (group.title)}
      <section aria-labelledby="shortcuts-{group.title}">
        <h3 id="shortcuts-{group.title}">{group.title}</h3>
        <ul>
          {#each group.rows as row (row.label)}
            <li>
              <span class="label">{row.label}</span>
              {#if row.note}<span class="note">{row.note}</span>{/if}
              <span class="keys">
                {#each row.keys as key, i}
                  {#if i > 0}<span class="or">or</span>{/if}
                  {@render caps(key)}
                {/each}
              </span>
            </li>
          {/each}
        </ul>
      </section>
    {/each}
  </div>
</Modal>

<style>
  .title {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
  }
  .caps {
    display: inline-flex;
    gap: 2px;
  }
  .groups {
    max-height: min(60vh, 560px);
    overflow: auto;
    padding: var(--space-2) var(--space-4) var(--space-4);
    outline: none;
  }
  h3 {
    margin: var(--space-3) 0 var(--space-1);
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: 5px 0;
    border-bottom: 1px solid var(--border);
  }
  li:last-child {
    border-bottom: none;
  }
  .label {
    flex: none;
  }
  .note {
    color: var(--muted);
    font-size: 12px;
  }
  .keys {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
  }
  .or {
    color: var(--muted);
    font-size: 12px;
  }
</style>
