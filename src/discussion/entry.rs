//! Reading one participant's file into its entries. Pure over the text.

use crate::discussion::diagnostic::{Diagnostic, DiagnosticKind};
use crate::discussion::event::{Event, FeedbackKind, Line, SourceRange};
use crate::discussion::id::{DiscussionId, EventId, ParticipantName};
use crate::discussion::markdown::{Fences, level_two_heading};
use crate::discussion::time::{Date, LocalDateTime, Time};

/// What a participant file is, apart from its text: whose it is, on which
/// line, and where it sits.
#[derive(Debug, Clone, Copy)]
pub struct FileContext<'a> {
    pub discussion: &'a DiscussionId,
    pub line: Line,
    pub author: &'a ParticipantName,
    /// The file, relative to the discussion folder.
    pub path: &'a str,
}

/// The entries of one file, as events in the file's order, with what broke
/// the protocol. `re` is left unresolved: it needs the whole discussion.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ParsedFile {
    /// The text before the first entry, trimmed.
    pub preamble: String,
    pub events: Vec<Event>,
    pub diagnostics: Vec<Diagnostic>,
}

/// A parsed entry heading.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Heading<'a> {
    pub date: Option<Date>,
    pub time: Time,
    pub subject: &'a str,
}

/// Parses the text of a level-two heading: `HH:MM — subject` or
/// `YYYY-MM-DD HH:MM — subject`, with an em dash and a subject that is not
/// empty.
pub(crate) fn parse_heading(text: &str) -> Option<Heading<'_>> {
    let mut rest = text.trim();
    let mut date = None;
    if let Some(d) = rest.get(..10).and_then(Date::parse) {
        let after = rest.get(10..)?;
        if !after.starts_with(char::is_whitespace) {
            return None;
        }
        date = Some(d);
        rest = after.trim_start();
    }
    let time = rest.get(..5).and_then(Time::parse)?;
    let after = rest.get(5..)?;
    if !after.starts_with(|c: char| c.is_whitespace() || c == '\u{2014}') {
        return None;
    }
    let subject = after.trim_start().strip_prefix('\u{2014}')?.trim();
    (!subject.is_empty()).then_some(Heading {
        date,
        time,
        subject,
    })
}

/// A header line, `**Key:** value`, with the key in lowercase.
fn header_line(line: &str) -> Option<(String, &str)> {
    let rest = line.trim().strip_prefix("**")?;
    let (key, value) = rest.split_once(":**")?;
    let key = key.trim().to_lowercase();
    matches!(key.as_str(), "to" | "re" | "kind").then(|| (key, value.trim()))
}

#[derive(Debug)]
struct Header<'a> {
    value: &'a str,
    line: usize,
}

#[derive(Debug)]
struct Builder<'a> {
    heading: Heading<'a>,
    first_line: usize,
    in_header: bool,
    to: Option<Header<'a>>,
    re: Option<Header<'a>>,
    kind: Option<Header<'a>>,
    last_header: usize,
    body: Vec<(usize, &'a str)>,
    duplicates: Vec<(usize, String)>,
}

impl<'a> Builder<'a> {
    fn new(heading: Heading<'a>, first_line: usize) -> Self {
        Self {
            heading,
            first_line,
            in_header: true,
            to: None,
            re: None,
            kind: None,
            last_header: first_line,
            body: Vec::new(),
            duplicates: Vec::new(),
        }
    }

    fn push(&mut self, number: usize, line: &'a str) {
        if self.in_header {
            if line.trim().is_empty() {
                return;
            }
            if let Some((key, value)) = header_line(line) {
                let slot = match key.as_str() {
                    "to" => &mut self.to,
                    "re" => &mut self.re,
                    _ => &mut self.kind,
                };
                if slot.is_some() {
                    self.duplicates.push((number, key));
                } else {
                    *slot = Some(Header {
                        value,
                        line: number,
                    });
                }
                self.last_header = number;
                return;
            }
            self.in_header = false;
        }
        self.body.push((number, line));
    }

    fn push_body(&mut self, number: usize, line: &'a str) {
        self.in_header = false;
        self.body.push((number, line));
    }

    fn finish(self, cx: &FileContext<'_>, ordinal: usize, out: &mut ParsedFile) {
        let id = EventId::new(cx.discussion, cx.author, ordinal);
        let report = |kind, line: usize, message: String| {
            Diagnostic::new(kind, message)
                .at_path(cx.path)
                .at_line(line)
                .for_event(&id)
        };

        for (line, key) in &self.duplicates {
            out.diagnostics.push(report(
                DiagnosticKind::DuplicateHeader,
                *line,
                format!("a second **{key}:** line in one entry; the first is kept"),
            ));
        }

        let to: Vec<ParticipantName> = self
            .to
            .as_ref()
            .map(|h| {
                h.value
                    .split(',')
                    .map(str::trim)
                    .filter(|name| !name.is_empty())
                    .map(ParticipantName::new)
                    .collect()
            })
            .unwrap_or_default();
        if to.is_empty() {
            out.diagnostics.push(report(
                DiagnosticKind::MissingTo,
                self.first_line,
                "an entry without a **To:** line".to_owned(),
            ));
        }

        let kind = match (cx.line, &self.kind) {
            (Line::Agent, None) => None,
            (Line::Agent, Some(h)) => {
                out.diagnostics.push(report(
                    DiagnosticKind::KindOnAgentLine,
                    h.line,
                    "**Kind:** on the agent line is ignored: an agent cannot make a decision"
                        .to_owned(),
                ));
                None
            }
            (Line::Human, None) => Some(FeedbackKind::Note),
            (Line::Human, Some(h)) => Some(FeedbackKind::parse(h.value).unwrap_or_else(|| {
                out.diagnostics.push(report(
                    DiagnosticKind::UnknownKind,
                    h.line,
                    format!("unknown kind {:?}, read as note", h.value),
                ));
                FeedbackKind::Note
            })),
        };

        let blank = |(_, line): &&(usize, &str)| line.trim().is_empty();
        let start = self.body.iter().position(|l| !blank(&l));
        let end = self.body.iter().rposition(|l| !blank(&l));
        let (body, last_body) = match (start, end) {
            (Some(s), Some(e)) => {
                let lines = self.body.get(s..=e).unwrap_or_default();
                let text: Vec<&str> = lines.iter().map(|(_, l)| *l).collect();
                (text.join("\n"), lines.last().map(|(n, _)| *n))
            }
            _ => (String::new(), None),
        };
        let last_line = last_body.unwrap_or(self.last_header).max(self.last_header);

        out.events.push(Event {
            id,
            discussion: cx.discussion.clone(),
            line: cx.line,
            author: cx.author.clone(),
            ordinal,
            at: LocalDateTime::new(
                self.heading.date.unwrap_or(cx.discussion.date()),
                self.heading.time,
            ),
            subject: self.heading.subject.to_owned(),
            to,
            re: None,
            re_text: self
                .re
                .map(|h| h.value.to_owned())
                .filter(|text| !text.is_empty()),
            kind,
            body,
            source: SourceRange {
                path: cx.path.to_owned(),
                first_line: self.first_line,
                last_line,
            },
        });
    }
}

/// Reads a participant file's text into its entries.
pub fn parse_entries(cx: &FileContext<'_>, text: &str) -> ParsedFile {
    let mut out = ParsedFile::default();
    let mut preamble: Vec<&str> = Vec::new();
    let mut current: Option<Builder<'_>> = None;
    let mut fences = Fences::default();
    let mut ordinal = 0;

    for (index, line) in text.lines().enumerate() {
        let number = index + 1;
        let heading = if fences.outside(line) {
            level_two_heading(line)
        } else {
            None
        };
        match heading.map(|h| (h, parse_heading(h))) {
            Some((_, Some(heading))) => {
                if let Some(done) = current.take() {
                    ordinal += 1;
                    done.finish(cx, ordinal, &mut out);
                }
                current = Some(Builder::new(heading, number));
            }
            Some((text, None)) => {
                out.diagnostics.push(
                    Diagnostic::new(
                        DiagnosticKind::MalformedHeading,
                        format!(
                            "a level-two heading not of the form \"HH:MM \u{2014} subject\": {text:?}; \
                             its text stays in the entry before it"
                        ),
                    )
                    .at_path(cx.path)
                    .at_line(number),
                );
                match current.as_mut() {
                    Some(entry) => entry.push_body(number, line),
                    None => preamble.push(line),
                }
            }
            None => match current.as_mut() {
                Some(entry) => entry.push(number, line),
                None => preamble.push(line),
            },
        }
    }
    if let Some(done) = current.take() {
        ordinal += 1;
        done.finish(cx, ordinal, &mut out);
    }
    out.preamble = preamble.join("\n").trim().to_owned();
    // Entry diagnostics are found when the entry ends; report in file order.
    out.diagnostics.sort_by_key(|d| d.line);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(parsed: &ParsedFile) -> Vec<(DiagnosticKind, Option<usize>)> {
        parsed
            .diagnostics
            .iter()
            .map(|d| (d.kind, d.line))
            .collect()
    }

    fn parse(line: Line, text: &str) -> Result<ParsedFile, Box<dyn std::error::Error>> {
        let discussion = DiscussionId::parse("2026-11-29-ui-shell-01")?;
        let author = ParticipantName::new("bob");
        let cx = FileContext {
            discussion: &discussion,
            line,
            author: &author,
            path: "bob.hmd",
        };
        Ok(parse_entries(&cx, text))
    }

    #[test]
    fn headings_with_and_without_a_date() {
        let plain = parse_heading("22:15 \u{2014} short subject");
        assert_eq!(
            plain,
            Some(Heading {
                date: None,
                time: Time::new(22, 15).unwrap_or_else(|| unreachable!()),
                subject: "short subject",
            })
        );
        let dated = parse_heading("2026-11-30 00:05 \u{2014} past midnight");
        assert_eq!(dated.and_then(|h| h.date), Date::new(2026, 11, 30));
        assert!(parse_heading("22:15\u{2014}tight").is_some());
        for bad in [
            "22:15 - hyphen",
            "22:15 \u{2013} en dash",
            "22:15 \u{2014}",
            "22:15",
            "Plan",
            "9:15 \u{2014} one digit",
            "25:00 \u{2014} no such hour",
            "2026-11-30 \u{2014} no time",
            "2026-11-3000:05 \u{2014} no space",
            "22:155 \u{2014} three digits",
        ] {
            assert!(parse_heading(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn entries_take_the_folder_date_unless_dated() -> Result<(), Box<dyn std::error::Error>> {
        let parsed = parse(
            Line::Agent,
            "# Bob\n\nSession tab-f0.\n\n## 22:15 \u{2014} first\n\n**To:** Alice, Jo\n**Re:** Alice 22:10\n\nBody one.\n\nMore.\n\n## 2026-11-30 00:05 \u{2014} second\n\n**To:** all\n\nBody two.\n",
        )?;
        assert_eq!(parsed.preamble, "# Bob\n\nSession tab-f0.");
        assert!(parsed.diagnostics.is_empty(), "{:?}", parsed.diagnostics);
        let [first, second] = parsed.events.as_slice() else {
            return Err("two events expected".into());
        };
        assert_eq!(first.id.as_str(), "2026-11-29-ui-shell-01/bob/1");
        assert_eq!(first.at.to_string(), "2026-11-29T22:15");
        assert_eq!(first.subject, "first");
        assert_eq!(
            first.to,
            [ParticipantName::new("Alice"), ParticipantName::new("Jo")]
        );
        assert_eq!(first.re_text.as_deref(), Some("Alice 22:10"));
        assert_eq!(first.kind, None);
        assert_eq!(first.body, "Body one.\n\nMore.");
        assert_eq!((first.source.first_line, first.source.last_line), (5, 12));
        assert_eq!(second.ordinal, 2);
        assert_eq!(second.at.to_string(), "2026-11-30T00:05");
        assert!(second.is_addressed_to("Carol"));
        assert_eq!(
            (second.source.first_line, second.source.last_line),
            (14, 18)
        );
        Ok(())
    }

    #[test]
    fn a_malformed_heading_stays_in_the_entry_before() -> Result<(), Box<dyn std::error::Error>> {
        let parsed = parse(
            Line::Agent,
            "## Notes\n\n## 22:15 \u{2014} first\n\n**To:** Alice\n\nBody.\n\n## Plan\n\nStep.\n",
        )?;
        assert_eq!(
            kinds(&parsed),
            [
                (DiagnosticKind::MalformedHeading, Some(1)),
                (DiagnosticKind::MalformedHeading, Some(9))
            ]
        );
        assert_eq!(parsed.preamble, "## Notes");
        let [only] = parsed.events.as_slice() else {
            return Err("one event expected".into());
        };
        assert_eq!(only.body, "Body.\n\n## Plan\n\nStep.");
        assert_eq!(only.source.last_line, 11);
        Ok(())
    }

    #[test]
    fn a_heading_in_a_fence_is_body() -> Result<(), Box<dyn std::error::Error>> {
        let parsed = parse(
            Line::Agent,
            "## 22:15 \u{2014} first\n\n**To:** Alice\n\n```markdown\n## 22:16 \u{2014} quoted\n```\n",
        )?;
        assert!(parsed.diagnostics.is_empty());
        assert_eq!(parsed.events.len(), 1);
        Ok(())
    }

    #[test]
    fn an_entry_without_to_is_reported() -> Result<(), Box<dyn std::error::Error>> {
        let parsed = parse(
            Line::Agent,
            "## 22:15 \u{2014} first\n\nNo header.\n\n## 22:16 \u{2014} second\n\n**To:**\n",
        )?;
        assert_eq!(
            kinds(&parsed),
            [
                (DiagnosticKind::MissingTo, Some(1)),
                (DiagnosticKind::MissingTo, Some(5))
            ]
        );
        assert!(parsed.events.iter().all(|e| e.to.is_empty()));
        let first = parsed.events.first().ok_or("an event")?;
        assert_eq!(first.body, "No header.");
        assert_eq!(
            parsed.diagnostics.first().and_then(|d| d.event.as_ref()),
            Some(&first.id)
        );
        Ok(())
    }

    #[test]
    fn kind_on_the_agent_line_is_ignored_and_reported() -> Result<(), Box<dyn std::error::Error>> {
        let text = "## 22:15 \u{2014} first\n\n**To:** Jo\n**Kind:** decision\n\nI decided.\n";
        let agent = parse(Line::Agent, text)?;
        assert_eq!(kinds(&agent), [(DiagnosticKind::KindOnAgentLine, Some(4))]);
        assert_eq!(agent.events.first().and_then(|e| e.kind), None);
        assert_eq!(
            agent.events.first().map(|e| e.body.as_str()),
            Some("I decided.")
        );

        let human = parse(Line::Human, text)?;
        assert!(human.diagnostics.is_empty());
        assert_eq!(
            human.events.first().and_then(|e| e.kind),
            Some(FeedbackKind::Decision)
        );
        Ok(())
    }

    #[test]
    fn human_kinds_default_to_note() -> Result<(), Box<dyn std::error::Error>> {
        let parsed = parse(
            Line::Human,
            "## 22:15 \u{2014} a\n\n**To:** Alice\n\nx\n\n## 22:16 \u{2014} b\n\n**To:** Alice\n**Kind:** verdict\n\ny\n\n## 22:17 \u{2014} c\n\n**To:** Alice\n**Kind:** Approval\n",
        )?;
        let got: Vec<Option<FeedbackKind>> = parsed.events.iter().map(|e| e.kind).collect();
        assert_eq!(
            got,
            [
                Some(FeedbackKind::Note),
                Some(FeedbackKind::Note),
                Some(FeedbackKind::Approval)
            ]
        );
        assert_eq!(kinds(&parsed), [(DiagnosticKind::UnknownKind, Some(10))]);
        Ok(())
    }

    #[test]
    fn a_second_header_line_is_reported() -> Result<(), Box<dyn std::error::Error>> {
        let parsed = parse(
            Line::Agent,
            "## 22:15 \u{2014} a\n\n**To:** Alice\n**To:** Jo\n\nx\n",
        )?;
        assert_eq!(kinds(&parsed), [(DiagnosticKind::DuplicateHeader, Some(4))]);
        assert_eq!(
            parsed.events.first().map(|e| e.to.clone()),
            Some(vec![ParticipantName::new("Alice")])
        );
        Ok(())
    }
}
