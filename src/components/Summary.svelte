<script lang="ts" module>
  /** One row of a Summary: what happens to `count` things, and an option that changes it. */
  export interface SummaryRow {
    /** Stable key (the group: "set", "replace", a warned folder). */
    key: string;
    /** The things in the group ("2 requests"), shown bold at the row's start. */
    count: string;
    /** What happens to them, after the count ("have none, and get it"). */
    text: string;
    /** `muted` for what is left as it is; `warning` for a group warned about; `info` for a note on the edit (unsaved edits). */
    tone?: "muted" | "warning" | "info";
    /** Tooltip on the row's text: detail that doesn't fit one line. */
    detail?: string;
    /** The things themselves (the requests' names), by file: the count opens them below the row. */
    items?: readonly { path: string; names: readonly string[] }[];
    /** A Checkbox at the row's end that decides whether the group is written. */
    option?: { label: string; checked: boolean; onchange: (on: boolean) => void };
  }
</script>

<script lang="ts">
  // What an edit will do, shown before it is written (docs/controls.md "Summary"): a
  // bordered card with a row per group that isn't empty, each one line high with its
  // option at its end, and its count a disclosure that lists what is in it; a heading
  // (the total, announced as a status) only where there is more than one group to add
  // up; and, for a rename's preview (per file), the files with their counts below them
  // (FileCounts, flush). A row whose count opens is a `.disclosure-row`: the whole row is
  // the click target, with a list row's hover fill. It fits its
  // content: the form's Modal is anchored at the top, so a row that appears grows the
  // window downward and moves nothing above it.
  import Checkbox from "./Checkbox.svelte";
  import DisclosureButton from "./DisclosureButton.svelte";
  import FileCounts from "./FileCounts.svelte";
  import Icon from "./Icon.svelte";
  import NameList from "./NameList.svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";

  interface Props {
    /** The total ("3 requests in 2 files will change."), where there is one to give; a `status`. */
    heading?: string | null;
    /** `muted` while nothing will change. */
    tone?: "muted";
    /** The groups to show (empty ones left out). */
    rows?: readonly SummaryRow[];
    /** The files, below the rows (a rename's preview, per file); leave out where the rows' names already give them, by file. */
    files?: { files: readonly { path: string; detail: string; items?: readonly string[] }[]; label: string } | null;
    /** The Summary's accessible name. */
    label?: string;
    /** The rows' list's accessible name ("Requests"). */
    rowsLabel?: string;
  }
  let { heading = null, tone, rows = [], files = null, label = "Summary", rowsLabel = "Groups" }: Props = $props();

  const uid = Math.random().toString(36).slice(2);
  /** The rows whose items are shown, by key. */
  let open = $state<string[]>([]);
  const toggle = (key: string, on: boolean) => (open = on ? [...open, key] : open.filter((k) => k !== key));
</script>

<section class="summary" aria-label={label}>
  {#if heading}<p class="heading" class:muted={tone === "muted"} role="status">{heading}</p>{/if}
  {#if rows.length}
    <ul class="rows" class:headed={!!heading} aria-label={rowsLabel}>
      {#each rows as row (row.key)}
        {@const shown = !!row.items?.length && open.includes(row.key)}
        <!-- Each row on one line of markup: its text is its count and sentence, with no stray spaces. -->
        <li class="group {row.tone ?? ''}"><div class="line" class:disclosure-row={!!row.items?.length}>{#if row.tone === "warning"}<span class="mark"><Icon name="alert" size={14} /></span>{:else if row.tone === "info"}<span class="mark info"><Icon name="info" size={14} /></span>{/if}<span class="what" use:tooltip={row.detail ?? null}>{#if row.items?.length}<DisclosureButton expanded={shown} controls="summary-{uid}-{row.key}" ontoggle={(on) => toggle(row.key, on)}><strong>{row.count}</strong></DisclosureButton>{:else}<strong>{row.count}</strong>{/if} {row.text}</span>{#if row.option}<Checkbox class="option" checked={row.option.checked} onchange={row.option.onchange}>{row.option.label}</Checkbox>{/if}</div>{#if shown}<NameList id="summary-{uid}-{row.key}" groups={row.items ?? []} label={row.count} />{/if}</li>
      {/each}
    </ul>
  {/if}
  {#if files}
    <div class="files">
      <FileCounts files={files.files} label={files.label} flush />
    </div>
  {/if}
</section>

<style>
  .summary {
    --row: var(--control-h);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel-2);
    font-size: 13px;
    overflow: hidden;
  }
  .heading {
    margin: 0;
    padding: var(--space-2) var(--space-3) 0;
    line-height: 20px;
    font-weight: 600;
  }
  .heading:last-child {
    padding-bottom: var(--space-2);
  }
  .heading.muted {
    font-weight: 400;
    color: var(--muted);
  }
  /* The rows run the card's full width, so a row's hover fill does; each pads its own content. */
  .rows {
    list-style: none;
    margin: 0;
    padding: var(--space-1) 0;
    max-height: 320px;
    overflow: auto;
  }
  .rows.headed {
    padding-top: 0;
  }
  .line {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    height: var(--row);
    padding: 0 var(--space-3);
  }
  .what {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .group.muted .what {
    color: var(--muted);
  }
  .group.muted strong {
    font-weight: 500;
  }
  /* The names line up under the count, past the chevron (and the row's mark). */
  .group :global(.names) {
    padding-right: var(--space-3);
    padding-left: calc(var(--space-3) + 12px + var(--space-1));
  }
  .group:is(.warning, .info) :global(.names) {
    padding-left: calc(var(--space-3) + 14px + var(--space-2) + 12px + var(--space-1));
  }
  .mark {
    display: flex;
    flex: none;
    color: var(--warning);
  }
  .mark.info {
    color: var(--muted);
  }
  .group :global(.option) {
    flex: none;
  }
  .files {
    border-top: 1px solid var(--border);
    background: var(--panel);
  }
</style>
