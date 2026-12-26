//! A card's display title.
//!
//! The title is for showing a card in a list, not for resolving it, so it is
//! read here: the frontmatter's top-level `title` key, else the first level-one
//! ATX heading outside a fenced code block, else none.

/// The title of the card whose text is `text`, if it states one.
pub(crate) fn title(text: &str) -> Option<String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = text.lines();
    let mut body_lines: Vec<&str> = Vec::new();

    if lines.clone().next().map(str::trim_end) == Some("---") {
        lines.next();
        let mut in_frontmatter = true;
        for line in lines.by_ref() {
            let trimmed = line.trim_end();
            if trimmed == "---" || trimmed == "..." {
                in_frontmatter = false;
                break;
            }
            if let Some(value) = line.strip_prefix("title:") {
                let value = unquote(value.trim());
                if !value.is_empty() {
                    return Some(value.to_owned());
                }
            }
        }
        if in_frontmatter {
            // No closing fence: the text was never frontmatter.
            body_lines = text.lines().collect();
        }
    }
    if body_lines.is_empty() {
        body_lines = lines.collect();
    }

    let mut fence: Option<&str> = None;
    for line in body_lines {
        let trimmed = line.trim_start();
        if let Some(open) = fence {
            if trimmed.starts_with(open) {
                fence = None;
            }
            continue;
        }
        if trimmed.starts_with("```") {
            fence = Some("```");
            continue;
        }
        if trimmed.starts_with("~~~") {
            fence = Some("~~~");
            continue;
        }
        let indent = line.len() - trimmed.len();
        if indent <= 3
            && let Some(heading) = trimmed.strip_prefix("# ")
        {
            let heading = heading.trim().trim_end_matches('#').trim_end();
            if !heading.is_empty() {
                return Some(heading.to_owned());
            }
        }
    }
    None
}

/// A YAML scalar without its surrounding quotes.
fn unquote(value: &str) -> &str {
    for quote in ['"', '\''] {
        if let Some(inner) = value
            .strip_prefix(quote)
            .and_then(|rest| rest.strip_suffix(quote))
        {
            return inner;
        }
    }
    value
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn the_frontmatter_title_wins() {
        assert_eq!(
            title("---\ntitle: \"Front\"\n---\n# Heading\n").as_deref(),
            Some("Front")
        );
    }

    #[test]
    fn the_first_heading_is_the_title_otherwise() {
        assert_eq!(
            title("---\ntags: [a]\n---\ntext\n# Heading #\n").as_deref(),
            Some("Heading")
        );
        assert_eq!(title("# Plain\n").as_deref(), Some("Plain"));
    }

    #[test]
    fn a_heading_in_a_code_block_is_not_a_title() {
        assert_eq!(title("```\n# no\n```\n## two\n"), None);
        assert_eq!(title("```\n# no\n```\n# yes\n").as_deref(), Some("yes"));
    }

    #[test]
    fn an_unclosed_frontmatter_is_body() {
        assert_eq!(title("---\n# Body\n").as_deref(), Some("Body"));
    }
}
