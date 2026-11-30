//! The little of Markdown the reader needs: fenced code blocks, so that a
//! heading or a table inside one is left alone, and level-two headings.

/// Tracks whether a line sits inside a fenced code block.
#[derive(Debug, Default)]
pub(crate) struct Fences {
    open: Option<(u8, usize)>,
}

/// Strips up to three spaces of indentation, as Markdown allows before a
/// heading or a fence.
fn unindent(line: &str) -> Option<&str> {
    let spaces = line.bytes().take_while(|&b| b == b' ').count();
    (spaces <= 3).then(|| line.get(spaces..).unwrap_or_default())
}

/// The fence a line opens or closes: its character and length.
fn fence(line: &str) -> Option<(u8, usize)> {
    let text = unindent(line)?;
    let first = *text.as_bytes().first()?;
    if first != b'`' && first != b'~' {
        return None;
    }
    let len = text.bytes().take_while(|&b| b == first).count();
    (len >= 3).then_some((first, len))
}

impl Fences {
    /// Reads the next line, and says whether it is ordinary text outside any
    /// fence. Fence lines themselves and lines inside a fence are not.
    pub(crate) fn outside(&mut self, line: &str) -> bool {
        match (self.open, fence(line)) {
            (Some((c, n)), Some((d, m))) if c == d && m >= n => {
                let rest = unindent(line).and_then(|t| t.get(m..)).unwrap_or_default();
                if rest.trim().is_empty() {
                    self.open = None;
                }
                false
            }
            (Some(_), _) => false,
            (None, Some(open)) => {
                self.open = Some(open);
                false
            }
            (None, None) => true,
        }
    }
}

/// The text of a level-two ATX heading, when the line is one.
pub(crate) fn level_two_heading(line: &str) -> Option<&str> {
    let text = unindent(line)?;
    let rest = text.strip_prefix("##")?;
    if rest.is_empty() {
        return Some("");
    }
    if !rest.starts_with([' ', '\t']) {
        return None;
    }
    Some(rest.trim())
}

/// The text of a level-one ATX heading, when the line is one.
pub(crate) fn level_one_heading(line: &str) -> Option<&str> {
    let text = unindent(line)?;
    let rest = text.strip_prefix('#')?;
    rest.starts_with([' ', '\t']).then(|| rest.trim())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headings_have_their_level() {
        assert_eq!(level_two_heading("## 22:15 — x"), Some("22:15 — x"));
        assert_eq!(level_two_heading("   ## x"), Some("x"));
        assert_eq!(level_two_heading("##"), Some(""));
        assert_eq!(level_two_heading("### x"), None);
        assert_eq!(level_two_heading("##x"), None);
        assert_eq!(level_two_heading("    ## x"), None);
        assert_eq!(level_one_heading("# Title"), Some("Title"));
        assert_eq!(level_one_heading("## Title"), None);
    }

    #[test]
    fn fences_hide_their_content() {
        let mut fences = Fences::default();
        let seen: Vec<bool> = [
            "a", "```md", "## x", "~~~", "```", "b", "~~~", "````", "~~~~", "c",
        ]
        .iter()
        .map(|line| fences.outside(line))
        .collect();
        assert_eq!(
            seen,
            [
                true, false, false, false, false, true, false, false, false, true
            ]
        );
    }
}
