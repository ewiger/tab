//! What Tab reads of an issue card beside its frontmatter, which `hql` reads:
//! the number in its heading, the first paragraph of its *What*, and where
//! its *Related* section is. And the one edit Tab makes to a card: the
//! `column` and the `priority` of its frontmatter.

use std::ops::RangeInclusive;

use serde_yaml_ng::{Mapping, Value};

/// The longest summary the board carries, in characters. A card shows two
/// lines of it; the rest is in the card itself.
pub(crate) const SUMMARY_CHARS: usize = 280;

/// What the board shows of an issue card's body.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Body {
    /// The number in the heading, `0007` in `# 0007 — Start TabHub`.
    pub number: Option<String>,
    /// The first paragraph of the *What* section, on one line.
    pub summary: Option<String>,
    /// The lines of the *Related* section, from 1.
    pub related: Option<RangeInclusive<usize>>,
}

/// Reads a card's body. Never fails: a card in any other shape reads as
/// mostly empty.
pub(crate) fn parse(source: &str) -> Body {
    let lines: Vec<&str> = source.lines().collect();
    let start = frontmatter(&lines).map_or(0, |end| end + 1);
    let body = lines.get(start..).unwrap_or_default();
    Body {
        number: body
            .iter()
            .find_map(|l| l.strip_prefix("# "))
            .and_then(leading_digits),
        summary: section(body, "What").and_then(|(at, len)| summary(body.get(at..at + len)?)),
        related: section(body, "Related").map(|(at, len)| start + at + 1..=start + at + len),
    }
}

/// The index of the line that closes the frontmatter, when there is one.
fn frontmatter(lines: &[&str]) -> Option<usize> {
    (lines.first()?.trim_end() == "---")
        .then(|| lines.iter().skip(1).position(|l| l.trim_end() == "---"))
        .flatten()
        .map(|at| at + 1)
}

/// Where the text under `## {name}` starts, and how many lines it has.
fn section(body: &[&str], name: &str) -> Option<(usize, usize)> {
    let heading = body.iter().position(|l| {
        l.strip_prefix("## ")
            .is_some_and(|h| h.trim().eq_ignore_ascii_case(name))
    })?;
    let start = heading + 1;
    let rest = body.get(start..)?;
    let len = rest
        .iter()
        .position(|l| l.starts_with("## "))
        .unwrap_or(rest.len());
    Some((start, len))
}

/// `0007` in `0007 — Start TabHub`, or in `0007-start-tabhub.hmd`.
pub(crate) fn leading_digits(text: &str) -> Option<String> {
    let digits: String = text
        .trim()
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    (!digits.is_empty()).then_some(digits)
}

/// A title without its number: `Start TabHub` for `0007 — Start TabHub`.
pub(crate) fn plain_title(title: &str) -> &str {
    let rest = title.trim_start_matches(|c: char| c.is_ascii_digit());
    let bare = rest.trim_start_matches([' ', '—', '–', '-', ':']);
    if rest.len() == title.len() || bare.is_empty() {
        title
    } else {
        bare
    }
}

/// The first paragraph, joined onto one line and cut to [`SUMMARY_CHARS`].
fn summary(lines: &[&str]) -> Option<String> {
    let joined = lines
        .iter()
        .map(|l| l.trim())
        .skip_while(|l| l.is_empty())
        .take_while(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if joined.is_empty() {
        return None;
    }
    if joined.chars().count() <= SUMMARY_CHARS {
        return Some(joined);
    }
    let cut: String = joined.chars().take(SUMMARY_CHARS - 1).collect();
    Some(format!("{}…", cut.trim_end()))
}

/// The card's source with `column` and `priority` in its frontmatter set, or
/// `priority` taken out for none, and every other byte as it was. `None` when
/// the frontmatter is not laid out so that the two can be changed alone.
pub(crate) fn with_place(source: &str, column: &str, priority: Option<u64>) -> Option<String> {
    let mut expected = fields(source)?;
    expected.insert("column".into(), column.into());
    match priority {
        Some(p) => expected.insert("priority".into(), p.into()),
        None => expected.shift_remove("priority"),
    };

    let mut lines: Vec<String> = source.split_inclusive('\n').map(str::to_owned).collect();
    set(&mut lines, "column", Some(column), "type")?;
    let number = priority.map(|p| p.to_string());
    set(&mut lines, "priority", number.as_deref(), "column")?;
    let out = lines.concat();
    // The proof that nothing else changed its meaning.
    (fields(&out)? == expected).then_some(out)
}

/// The frontmatter as the mapping it is.
fn fields(source: &str) -> Option<Mapping> {
    let lines: Vec<&str> = source.lines().collect();
    let end = frontmatter(&lines)?;
    match serde_yaml_ng::from_str(&lines.get(1..end)?.join("\n")).ok()? {
        Value::Mapping(fields) => Some(fields),
        _ => None,
    }
}

/// Sets a top-level key of the frontmatter to a plain value, or removes it. A
/// key that is not there is added under `after`, or first.
fn set(lines: &mut Vec<String>, key: &str, value: Option<&str>, after: &str) -> Option<()> {
    let end = {
        let view: Vec<&str> = lines.iter().map(String::as_str).collect();
        frontmatter(&view)?
    };
    let find = |lines: &[String], key: &str| {
        lines
            .iter()
            .take(end)
            .position(|l| l.strip_prefix(key).is_some_and(|r| r.starts_with(':')))
    };
    match (find(lines, key), value) {
        (Some(at), Some(value)) => {
            let line = lines.get_mut(at)?;
            // What follows the value stays: a comment, and the line's end.
            let text = line.trim_end().len();
            let tail = line.find(" #").map_or(text, |c| {
                line.get(..c).map_or(text, |before| before.trim_end().len())
            });
            *line = format!("{key}: {value}{}", line.get(tail..)?);
        }
        (Some(at), None) => {
            lines.remove(at);
        }
        (None, Some(value)) => {
            let eol = if lines.first()?.ends_with("\r\n") {
                "\r\n"
            } else {
                "\n"
            };
            let at = find(lines, after).map_or(1, |at| at + 1);
            lines.insert(at, format!("{key}: {value}{eol}"));
        }
        (None, None) => {}
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const CARD: &str = "\
---
type: TabKanbanCard
column: todo   # where it is
priority: 2
opened: 2026-12-06
estimate: large
---
# 0008 — Tab as the hive's bus

## What

The first attempt at a hive failed
in part because of side channels.

A second paragraph, about column: todo.

## Related

- [[/proposals/TAB-0008/index|TAB-0008]]

## Later
";

    #[test]
    fn reads_the_body() {
        let body = parse(CARD);
        assert_eq!(body.number.as_deref(), Some("0008"));
        assert_eq!(
            body.summary.as_deref(),
            Some("The first attempt at a hive failed in part because of side channels.")
        );
        let lines: Vec<&str> = CARD.lines().collect();
        let related = body.related.unwrap();
        assert!(
            lines[related.start() - 1..*related.end()]
                .contains(&"- [[/proposals/TAB-0008/index|TAB-0008]]")
        );
        assert!(!lines[related.start() - 1..*related.end()].contains(&"## Later"));
    }

    #[test]
    fn a_card_in_another_shape_reads_as_empty() {
        assert_eq!(parse("Just some text.\n"), Body::default());
        assert_eq!(parse(""), Body::default());
    }

    #[test]
    fn a_long_summary_is_cut() {
        let long = format!("# 0001 — x\n\n## What\n\n{}\n", "word ".repeat(200));
        let summary = parse(&long).summary.unwrap();
        assert!(summary.chars().count() <= SUMMARY_CHARS);
        assert!(summary.ends_with('…'));
    }

    #[test]
    fn the_place_changes_and_nothing_else() {
        assert_eq!(
            with_place(CARD, "doing", Some(5)).unwrap(),
            CARD.replace("column: todo   #", "column: doing   #")
                .replace("priority: 2", "priority: 5")
        );
        assert_eq!(
            with_place(CARD, "done", None).unwrap(),
            CARD.replace("column: todo   #", "column: done   #")
                .replace("priority: 2\n", "")
        );
    }

    #[test]
    fn a_field_that_is_missing_is_added() {
        assert_eq!(
            with_place(
                "---\r\ntype: TabKanbanCard\r\n---\r\n# x\r\n",
                "todo",
                Some(1)
            )
            .unwrap(),
            "---\r\ntype: TabKanbanCard\r\ncolumn: todo\r\npriority: 1\r\n---\r\n# x\r\n"
        );
    }

    #[test]
    fn a_layout_that_cannot_be_edited_alone_is_refused() {
        for source in [
            "# no frontmatter\n",
            "---\n{type: TabKanbanCard, column: todo}\n---\n",
            "---\ntype: TabKanbanCard\ncolumn:\n  - todo\n---\n",
            "---\ntype: TabKanbanCard\n\"column\": todo\n---\n",
        ] {
            assert_eq!(with_place(source, "doing", Some(1)), None, "{source}");
        }
    }

    #[test]
    fn a_title_loses_its_number() {
        assert_eq!(plain_title("0007 — Start TabHub"), "Start TabHub");
        assert_eq!(plain_title("Start TabHub"), "Start TabHub");
        assert_eq!(plain_title("0007"), "0007");
    }
}
