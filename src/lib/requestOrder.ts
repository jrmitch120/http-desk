// The order of a Request file's requests, and the text between them (dividers, notes:
// a request's `leading`, the file's `trailing`), which is the file's, not a request's:
// it stays where it is when the request after it moves or goes.
import type { HttpFile, Request } from "./types";

/** Where requests go: right before or after request `key` of their file. */
export interface RequestPlace {
  key: string;
  where: "before" | "after";
}

/**
 * `requests` with those of `keys` together at `to`, in the order they were in. When `to` is
 * at one of them, they go before the next request that stays. Null when that's the order
 * they're already in, or `to` isn't there.
 */
export function orderWith(requests: readonly Request[], keys: ReadonlySet<string>, to: RequestPlace): Request[] | null {
  const at = requests.findIndex((r) => r._key === to.key);
  if (at < 0) return null;
  const gap = to.where === "after" ? at + 1 : at;
  const moves = (r: Request) => keys.has(r._key!);
  const stays = (r: Request) => !moves(r);
  const order = [...requests.slice(0, gap).filter(stays), ...requests.filter(moves), ...requests.slice(gap).filter(stays)];
  return order.every((r, i) => r === requests[i]) ? null : order;
}

/**
 * Where one step up (-1) or down (1) puts the requests of `keys`: before the request
 * preceding the first of them, or after the one following the last. Null with no such request.
 */
export function stepFrom(requests: readonly Request[], keys: ReadonlySet<string>, step: -1 | 1): RequestPlace | null {
  const places = requests.flatMap((r, i) => (keys.has(r._key!) ? [i] : []));
  if (!places.length) return null;
  const past = requests[step < 0 ? places[0] - 1 : places[places.length - 1] + 1];
  return past ? { key: past._key!, where: step < 0 ? "before" : "after" } : null;
}

/** The keys of the requests that take over the text before one of `keys` once those move or go. */
export function textTakers(requests: readonly Request[], keys: ReadonlySet<string>): string[] {
  const takers: string[] = [];
  let handed = false;
  for (const r of requests) {
    if (keys.has(r._key!)) handed ||= r.leading !== "";
    else {
      if (handed) takers.push(r._key!);
      handed = false;
    }
  }
  return takers;
}

/** `req` as it goes in its file in place of `was`: with the blank line a reorder asked for before it. */
export const inPlaceOf = (was: Request, req: Request): Request => ({ ...req, blankBefore: was.blankBefore });

/** Puts `text`, which was before a request, before what follows that request: `next`, or the file's `trailing` text. */
export function handTextOn(file: HttpFile, text: string, next: Request | undefined) {
  if (!text) return;
  if (next) next.leading = text + next.leading;
  else file.trailing = text + file.trailing;
}

/** What a block's text followed: a request (null: the file's start), and whether a blank line was asked for between them. */
interface Follows {
  after: Request | null;
  blank: boolean;
}

/**
 * Puts `file`'s requests in `order` (`orderWith` `keys`, those that move). The text
 * before each that moves goes to the request that followed it. Wherever two blocks become
 * neighbours, a blank line is asked for between them (`blankBefore`). Returns the keys of
 * the requests whose text before them changed hands: those it left, and those it went to.
 */
export function applyOrder(file: HttpFile, keys: ReadonlySet<string>, order: Request[]): string[] {
  const eol = file.mixedEndings && file.lineEnding === "crlf" ? "\r\n" : "\n";
  const withBlankLine = (text: string) => (/\n\r?\n$/.test(text) ? text : text + eol);

  // What the text before the requests, or a request without any, followed until now.
  // A request leaving its text behind has no entry: it follows something new anywhere.
  const followed = new Map<Request, Follows>();
  let handed = null as (Follows & { text: string }) | null;
  let last = null as Request | null;
  const changed: string[] = [];
  for (const r of file.requests) {
    const follows: Follows = { after: last, blank: !!r.blankBefore };
    last = r;
    if (keys.has(r._key!)) {
      if (r.leading) {
        handed = handed ? { ...handed, text: withBlankLine(handed.text) + r.leading } : { ...follows, text: r.leading };
        r.leading = "";
        changed.push(r._key!);
      } else followed.set(r, follows);
    } else {
      if (handed) {
        handTextOn(file, withBlankLine(handed.text), r);
        changed.push(r._key!);
      }
      followed.set(r, handed ?? follows);
      handed = null;
    }
  }
  const trailingFollowed: Follows = handed ?? { after: last, blank: !!file.blankBeforeTrailing };
  if (handed) handTextOn(file, file.trailing ? withBlankLine(handed.text) : handed.text, undefined);

  file.requests.splice(0, file.requests.length, ...order);
  const blank = (was: Follows | undefined, after: Request | null) => (was?.after === after ? was.blank : true);
  order.forEach((r, i) => (r.blankBefore = blank(followed.get(r), order[i - 1] ?? null)));
  file.blankBeforeTrailing = blank(trailingFollowed, order[order.length - 1] ?? null);
  return changed;
}
