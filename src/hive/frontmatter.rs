//! A card's frontmatter, read as a YAML mapping, and the few ways Hive reads
//! a value out of it. Frontmatter that does not parse, or is not a mapping,
//! reads as none.

use serde_yaml_ng::{Mapping, Value};

/// The line that opens and closes frontmatter.
const FENCE: &str = "---";

/// A card split into its frontmatter and its body.
#[derive(Debug, Clone, Default)]
pub(crate) struct Card<'a> {
    pub front: Option<Mapping>,
    pub body: &'a str,
}

impl Card<'_> {
    /// The mapping under `key` in the frontmatter, when it is one.
    pub fn mapping(&self, key: &str) -> Option<&Mapping> {
        self.front.as_ref()?.get(key)?.as_mapping()
    }

    /// The value under `key` in the frontmatter.
    pub fn value(&self, key: &str) -> Option<&Value> {
        self.front.as_ref()?.get(key)
    }
}

fn is_fence(line: &str) -> bool {
    line.trim_end_matches(['\r', '\n']) == FENCE
}

/// Splits a card's text. The fence must be the card's first line, after an
/// optional byte-order mark, and must close with another `---` line;
/// anything else is a card with no frontmatter.
pub(crate) fn split(text: &str) -> Card<'_> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let none = Card {
        front: None,
        body: text,
    };
    let mut lines = text.split_inclusive('\n');
    let Some(first) = lines.next() else {
        return none;
    };
    if !is_fence(first) {
        return none;
    }
    let start = first.len();
    let mut offset = start;
    for line in lines {
        if is_fence(line) {
            let yaml = text.get(start..offset).unwrap_or_default();
            let body = text.get(offset + line.len()..).unwrap_or_default();
            let front = match serde_yaml_ng::from_str::<Value>(yaml) {
                Ok(Value::Mapping(mapping)) => Some(mapping),
                _ => None,
            };
            return Card { front, body };
        }
        offset += line.len();
    }
    none
}

/// A scalar as text, trimmed; `None` for anything else or an empty text.
pub(crate) fn text(value: Option<&Value>) -> Option<String> {
    let text = match value? {
        Value::String(s) => s.trim().to_owned(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Tagged(tagged) => return text(Some(&tagged.value)),
        Value::Null | Value::Sequence(_) | Value::Mapping(_) => return None,
    };
    (!text.is_empty()).then_some(text)
}

/// A list of scalars as texts; a single scalar reads as a list of one.
pub(crate) fn texts(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Sequence(items)) => items.iter().filter_map(|v| text(Some(v))).collect(),
        other => text(other).into_iter().collect(),
    }
}

/// A non-negative whole number, written as a number or as digits.
pub(crate) fn number(value: Option<&Value>) -> Option<u32> {
    match value? {
        Value::Number(n) => n.as_u64().and_then(|n| u32::try_from(n).ok()),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

/// Whether a text says yes: it starts with `yes`, ignoring case.
pub(crate) fn says_yes(text: &str) -> bool {
    text.trim()
        .get(..3)
        .is_some_and(|head| head.eq_ignore_ascii_case("yes"))
}

/// Whether a value says yes: `true`, or a text that starts with `yes`.
pub(crate) fn yes(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Bool(b)) => *b,
        other => text(other).is_some_and(|t| says_yes(&t) || t.eq_ignore_ascii_case("true")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frontmatter_is_the_mapping_between_two_fences() {
        let card = split("---\ngenome:\n    name: x\n---\n\n# X\n");
        assert_eq!(
            text(card.mapping("genome").and_then(|g| g.get("name"))).as_deref(),
            Some("x")
        );
        assert_eq!(card.body, "\n# X\n");
    }

    #[test]
    fn an_unclosed_or_broken_block_is_no_frontmatter() {
        assert!(split("---\na: 1\n").front.is_none());
        assert!(split("---\n: : [\n---\nbody").front.is_none());
        assert!(split("---\n- a\n---\nbody").front.is_none());
        assert!(split("# no frontmatter").front.is_none());
    }

    #[test]
    fn yes_reads_booleans_and_texts() {
        assert!(yes(Some(&Value::Bool(true))));
        assert!(yes(Some(&Value::String("Yes, now".into()))));
        assert!(!yes(Some(&Value::String("no, later".into()))));
        assert!(!yes(None));
    }
}
