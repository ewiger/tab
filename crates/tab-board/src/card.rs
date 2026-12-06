//! An issue card read as the Kanban convention writes it: the heading with
//! its number and title, the `**Column**:`, `**Opened**:` and `**Related**:`
//! lines under it, and the sections below. Nothing in it is required; what
//! is missing reads as none.

/// What the board shows of an issue card.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct IssueCard {
    /// The number in the heading, `0007` in `# 0007 — Start TabHub`.
    pub number: Option<String>,
    /// The `**Column**:` line.
    pub column: Option<String>,
    /// The `**Opened**:` line.
    pub opened: Option<String>,
    /// The Markdown links of the `**Related**:` line, as `(label, href)`.
    pub related: Vec<(String, String)>,
    /// The first paragraph of the *What* section, on one line.
    pub summary: Option<String>,
}

/// The longest summary the board carries, in characters. A card shows two
/// lines of it; the rest is in the card itself.
pub(crate) const SUMMARY_CHARS: usize = 280;

/// Reads an issue card. Never fails: a card in any other shape reads as
/// mostly empty.
pub(crate) fn parse(source: &str) -> IssueCard {
    let source = source.strip_prefix('\u{feff}').unwrap_or(source);
    let mut card = IssueCard::default();
    let lines: Vec<&str> = source.lines().collect();

    // The header: from the title to the first section.
    let mut field: Option<(String, String)> = None;
    let mut fields: Vec<(String, String)> = Vec::new();
    let mut body_start = lines.len();
    for (i, raw) in lines.iter().enumerate() {
        let line = raw.trim_end();
        if line.starts_with("## ") {
            body_start = i;
            break;
        }
        if let Some(title) = line.strip_prefix("# ") {
            if card.number.is_none() {
                card.number = heading_number(title);
            }
            continue;
        }
        if let Some((name, value)) = field_line(line) {
            fields.extend(field.take());
            field = Some((name, value));
        } else if line.trim().is_empty() {
            fields.extend(field.take());
        } else if let Some((_, value)) = field.as_mut() {
            // A field's value may wrap onto the lines below it.
            value.push(' ');
            value.push_str(line.trim());
        }
    }
    fields.extend(field);

    for (name, value) in fields {
        match name.to_ascii_lowercase().as_str() {
            "column" => card.column = Some(value).filter(|v| !v.is_empty()),
            "opened" => card.opened = Some(value).filter(|v| !v.is_empty()),
            "related" => card.related = links(&value),
            _ => {}
        }
    }
    card.summary = summary(lines.get(body_start..).unwrap_or_default());
    card
}

/// `0007` in `0007 — Start TabHub`: the leading digits.
fn heading_number(title: &str) -> Option<String> {
    let digits: String = title
        .trim()
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    (!digits.is_empty()).then_some(digits)
}

/// `**Name**: value`, as `("Name", "value")`.
fn field_line(line: &str) -> Option<(String, String)> {
    let rest = line.strip_prefix("**")?;
    let (name, rest) = rest.split_once("**")?;
    let value = rest.strip_prefix(':')?;
    if name.is_empty() || name.contains('*') {
        return None;
    }
    Some((name.trim().to_owned(), value.trim().to_owned()))
}

/// The inline Markdown links `[label](href)` in `text`, in order.
pub(crate) fn links(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(open) = rest.find('[') {
        let after = &rest[open + 1..];
        let Some(close) = after.find("](") else { break };
        let label = &after[..close];
        let target = &after[close + 2..];
        let Some(end) = target.find(')') else { break };
        if !label.contains('[') {
            out.push((label.trim().to_owned(), target[..end].trim().to_owned()));
        }
        rest = &target[end + 1..];
    }
    out
}

/// The first paragraph under `## What`, joined onto one line and cut to
/// [`SUMMARY_CHARS`].
fn summary(body: &[&str]) -> Option<String> {
    let mut in_what = false;
    let mut paragraph: Vec<&str> = Vec::new();
    for raw in body {
        let line = raw.trim();
        if let Some(heading) = line.strip_prefix("## ") {
            if in_what {
                break;
            }
            in_what = heading.trim().eq_ignore_ascii_case("what");
            continue;
        }
        if !in_what {
            continue;
        }
        if line.is_empty() {
            if paragraph.is_empty() {
                continue;
            }
            break;
        }
        paragraph.push(line);
    }
    if paragraph.is_empty() {
        return None;
    }
    let joined = paragraph.join(" ");
    if joined.chars().count() <= SUMMARY_CHARS {
        return Some(joined);
    }
    let cut: String = joined.chars().take(SUMMARY_CHARS - 1).collect();
    Some(format!("{}…", cut.trim_end()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const CARD: &str = "\
# 0008 — Tab as the hive's bus

**Column**: done
**Opened**: 2026-12-06
**Related**: [TAB-0008](../../proposals/TAB-0008/index.hmd),
[TAB-0003](../../proposals/TAB-0003/index.hmd)

## What

The first attempt at a hive failed
in part because of side channels.

A second paragraph.

## Done when

- something
";

    #[test]
    fn reads_the_header_and_the_summary() {
        let card = parse(CARD);
        assert_eq!(card.number.as_deref(), Some("0008"));
        assert_eq!(card.column.as_deref(), Some("done"));
        assert_eq!(card.opened.as_deref(), Some("2026-12-06"));
        assert_eq!(
            card.related,
            vec![
                (
                    "TAB-0008".to_owned(),
                    "../../proposals/TAB-0008/index.hmd".to_owned()
                ),
                (
                    "TAB-0003".to_owned(),
                    "../../proposals/TAB-0003/index.hmd".to_owned()
                ),
            ]
        );
        assert_eq!(
            card.summary.as_deref(),
            Some("The first attempt at a hive failed in part because of side channels.")
        );
    }

    #[test]
    fn a_card_in_another_shape_reads_as_empty() {
        let card = parse("Just some text.\n");
        assert_eq!(card, IssueCard::default());
    }

    #[test]
    fn a_long_summary_is_cut() {
        let long = format!("# 0001 — x\n\n## What\n\n{}\n", "word ".repeat(200));
        let summary = parse(&long).summary.unwrap();
        assert!(summary.chars().count() <= SUMMARY_CHARS);
        assert!(summary.ends_with('…'));
    }

    #[test]
    fn a_column_line_that_is_empty_reads_as_none() {
        let card = parse("# 0001 — x\n\n**Column**:\n");
        assert_eq!(card.column, None);
    }
}
