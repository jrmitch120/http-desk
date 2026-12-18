//! A line by line three-way merge (diff3) of text parts: a body, a description, a
//! script. Each side is diffed against the base; changes that touch different lines of
//! the base both land, and changes to the same lines (or insertions at the same place)
//! that differ are a conflict there.
//!
//! A line's trailing comma is no change of its own: the spec adding a field after the
//! last one of a JSON object, which puts a comma on that line, doesn't overlap the user
//! changing that field's value. The merged line takes its text from the side that
//! changed the text, and its comma from the side that changed the comma.

/// A run of the merged lines.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Chunk {
    Clean(Vec<String>),
    Conflict { mine: Vec<String>, spec: Vec<String> },
}

/// One side's change: base lines `start..end` replaced by `lines`.
#[derive(Debug, Clone)]
struct Hunk {
    start: usize,
    end: usize,
    lines: Vec<String>,
    mine: bool,
}

/// One side compared with the base.
struct Side<'a> {
    lines: &'a [String],
    /// For each base line, the side's line it is (the same but for its comma), if any.
    matched: Vec<Option<usize>>,
    hunks: Vec<Hunk>,
}

fn text(line: &str) -> &str {
    let line = line.trim_end();
    line.strip_suffix(',').unwrap_or(line)
}

fn has_comma(line: &str) -> bool {
    line.trim_end().ends_with(',')
}

fn with_comma(line: &str, comma: bool) -> String {
    match (has_comma(line), comma) {
        (false, true) => format!("{},", line.trim_end()),
        (true, false) => text(line).to_string(),
        _ => line.to_string(),
    }
}

fn side<'a>(base: &[String], lines: &'a [String], mine: bool) -> Side<'a> {
    // Longest common subsequence of the lines, by their text.
    let (n, m) = (base.len(), lines.len());
    let mut lcs = vec![vec![0usize; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            lcs[i][j] = if text(&base[i]) == text(&lines[j]) {
                lcs[i + 1][j + 1] + 1
            } else {
                lcs[i + 1][j].max(lcs[i][j + 1])
            };
        }
    }
    let mut matched = vec![None; n];
    let mut hunks = Vec::new();
    let (mut i, mut j) = (0, 0);
    let (mut from_i, mut from_j) = (0, 0);
    let close = |hunks: &mut Vec<Hunk>, (fi, fj): (usize, usize), (i, j): (usize, usize)| {
        if i - fi == j - fj {
            // Lines rewritten one for one are each a change of their own, so the other
            // side's change to the next line doesn't overlap.
            hunks.extend((fi..i).zip(fj..j).map(|(b, l)| Hunk {
                start: b,
                end: b + 1,
                lines: vec![lines[l].clone()],
                mine,
            }));
        } else {
            hunks.push(Hunk { start: fi, end: i, lines: lines[fj..j].to_vec(), mine });
        }
    };
    while i < n && j < m {
        if text(&base[i]) == text(&lines[j]) {
            close(&mut hunks, (from_i, from_j), (i, j));
            matched[i] = Some(j);
            i += 1;
            j += 1;
            (from_i, from_j) = (i, j);
        } else if lcs[i + 1][j] >= lcs[i][j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    close(&mut hunks, (from_i, from_j), (n, m));
    Side { lines, matched, hunks }
}

/// Whether two changes (one from each side) touch the same lines of the base, or insert
/// at the same place.
fn overlap(a: &Hunk, b: &Hunk) -> bool {
    (a.start < b.end && b.start < a.end) || (a.start == a.end && b.start == b.end && a.start == b.start)
}

/// A base line neither side changed the text of: the comma of whichever side changed it.
fn stable(base: &[String], mine: &Side, spec: &Side, i: usize) -> String {
    let m = &mine.lines[mine.matched[i].expect("a stable line is matched")];
    let s = &spec.lines[spec.matched[i].expect("a stable line is matched")];
    if m != &base[i] {
        m.clone()
    } else {
        s.clone()
    }
}

/// What one side has over base lines `start..end`, its changes there included.
fn over(side: &Side, hunks: &[&Hunk], (start, end): (usize, usize)) -> Vec<String> {
    let mut out = Vec::new();
    let mut at = start;
    for h in hunks {
        out.extend((at..h.start).map(|i| side.lines[side.matched[i].unwrap()].clone()));
        out.extend(h.lines.iter().cloned());
        at = h.end;
    }
    out.extend((at..end).map(|i| side.lines[side.matched[i].unwrap()].clone()));
    out
}

pub(super) fn merge(base: &[String], mine: &[String], spec: &[String]) -> Vec<Chunk> {
    let (mine, spec) = (side(base, mine, true), side(base, spec, false));
    let mut hunks: Vec<&Hunk> = mine.hunks.iter().chain(&spec.hunks).collect();
    hunks.sort_by_key(|h| (h.start, h.end, !h.mine));

    // Changes that overlap, directly or through another, are merged together.
    let mut clusters: Vec<Vec<&Hunk>> = Vec::new();
    for h in hunks {
        match clusters.last_mut() {
            Some(cluster) if cluster.iter().any(|c| c.mine != h.mine && overlap(c, h)) => cluster.push(h),
            _ => clusters.push(vec![h]),
        }
    }

    let mut chunks = Vec::new();
    let mut clean = Vec::new();
    let mut at = 0;
    for cluster in clusters {
        let start = cluster.iter().map(|h| h.start).min().unwrap();
        let end = cluster.iter().map(|h| h.end).max().unwrap();
        clean.extend((at..start).map(|i| stable(base, &mine, &spec, i)));
        at = end;
        let (ours, theirs): (Vec<&Hunk>, Vec<&Hunk>) = cluster.iter().partition(|h| h.mine);
        match (ours.is_empty(), theirs.is_empty()) {
            // One side changed these lines: its lines, with the other side's commas where
            // it changed only those.
            (false, true) | (true, false) => {
                let (changed, other) = if theirs.is_empty() { (&ours, &spec) } else { (&theirs, &mine) };
                let h = changed[0];
                if h.lines.len() == h.end - h.start {
                    clean.extend(h.lines.iter().enumerate().map(|(k, line)| {
                        let i = h.start + k;
                        let o = &other.lines[other.matched[i].unwrap()];
                        if has_comma(o) != has_comma(&base[i]) {
                            with_comma(line, has_comma(o))
                        } else {
                            line.clone()
                        }
                    }));
                } else {
                    clean.extend(h.lines.iter().cloned());
                }
            }
            _ => {
                let m = over(&mine, &ours, (start, end));
                let s = over(&spec, &theirs, (start, end));
                if m == s {
                    clean.extend(m);
                } else {
                    chunks.push(Chunk::Clean(std::mem::take(&mut clean)));
                    chunks.push(Chunk::Conflict { mine: m, spec: s });
                }
            }
        }
    }
    clean.extend((at..base.len()).map(|i| stable(base, &mine, &spec, i)));
    chunks.push(Chunk::Clean(clean));
    chunks.retain(|c| !matches!(c, Chunk::Clean(lines) if lines.is_empty()));
    chunks
}
