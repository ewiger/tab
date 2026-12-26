//! The summary's *Waiting on* list: what the orchestrator says is waiting
//! on a person, in the *Current state* section of `summary.hmd`.
//!
//! The list is a heading named *Waiting on*, at any level, or a line that
//! says `**Waiting on:**`, followed by a Markdown list. Each top-level item
//! is one entry; its continuation lines join it. The list ends at the next
//! heading. When the summary has a *Current state* section, only that
//! section is searched.

use crate::discussion::markdown::Fences;

/// An ATX heading's level and text, when the line is one.
fn heading(line: &str) -> Option<(usize, &str)> {
    let spaces = line.bytes().take_while(|&b| b == b' ').count();
    if spaces > 3 {
        return None;
    }
    let text = line.get(spaces..)?;
    let level = text.bytes().take_while(|&b| b == b'#').count();
    if level == 0 || level > 6 {
        return None;
    }
    let rest = text.get(level..)?;
    if !rest.is_empty() && !rest.starts_with([' ', '\t']) {
        return None;
    }
    Some((level, rest.trim().trim_end_matches('#').trim()))
}

/// A heading or label text without emphasis and a trailing colon, lowercase.
fn label(text: &str) -> String {
    text.trim()
        .trim_matches(|c| matches!(c, '*' | '_'))
        .trim()
        .trim_end_matches(':')
        .trim()
        .trim_matches(|c| matches!(c, '*' | '_'))
        .trim()
        .to_lowercase()
}

/// The text of a list item, when the line starts one at the top level.
fn list_item(line: &str) -> Option<&str> {
    let spaces = line.bytes().take_while(|&b| b == b' ').count();
    if spaces > 3 {
        return None;
    }
    let text = line.get(spaces..)?;
    for marker in ["- ", "* ", "+ "] {
        if let Some(rest) = text.strip_prefix(marker) {
            return Some(rest.trim());
        }
    }
    if matches!(text, "-" | "*" | "+") {
        return Some("");
    }
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    if (1..=9).contains(&digits) {
        let rest = text.get(digits..)?;
        for marker in [". ", ") "] {
            if let Some(rest) = rest.strip_prefix(marker) {
                return Some(rest.trim());
            }
        }
    }
    None
}

/// An item that says there is nothing waiting.
fn says_nothing(item: &str) -> bool {
    let text = item.trim().trim_end_matches('.').trim().to_lowercase();
    matches!(
        text.as_str(),
        "" | "-" | "\u{2014}" | "\u{2013}" | "none" | "nothing" | "nobody" | "n/a"
    )
}

/// The lines of the *Current state* section, or every line when there is
/// none. Lines inside code fences are blanked, so nothing in them counts.
fn current_state(text: &str) -> Vec<&str> {
    let mut fences = Fences::default();
    let lines: Vec<&str> = text
        .lines()
        .map(|line| if fences.outside(line) { line } else { "" })
        .collect();
    let start = lines
        .iter()
        .position(|l| heading(l).is_some_and(|(_, t)| label(t) == "current state"));
    let Some(start) = start else {
        return lines;
    };
    let level = heading(lines.get(start).copied().unwrap_or_default()).map_or(1, |(n, _)| n);
    lines
        .iter()
        .skip(start + 1)
        .take_while(|l| heading(l).is_none_or(|(n, _)| n > level))
        .copied()
        .collect()
}

/// The items of the summary's *Waiting on* list, in order. Items that only
/// say there is nothing ("none", "—") are left out.
pub fn waiting_on(summary: &str) -> Vec<String> {
    let lines = current_state(summary);
    let start = lines.iter().position(|l| match heading(l) {
        Some((_, text)) => label(text) == "waiting on",
        None => {
            let text = l.trim();
            text.starts_with("**") && label(text) == "waiting on"
        }
    });
    let Some(start) = start else {
        return Vec::new();
    };
    let mut items: Vec<String> = Vec::new();
    let mut in_item = false;
    for line in lines.iter().skip(start + 1) {
        if heading(line).is_some() {
            break;
        }
        if let Some(text) = list_item(line) {
            items.push(text.to_owned());
            in_item = true;
        } else if line.trim().is_empty() {
            // A blank line may separate items; a paragraph after it ends the
            // item it follows.
            continue;
        } else if in_item && line.starts_with([' ', '\t']) {
            if let Some(last) = items.last_mut() {
                last.push(' ');
                last.push_str(line.trim());
            }
        } else if items.is_empty() {
            // Text between the label and the list, such as "Nothing yet."
            continue;
        } else {
            break;
        }
    }
    items.retain(|item| !says_nothing(item));
    items
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_heading_in_the_current_state() {
        let text = "# Summary\n\n## Current state\n\nBob holds the parser.\n\n\
                    ### Waiting on\n\n- Jo: the menu depth.\n- Jo: whether to\n  ship it.\n\n\
                    ## Log\n\n### Waiting on\n\n- not this\n";
        assert_eq!(
            waiting_on(text),
            ["Jo: the menu depth.", "Jo: whether to ship it."]
        );
    }

    #[test]
    fn a_bold_label_and_numbered_items() {
        let text =
            "## Current state\n\n**Waiting on:**\n\n1. the name\n2) the port\n\nLater text.\n";
        assert_eq!(waiting_on(text), ["the name", "the port"]);
    }

    #[test]
    fn nothing_waiting() {
        assert!(waiting_on("## Current state\n\n### Waiting on\n\nNothing yet.\n").is_empty());
        assert!(waiting_on("## Current state\n\n### Waiting on\n\n- none\n").is_empty());
        assert!(waiting_on("# Summary\n\nNo list here.\n").is_empty());
        assert!(waiting_on("```\n### Waiting on\n- x\n```\n").is_empty());
    }

    #[test]
    fn without_a_current_state_the_whole_summary_is_searched() {
        assert_eq!(waiting_on("# S\n\n## Waiting on\n\n* x\n"), ["x"]);
    }
}
