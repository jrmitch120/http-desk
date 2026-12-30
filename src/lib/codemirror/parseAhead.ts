// Keeps text coloured while it's scrolled. CodeMirror parses 100,000 characters
// past the viewport and stops; its parse worker (@codemirror/language 6.13.1,
// ParseWorker.update) starts again only once the viewport is past what's parsed,
// so the text there is drawn uncoloured first. It then waits for idle time, which
// scrolling leaves little of, and parses only to the viewport's end, so the next
// scroll does the same: a long response flashed white all the way down.
//
// So as the viewport nears the end of what's parsed, this parses further itself,
// in the frame that moved it: after CodeMirror's update, before the paint.
import { ensureSyntaxTree, forceParsing, language, syntaxTree } from "@codemirror/language";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";

/** Parse further once less than this is parsed past the viewport... */
const MIN_AHEAD = 30_000;
/** ...up to this far past it. */
const AHEAD = 60_000;

/** The most time one frame's parse takes. */
const PARSE_MS = 10;

/**
 * How far short of the viewport's end the parse may be for this to try: further
 * (the scroll bar dropped far down, or a very long line, whose viewport is all of
 * it) takes many frames, and is left to CodeMirror's background parse.
 */
const REACH = 160_000;

function parseAhead(view: EditorView): void {
  const { state, viewport } = view;
  if (!state.facet(language)) return;
  const parsed = syntaxTree(state).length;
  const ahead = parsed - viewport.to;
  if (parsed >= state.doc.length || ahead >= MIN_AHEAD || ahead < -REACH) return;
  // Behind: only what shows, so as to have it before the paint.
  const upto = ahead < 0 ? viewport.to : Math.min(state.doc.length, viewport.to + AHEAD);
  // Out of time, the parse goes on from where it got to at the next scroll or idle time.
  if (ensureSyntaxTree(state, upto, PARSE_MS)) forceParsing(view, upto, 0);
}

export const parseAheadOnScroll = ViewPlugin.fromClass(
  class {
    private queued = false;
    private destroyed = false;

    constructor(private view: EditorView) {}

    update(u: ViewUpdate) {
      // An edit has CodeMirror's own parse.
      if (!u.viewportChanged || u.docChanged || this.queued) return;
      this.queued = true;
      // A view can't be updated during its update; a microtask still runs before the paint.
      queueMicrotask(() => {
        this.queued = false;
        if (!this.destroyed) parseAhead(this.view);
      });
    }

    destroy() {
      this.destroyed = true;
    }
  },
);
