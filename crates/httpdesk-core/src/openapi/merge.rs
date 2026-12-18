//! The three-way merge of Update import (ADR-0019): a request's parts, each merged from
//! the base (the request as the import generated it), mine (the request in the user's
//! file) and the spec's (the request as the import generates it now).
//!
//! It reads parsed requests, never their text, so moving a line or turning something on
//! or off is never taken for a rewrite:
//!
//! - A part only the spec changed takes the spec's, a part only the user changed stays
//!   the user's, and the same change on both sides is no conflict.
//! - A query parameter or header is its switch, its value and its description, each
//!   merged on its own. The query section, the headers section and the body have a
//!   switch too.
//! - Items (parameters, headers, directives, variables) match by name, then by position
//!   among the items of that name (one with a namesake's value in the base is that one). Order is no change: the user's is kept, and an item
//!   new in the spec goes after the item before it in the generated order, or first.
//! - Where both sides changed a part differently it is a [`Conflict`]: the user's is
//!   kept unless the conflict's id is among those to take from the spec.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::model::{Auth, AuthKind, Directive, KeyValue, KvSection, Request, Variable};
use crate::parser;

use super::diff3;

/// A part both the user and the specification changed, each differently.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    /// Names the conflict among an update's: the same for the same part of the same
    /// request every time the update is planned, so a choice can refer to it.
    pub id: String,
    /// The `# @name` of the request it is in; `None` for a file's own variables.
    pub request: Option<String>,
    pub file: String,
    /// The part, as the review step names it: ``Query parameter `limit`: value``.
    pub part: String,
    /// The part as the user has it, and as the specification now generates it. Empty
    /// for an item that side doesn't have.
    pub mine: String,
    pub spec: String,
}

/// Merges the parts of one request, or of one file's variables, and collects the conflicts.
pub(super) struct Merger<'a> {
    /// What the conflicts' ids start with: the request's `# @name`, or the file's name.
    scope: String,
    request: Option<String>,
    file: String,
    /// Whether the conflict with this id takes the spec's part.
    take_spec: &'a dyn Fn(&str) -> bool,
    pub conflicts: Vec<Conflict>,
}

/// How the items of one list are told apart, compared and shown.
struct Items<'a, T> {
    /// Starts the conflict ids of the list's items: `query` in `query:limit/value`.
    id: &'a str,
    /// Starts their names in the review step: `Query parameter`.
    label: &'a str,
    /// What an item matches its counterparts by.
    key: &'a dyn Fn(&T) -> String,
    /// The name shown for an item.
    name: &'a dyn Fn(&T) -> String,
    same: &'a dyn Fn(&T, &T) -> bool,
    /// Whether two items of one name have the same value, whatever else differs.
    like: &'a dyn Fn(&T, &T) -> bool,
    show: &'a dyn Fn(&T) -> String,
    /// Whether an item the spec no longer has, and the user didn't change, may go.
    removable: &'a dyn Fn(&T) -> bool,
}

/// Merges an item all three sides have (base, mine, spec): it gets the item's conflict
/// key and its name for the review step.
type ItemMerge<'m, 'a, T> = &'m dyn Fn(&mut Merger<'a>, &str, &str, (&T, &T, &T)) -> T;

fn on_off(on: &bool) -> String {
    if *on { "on" } else { "off" }.to_string()
}

fn text_lines(text: &str) -> Vec<String> {
    if text.is_empty() {
        Vec::new()
    } else {
        text.split('\n').map(str::to_string).collect()
    }
}

fn trimmed(text: &str) -> &str {
    text.trim_end_matches(['\n', '\r', ' ', '\t'])
}

impl<'a> Merger<'a> {
    pub fn for_request(name: &str, file: &str, take_spec: &'a dyn Fn(&str) -> bool) -> Self {
        Merger {
            scope: name.to_string(),
            request: Some(name.to_string()),
            file: file.to_string(),
            take_spec,
            conflicts: Vec::new(),
        }
    }

    pub fn for_file(file: &str, take_spec: &'a dyn Fn(&str) -> bool) -> Self {
        Merger { scope: file.to_string(), request: None, file: file.to_string(), take_spec, conflicts: Vec::new() }
    }

    /// Records a conflict, and says whether it takes the spec's part.
    fn conflict(&mut self, key: &str, part: &str, mine: String, spec: String) -> bool {
        let id = format!("{}/{key}", self.scope);
        let take = (self.take_spec)(&id);
        self.conflicts.push(Conflict {
            id,
            request: self.request.clone(),
            file: self.file.clone(),
            part: part.to_string(),
            mine,
            spec,
        });
        take
    }

    /// One part, merged whole.
    fn pick<T: PartialEq + Clone>(
        &mut self,
        key: &str,
        part: &str,
        (base, mine, spec): (&T, &T, &T),
        show: impl Fn(&T) -> String,
    ) -> T {
        if mine == spec || spec == base {
            mine.clone()
        } else if mine == base || self.conflict(key, part, show(mine), show(spec)) {
            spec.clone()
        } else {
            mine.clone()
        }
    }

    /// A part that is text: a description, a body, a script. It is merged line by line
    /// (diff3): changes to different lines both land, and wherever both sides changed
    /// the same lines differently the part has one conflict. Its sides are the whole
    /// part as it comes out each way, and the choice settles every such place at once;
    /// changes that don't overlap land either way.
    fn lines(&mut self, key: &str, part: &str, (base, mine, spec): (&[String], &[String], &[String])) -> Vec<String> {
        let chunks = diff3::merge(base, mine, spec);
        let resolve = |spec_side: bool| -> Vec<String> {
            chunks
                .iter()
                .flat_map(|chunk| match chunk {
                    diff3::Chunk::Clean(lines) => lines.clone(),
                    diff3::Chunk::Conflict { mine, spec } => if spec_side { spec } else { mine }.clone(),
                })
                .collect()
        };
        let kept = resolve(false);
        if chunks.iter().all(|c| matches!(c, diff3::Chunk::Clean(_))) {
            return kept;
        }
        let taken = resolve(true);
        if self.conflict(key, part, kept.join("\n"), taken.join("\n")) {
            taken
        } else {
            kept
        }
    }

    /// The same, for text kept as one string. Blank space at its end is no change.
    fn text(&mut self, key: &str, part: &str, (base, mine, spec): (&str, &str, &str)) -> String {
        let of = |text: &str| text_lines(trimmed(text));
        self.lines(key, part, (&of(base), &of(mine), &of(spec))).join("\n")
    }

    /// A list of items matched by name, then by position among the items of that name.
    /// `item` merges an item all three sides have: it gets the item's conflict key and
    /// its name for the review step.
    fn list<T: Clone>(
        &mut self,
        items: &Items<T>,
        (base, mine, spec): (&[T], &[T], &[T]),
        item: ItemMerge<'_, 'a, T>,
    ) -> Vec<T> {
        // Each item's slot: its key, and which of the base's items with that key it is.
        // Among namesakes an item is the base's with the same value, in order, and what
        // is left pairs up in order: turning one of two `tag`s on, which moves its line,
        // doesn't make it the other. An item past the base's has a slot past them.
        let count = |slots: &mut HashMap<String, usize>, key: &str| {
            let n = slots.entry(key.to_string()).or_insert(0);
            *n += 1;
            *n - 1
        };
        let mut seen = HashMap::new();
        let base_slots: Vec<(String, usize)> = base
            .iter()
            .map(|t| {
                let key = (items.key)(t);
                let n = count(&mut seen, &key);
                (key, n)
            })
            .collect();
        let slots = |list: &[T]| -> Vec<(String, usize)> {
            let keys: Vec<String> = list.iter().map(|t| (items.key)(t)).collect();
            let mut taken = vec![false; base.len()];
            let mut slots: Vec<Option<usize>> = vec![None; list.len()];
            for same_value in [true, false] {
                for (i, t) in list.iter().enumerate().filter(|(i, _)| slots[*i].is_none()).collect::<Vec<_>>() {
                    let free = (0..base.len()).find(|&b| {
                        !taken[b] && base_slots[b].0 == keys[i] && (!same_value || (items.like)(t, &base[b]))
                    });
                    if let Some(b) = free {
                        taken[b] = true;
                        slots[i] = Some(base_slots[b].1);
                    }
                }
            }
            let mut past = seen.clone();
            keys.into_iter()
                .zip(slots)
                .map(|(key, slot)| {
                    let slot = slot.unwrap_or_else(|| count(&mut past, &key));
                    (key, slot)
                })
                .collect()
        };
        let (mine_slots, spec_slots) = (slots(mine), slots(spec));
        let at = |slots: &[(String, usize)], slot: &(String, usize)| slots.iter().position(|s| s == slot);
        let named = |list: &'_ [T], slots: &[(String, usize)], key: &str| -> Vec<T> {
            list.iter().zip(slots).filter(|(_, s)| s.0 == key).map(|(t, _)| t.clone()).collect()
        };
        let slot_key = |slot: &(String, usize)| match slot.1 {
            0 => format!("{}:{}", items.id, slot.0),
            n => format!("{}:{}#{}", items.id, slot.0, n + 1),
        };
        let slot_label = |slot: &(String, usize), t: &T| match slot.1 {
            0 => format!("{} `{}`", items.label, (items.name)(t)),
            n => format!("{} `{}` ({})", items.label, (items.name)(t), n + 1),
        };

        // A name whose list both sides changed, each differently, is one conflict: the
        // list stays the user's, or becomes the spec's.
        let mut lists: HashMap<String, bool> = HashMap::new();
        for slot in mine_slots.iter().chain(&spec_slots) {
            let slot = &(slot.0.clone(), 0);
            let key = slot.0.as_str();
            if lists.contains_key(key) {
                continue;
            }
            let (b, m, s) =
                (named(base, &base_slots, key), named(mine, &mine_slots, key), named(spec, &spec_slots, key));
            let same = m.len() == s.len() && m.iter().zip(&s).all(|(m, s)| (items.same)(m, s));
            if m.len() != b.len() && s.len() != b.len() && !same {
                let shown = |list: &[T]| list.iter().map(|t| (items.show)(t)).collect::<Vec<_>>().join("\n");
                let name = m.first().or(s.first()).map(|t| (items.name)(t)).unwrap_or_default();
                let part = format!("{} `{name}`: how many there are", items.label);
                let take = self.conflict(&format!("{}/list", slot_key(slot)), &part, shown(&m), shown(&s));
                lists.insert(key.to_string(), take);
            }
        }

        // The user's items in the user's order, each with its place in the generated order.
        let mut out: Vec<(Option<usize>, T)> = Vec::new();
        for (m, slot) in mine.iter().zip(&mine_slots) {
            let b = at(&base_slots, slot).map(|i| &base[i]);
            let spec_at = at(&spec_slots, slot);
            let s = spec_at.map(|i| &spec[i]);
            let kept = match (lists.get(&slot.0), b, s) {
                (Some(false), _, _) => Some(m.clone()),
                (Some(true), _, s) => s.cloned(),
                (None, Some(b), Some(s)) => Some(item(self, &slot_key(slot), &slot_label(slot, m), (b, m, s))),
                // Both sides added it, the same; or it is the user's own.
                (None, None, _) => Some(m.clone()),
                // The spec no longer has it.
                (None, Some(b), None) => {
                    let gone = if (items.same)(m, b) {
                        (items.removable)(m)
                    } else {
                        let part = format!("{}: changed by you, removed from the specification", slot_label(slot, m));
                        self.conflict(&format!("{}/removed", slot_key(slot)), &part, (items.show)(m), String::new())
                    };
                    (!gone).then(|| m.clone())
                }
            };
            if let Some(kept) = kept {
                out.push((spec_at, kept));
            }
        }

        // The spec's items the user doesn't have: new ones go after the item before them
        // in the generated order, or first.
        for (si, (s, slot)) in spec.iter().zip(&spec_slots).enumerate() {
            if at(&mine_slots, slot).is_some() {
                continue;
            }
            let add = match (lists.get(&slot.0), at(&base_slots, slot).map(|i| &base[i])) {
                (Some(take), _) => *take,
                (None, None) => true,
                // The user removed it: it stays removed, unless the spec changed it.
                (None, Some(b)) => {
                    !(items.same)(s, b) && {
                        let part = format!("{}: removed by you, changed in the specification", slot_label(slot, s));
                        self.conflict(&format!("{}/removed", slot_key(slot)), &part, String::new(), (items.show)(s))
                    }
                }
            };
            if add {
                let before = (0..si).rev().find_map(|j| out.iter().position(|(i, _)| *i == Some(j)));
                out.insert(before.map_or(0, |i| i + 1), (Some(si), s.clone()));
            }
        }
        out.into_iter().map(|(_, t)| t).collect()
    }

    /// Variables, matched by name: a value the user set is kept, a new variable is added.
    /// `removable` says whether one the spec no longer has may go.
    pub fn variables(
        &mut self,
        sides: (&[Variable], &[Variable], &[Variable]),
        removable: &dyn Fn(&Variable) -> bool,
    ) -> Vec<Variable> {
        let items = Items {
            id: "variable",
            label: "Variable",
            key: &|v: &Variable| v.name.clone(),
            name: &|v: &Variable| format!("@{}", v.name),
            same: &|a: &Variable, b: &Variable| a.value == b.value,
            like: &|a: &Variable, b: &Variable| a.value == b.value,
            show: &|v: &Variable| v.value.clone(),
            removable,
        };
        self.list(&items, sides, &|m, key, label, (b, mine, s)| Variable {
            name: mine.name.clone(),
            value: m.pick(key, label, (&b.value, &mine.value, &s.value), String::clone),
        })
    }

    /// The query section or the headers section: its switch and its items.
    fn section(&mut self, headers: bool, (base, mine, spec): (&KvSection, &KvSection, &KvSection)) -> KvSection {
        let (id, label, section) = match headers {
            true => ("header", "Header", "Headers"),
            false => ("query", "Query parameter", "Query parameters"),
        };
        let items = Items {
            id,
            label,
            // Header names don't tell their case apart, query parameters do.
            key: &|kv: &KeyValue| if headers { kv.name.to_ascii_lowercase() } else { kv.name.clone() },
            name: &|kv: &KeyValue| kv.name.clone(),
            same: &|a: &KeyValue, b: &KeyValue| (a.enabled, &a.value, a.equals) == (b.enabled, &b.value, b.equals),
            like: &|a: &KeyValue, b: &KeyValue| a.value == b.value,
            show: &|kv: &KeyValue| {
                let line =
                    if headers { format!("{}: {}", kv.name, kv.value) } else { format!("{}={}", kv.name, kv.value) };
                if kv.enabled {
                    line
                } else {
                    format!("{line} (off)")
                }
            },
            removable: &|_| true,
        };
        let enabled = self.pick(
            &format!("{id}/switch"),
            &format!("{section}: on or off"),
            (&base.enabled, &mine.enabled, &spec.enabled),
            on_off,
        );
        // A description is its name's (`# @param name: …`), read onto the first item of the
        // name: the items merge without it, and it merges by name.
        let described = |section: &KvSection, key: &str| -> String {
            let named = section.items.iter().filter(|kv| (items.key)(kv) == key);
            named.map(|kv| kv.description.as_str()).find(|d| !d.is_empty()).unwrap_or_default().to_string()
        };
        let bare = |section: &KvSection| -> Vec<KeyValue> {
            section.items.iter().map(|kv| KeyValue { description: String::new(), ..kv.clone() }).collect()
        };
        let mut merged = self.list(&items, (&bare(base), &bare(mine), &bare(spec)), &|m, key, label, (b, mine, s)| {
            let value = |kv: &KeyValue| (kv.value.clone(), kv.equals);
            let enabled = m.pick(
                &format!("{key}/switch"),
                &format!("{label}: on or off"),
                (&b.enabled, &mine.enabled, &s.enabled),
                on_off,
            );
            let (value, equals) = m.pick(
                &format!("{key}/value"),
                &format!("{label}: value"),
                (&value(b), &value(mine), &value(s)),
                |v| v.0.clone(),
            );
            KeyValue { enabled, name: mine.name.clone(), value, description: String::new(), equals }
        });
        let mut seen: Vec<String> = Vec::new();
        for kv in &mut merged {
            let key = (items.key)(kv);
            if seen.contains(&key) {
                continue;
            }
            kv.description = self.pick(
                &format!("{id}:{key}/description"),
                &format!("{label} `{}`: description", kv.name),
                (&described(base, &key), &described(mine, &key), &described(spec, &key)),
                String::clone,
            );
            seen.push(key);
        }
        KvSection { enabled, items: merged }
    }

    /// One request, merged: the user's request with the spec's changes in it.
    pub fn request(&mut self, base: &Request, mine: &Request, spec: &Request) -> Request {
        let mut out = mine.clone();
        out.name = self.pick("name", "Name", (&base.name, &mine.name, &spec.name), String::clone);
        out.comments = self.lines("description", "Description", (&base.comments, &mine.comments, &spec.comments));

        let directives = Items {
            id: "directive",
            label: "Directive",
            key: &directive_key,
            name: &|d: &Directive| format!("# @{}", d.name),
            same: &|a: &Directive, b: &Directive| a.value == b.value,
            like: &|a: &Directive, b: &Directive| a.value == b.value,
            show: &|d: &Directive| d.value.clone(),
            removable: &|_| true,
        };
        out.directives =
            self.list(
                &directives,
                (&base.directives, &mine.directives, &spec.directives),
                &|m, key, label, (b, mine, s)| Directive {
                    name: mine.name.clone(),
                    value: m.pick(key, label, (&b.value, &mine.value, &s.value), String::clone),
                },
            );
        out.variables = self.variables((&base.variables, &mine.variables, &spec.variables), &|_| true);

        let script = |text: &Option<String>| text.clone().unwrap_or_default();
        let merged = self.text(
            "pre-request-script",
            "Pre-request script",
            (&script(&base.pre_script), &script(&mine.pre_script), &script(&spec.pre_script)),
        );
        if merged != trimmed(&script(&mine.pre_script)) {
            out.pre_script = (!merged.is_empty()).then_some(merged);
        }

        // The request line takes the spec's change unless the user edited it.
        let line = |r: &Request| (r.method.clone(), r.url.clone(), r.http_version.clone());
        (out.method, out.url, out.http_version) =
            self.pick("request-line", "Request line", (&line(base), &line(mine), &line(spec)), |(method, url, _)| {
                format!("{method} {url}")
            });

        out.query = self.section(false, (&base.query, &mine.query, &spec.query));
        out.headers = self.section(true, (&base.headers, &mine.headers, &spec.headers));

        out.auth.enabled = self.pick(
            "auth/switch",
            "Authorization: on or off",
            (&base.auth.enabled, &mine.auth.enabled, &spec.auth.enabled),
            on_off,
        );
        let credentials = |r: &Request| Auth { enabled: true, ..r.auth.clone() };
        out.auth = Auth {
            enabled: out.auth.enabled,
            ..self.pick(
                "auth",
                "Authorization",
                (&credentials(base), &credentials(mine), &credentials(spec)),
                show_auth,
            )
        };

        out.body.enabled = self.pick(
            "body/switch",
            "Body: on or off",
            (&base.body.enabled, &mine.body.enabled, &spec.body.enabled),
            on_off,
        );
        let merged = self.text("body", "Body", (&base.body.text, &mine.body.text, &spec.body.text));
        if merged != trimmed(&mine.body.text) {
            out.body.mode = if merged == trimmed(&spec.body.text) {
                spec.body.mode
            } else {
                let content_type = out.headers.items.iter().find(|h| h.name.eq_ignore_ascii_case("content-type"));
                parser::detect_body_mode(content_type.map(|h| h.value.as_str()), &merged)
            };
            out.body.text = merged;
        }

        out.extra_lines =
            self.pick("lines", "Other lines", (&base.extra_lines, &mine.extra_lines, &spec.extra_lines), |lines| {
                lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>().join("\n")
            });

        let merged = self.text(
            "response-handler",
            "Response handler",
            (&script(&base.response_handler), &script(&mine.response_handler), &script(&spec.response_handler)),
        );
        if merged != trimmed(&script(&mine.response_handler)) {
            out.response_handler = (!merged.is_empty()).then_some(merged);
        }
        out
    }
}

/// What a directive matches by: its name, and for a `@param` / `@header` line that
/// documents no item, or a `@prompt`, what it is about.
fn directive_key(d: &Directive) -> String {
    let name = d.name.to_ascii_lowercase();
    match name.as_str() {
        "param" | "header" => format!("{name} {}", d.value.split(':').next().unwrap_or_default().trim()),
        "prompt" => format!("{name} {}", d.value.split_whitespace().next().unwrap_or_default()),
        _ => name,
    }
}

fn show_auth(auth: &Auth) -> String {
    match auth.kind {
        AuthKind::None => String::new(),
        AuthKind::Basic => auth.raw.clone().unwrap_or_else(|| format!("Basic {} {}", auth.username, auth.password)),
        AuthKind::Bearer => auth.raw.clone().unwrap_or_else(|| format!("Bearer {}", auth.token)),
        AuthKind::ApiKey => format!("{}: {}", auth.key_name, auth.key_value),
    }
}

/// Whether two requests are the same request, wherever they stand and however they are written.
pub(super) fn same_model(a: &Request, b: &Request) -> bool {
    let bare = |r: &Request| Request { leading: String::new(), raw: None, ..r.clone() };
    bare(a) == bare(b)
}
