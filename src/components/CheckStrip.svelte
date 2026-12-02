<script lang="ts">
  // The strip above a request's sections listing what the request would be sent
  // with (src/lib/checks.ts): what the core couldn't read cleanly in its source, by
  // line (also underlined in the source), each Undefined variable once, where it is used, and its
  // quick fixes, each Auth configuration a `{{$auth.…}}` reference names that the selected
  // environment doesn't have (which blocks the send), a selected environment the request's folder doesn't define, and a
  // `# @name` another request in the file also has. Portability notes (`isNote`) come
  // last, in the info tone rather than the warning one: a Request variable, which Rider
  // refuses to send (ADR-0007), is noted for as long as the request has one, and so are
  // the lines of its source only one of VS Code and Rider reads (the core's portability
  // table; the source marks each). It never blocks sending itself, and it isn't there when
  // there's nothing to list. Each kind of check renders in its own branch below.
  import { differsText, isNote, SECTION_LABELS, type Check, type QuickFix } from "../lib/checks";
  import { folderLabel } from "../lib/envFolders";
  import { joinAnd } from "../lib/http";
  import Icon from "./Icon.svelte";

  let { checks, onfix }: { checks: Check[]; onfix: (check: Check, fix: QuickFix) => void } = $props();

  /** Each entry's identity: one per kind, but one per Undefined variable, per problem and per portability note. */
  function key(check: Check): string {
    if (check.kind === "undefined") return `undefined:${check.name}`;
    if (check.kind === "authConfiguration") return `authConfiguration:${check.name}`;
    if (check.kind === "problem") return `problem:${check.problem.line}:${check.problem.column}:${check.problem.code}`;
    if (check.kind === "portability") return `portability:${check.note.kind}:${check.note.kind === "differs" ? check.note.editor : ""}`;
    return check.kind;
  }
</script>

{#if checks.length}
  <section class="checks" class:notes-only={checks.every(isNote)} aria-label="Pre-send checks">
    <ul>
      {#each checks as check (key(check))}
        <li class:note={isNote(check)}>
          <span class="icon"><Icon name={isNote(check) ? "info" : "alert"} size={13} /></span>
          {#if check.kind === "problem"}
            <span class="message" data-code={check.problem.code}>
              <span class="line">Line {check.problem.line}</span>
              {check.problem.message}
            </span>
          {:else if check.kind === "portability" && check.note.kind === "riderRefuses"}
            <span class="message" role="note">
              Rider refuses to send a request containing <code class="name">{`{{${check.note.name}.response…}}`}</code>
            </span>
          {:else if check.kind === "portability" && check.note.kind === "differs"}
            {@const n = check.note.lines.length}
            <span class="message" role="note">
              {differsText(n, check.note.editor)}: {n === 1 ? "line" : "lines"}
              {joinAnd(check.note.lines.map(String))} of the <code class="name">.http</code> source
            </span>
          {:else if check.kind === "envMissing"}
            <span class="message">
              <strong>{check.env}</strong> isn't defined for {#if check.dir}<code class="folder">{folderLabel(check.dir)}</code>{:else}the workspace root{/if}, so this
              request is sent with no environment
            </span>
            <span class="fixes">
              <button class="btn small ghost" onclick={() => onfix(check, check.fixes[0])}>Choose environment</button>
            </span>
          {:else if check.kind === "duplicateName"}
            <span class="message">
              <code class="name"># @name {check.name}</code> is also the name of {check.others === 1 ? "another request" : `${check.others} other requests`} in this file, so
              <code class="name">{`{{${check.name}.response…}}`}</code> reads whichever was sent last
            </span>
          {:else if check.kind === "authConfiguration"}
            <span class="message">
              {#if check.env === null}
                Auth configuration <code class="name">{check.name}</code> needs an environment, and none is selected
              {:else}
                No Auth configuration <code class="name">{check.name}</code> in environment <strong>{check.env}</strong>
              {/if}, used in {joinAnd(check.sections.map((s) => SECTION_LABELS[s]))}: the request can't be sent
            </span>
            <span class="fixes">
              {#each check.fixes as fix (fix.kind)}
                <button class="btn small ghost" onclick={() => onfix(check, fix)}>
                  {fix.kind === "chooseEnvironment" ? "Choose environment" : "Open Environments"}
                </button>
              {/each}
            </span>
          {:else if check.kind === "undefined"}
            <span class="message">
              <code>{`{{${check.name}}}`}</code> is undefined, used in {joinAnd(check.sections.map((s) => SECTION_LABELS[s]))}
            </span>
            <span class="fixes">
              {#each check.fixes as fix (fix.kind)}
                <button class="btn small ghost" onclick={() => onfix(check, fix)}>
                  {#if fix.kind === "addToEnvironment"}
                    Add <code>{check.name}</code> to {fix.env}
                  {:else if fix.kind === "addFileVariable"}
                    Add as File variable
                  {:else if fix.kind === "selectEnvironment"}
                    Select environment {fix.env}, which defines it
                  {/if}
                </button>
              {/each}
            </span>
          {/if}
        </li>
      {/each}
    </ul>
  </section>
{/if}

<style>
  .checks {
    --tone: var(--warning);
    flex: none;
    /* Three entries; more scroll, so a long list doesn't push the sections away. */
    max-height: 150px;
    overflow: auto;
    margin: 0 14px var(--space-2) var(--space-4);
    border: 1px solid color-mix(in srgb, var(--tone) 35%, transparent);
    border-radius: var(--radius);
    background: color-mix(in srgb, var(--tone) 10%, transparent);
    font-size: 12px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 2px 0;
  }
  /* The message, with its fixes under it (lined up with the text, not the icon). */
  li {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    column-gap: var(--space-2);
    padding: var(--space-1) var(--space-2) var(--space-1) var(--space-3);
  }
  li + li {
    border-top: 1px solid color-mix(in srgb, var(--tone) 20%, transparent);
  }
  /* Notes are informational: the info tone, and quieter text. */
  .checks.notes-only,
  li.note .icon {
    --tone: var(--info);
  }
  li.note .message {
    color: var(--muted);
  }
  .icon {
    display: flex;
    color: var(--tone);
  }
  .message {
    min-width: 0;
    color: var(--text-2);
    line-height: 20px;
  }
  code {
    font-family: var(--mono);
    font-size: 11.5px;
    color: var(--var-bad);
  }
  .message .line {
    margin-right: var(--space-1);
    font-family: var(--mono);
    font-size: 11.5px;
    color: var(--muted);
  }
  .message strong {
    font-weight: 600;
    color: var(--text);
  }
  .message code.folder,
  .message code.name {
    color: var(--text);
  }
  .message code:not(.folder, .name) {
    text-decoration: underline wavy;
    text-decoration-skip-ink: none;
    text-underline-offset: 2px;
  }
  .fixes {
    grid-column: 2;
    display: flex;
    flex-wrap: wrap;
    gap: 0 var(--space-1);
    /* A ghost button's text starts its padding in, so pull the first one back to the message's edge. */
    margin-left: calc(-1 * var(--space-2));
  }
  .fixes:empty {
    display: none;
  }
  .fixes .btn code {
    color: inherit;
  }
</style>
