//! Reading the fixture discussions from disk.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use tab::discussion::{
    DiagnosticKind, Discussion, DiscussionId, FeedbackKind, Layout, Line, ParticipantKind, compare,
    list_discussions, load_discussion, read_plan, read_summary, waiting_on,
};

type TestResult = Result<(), Box<dyn std::error::Error>>;

fn vault() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/discussions")
}

fn fixture(name: &str) -> PathBuf {
    vault().join("discussion").join(name)
}

fn short_ids(discussion: &Discussion) -> Vec<String> {
    let prefix = format!("{}/", discussion.id);
    discussion
        .events
        .iter()
        .map(|e| e.id.as_str().trim_start_matches(&prefix).to_owned())
        .collect()
}

fn diagnostics(discussion: &Discussion) -> Vec<(DiagnosticKind, Option<&str>, Option<usize>)> {
    discussion
        .diagnostics
        .iter()
        .map(|d| (d.kind, d.path.as_deref(), d.line))
        .collect()
}

/// A scratch copy of a fixture, removed when dropped.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str, test: &str) -> Result<Self, Box<dyn std::error::Error>> {
        let root =
            std::env::temp_dir().join(format!("tab-discussion-{}-{test}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let folder = root.join(name);
        fs::create_dir_all(&folder)?;
        Ok(Self(folder))
    }

    fn copy_of(name: &str, test: &str) -> Result<Self, Box<dyn std::error::Error>> {
        let scratch = Self::new(name, test)?;
        copy_dir(&fixture(name), &scratch.0)?;
        Ok(scratch)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        if let Some(root) = self.0.parent() {
            let _ = fs::remove_dir_all(root);
        }
    }
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.path().is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

fn append(path: &Path, text: &str) -> std::io::Result<()> {
    fs::OpenOptions::new()
        .append(true)
        .open(path)?
        .write_all(text.as_bytes())
}

#[test]
fn the_current_layout_reads_into_roster_and_events() -> TestResult {
    let discussion = load_discussion(&fixture("2026-11-29-ui-shell-01"))?;
    assert_eq!(discussion.layout, Layout::Current);
    assert_eq!(discussion.title.as_deref(), Some("UI shell"));
    assert!(
        discussion.diagnostics.is_empty(),
        "{:?}",
        discussion.diagnostics
    );

    let roster: Vec<(&str, ParticipantKind, Option<&str>)> = discussion
        .roster
        .iter()
        .map(|p| (p.name.as_str(), p.kind, p.session.as_deref()))
        .collect();
    assert_eq!(
        roster,
        [
            ("Alice", ParticipantKind::Agent, Some("tab-c2")),
            ("Bob", ParticipantKind::Agent, Some("tab-f0")),
            ("Carol", ParticipantKind::Agent, Some("tab-a7")),
            ("Jo", ParticipantKind::Human, None),
        ]
    );

    assert_eq!(
        short_ids(&discussion),
        [
            "alice/1", "bob/1", "carol/1", "jo/1", "alice/2", "jo/2", "bob/2", "jo/3", "carol/2",
            "carol/3", "alice/3", "jo/4", "jo/5", "alice/4",
        ]
    );

    let last = discussion.events.last().ok_or("events")?;
    assert_eq!(last.at.to_string(), "2026-11-30T00:05");
    assert_eq!(last.subject, "wrap-up");
    Ok(())
}

#[test]
fn re_lines_resolve_when_exactly_one_entry_matches() -> TestResult {
    let discussion = load_discussion(&fixture("2026-11-29-ui-shell-01"))?;
    let re: Vec<(String, Option<String>)> = discussion
        .events
        .iter()
        .filter(|e| e.re_text.is_some())
        .map(|e| {
            let short = |id: &str| id.trim_start_matches("2026-11-29-ui-shell-01/").to_owned();
            (
                short(e.id.as_str()),
                e.re.as_ref().map(|r| short(r.as_str())),
            )
        })
        .collect();
    let expect = |id: &str, re: Option<&str>| (id.to_owned(), re.map(str::to_owned));
    assert_eq!(
        re,
        [
            expect("bob/1", Some("alice/1")),
            expect("carol/1", Some("alice/1")),
            expect("alice/2", Some("jo/1")),
            expect("jo/2", Some("alice/2")),
            // Carol has two entries at 22:50.
            expect("jo/3", None),
            expect("alice/3", Some("bob/2")),
            expect("jo/4", Some("alice/3")),
            // Bob wrote nothing at 21:00.
            expect("jo/5", None),
        ]
    );
    Ok(())
}

#[test]
fn the_human_line_is_the_feedback_and_carries_the_kinds() -> TestResult {
    let discussion = load_discussion(&fixture("2026-11-29-ui-shell-01"))?;
    let human: Vec<(&str, Option<FeedbackKind>)> = discussion
        .line(Line::Human)
        .map(|e| (e.source.path.as_str(), e.kind))
        .collect();
    assert_eq!(
        human,
        [
            ("feedback/jo.hmd", Some(FeedbackKind::Question)),
            ("feedback/jo.hmd", Some(FeedbackKind::Decision)),
            ("feedback/jo.hmd", Some(FeedbackKind::Correction)),
            ("feedback/jo.hmd", Some(FeedbackKind::Approval)),
            ("feedback/jo.hmd", Some(FeedbackKind::Note)),
        ]
    );
    assert!(discussion.line(Line::Agent).all(|e| e.kind.is_none()));
    Ok(())
}

#[test]
fn events_serialize_to_the_specified_shape() -> TestResult {
    let discussion = load_discussion(&fixture("2026-11-29-ui-shell-01"))?;
    let decision = discussion
        .line(Line::Human)
        .find(|e| e.kind == Some(FeedbackKind::Decision))
        .ok_or("a decision")?;
    let json = serde_json::to_value(decision)?;
    assert_eq!(
        json,
        serde_json::json!({
            "id": "2026-11-29-ui-shell-01/jo/2",
            "discussion": "2026-11-29-ui-shell-01",
            "line": "human",
            "author": "jo",
            "ordinal": 2,
            "at": "2026-11-29T22:40",
            "subject": "keep the menu flat",
            "to": ["Alice"],
            "re": "2026-11-29-ui-shell-01/alice/2",
            "re_text": "Alice 22:31",
            "kind": "decision",
            "body": "Keep the main menu to one level. Boards and teams come later.",
            "source": { "path": "feedback/jo.hmd", "first_line": 10, "last_line": 16 },
        })
    );
    let agent = serde_json::to_value(discussion.events.first().ok_or("an event")?)?;
    assert_eq!(agent.get("kind"), Some(&serde_json::Value::Null));
    assert_eq!(agent.get("re"), Some(&serde_json::Value::Null));

    let back: Discussion = serde_json::from_str(&serde_json::to_string(&discussion)?)?;
    assert_eq!(back, discussion);
    Ok(())
}

#[test]
fn the_older_layout_has_an_agent_line_only() -> TestResult {
    let discussion = load_discussion(&fixture("2026-10-02-release-plan-01"))?;
    assert_eq!(discussion.layout, Layout::Legacy);
    assert!(
        discussion.diagnostics.is_empty(),
        "{:?}",
        discussion.diagnostics
    );
    let roster: Vec<(&str, ParticipantKind)> = discussion
        .roster
        .iter()
        .map(|p| (p.name.as_str(), p.kind))
        .collect();
    assert_eq!(
        roster,
        [
            ("Alice", ParticipantKind::Agent),
            ("Bob", ParticipantKind::Agent)
        ]
    );
    assert_eq!(short_ids(&discussion), ["alice/1", "bob/1"]);
    let bob = discussion.events.get(1).ok_or("bob's entry")?;
    assert_eq!(bob.source.path, "bob.md");
    assert_eq!(
        bob.re.as_ref().map(|r| r.as_str()),
        Some("2026-10-02-release-plan-01/alice/1")
    );
    assert_eq!(discussion.line(Line::Human).count(), 0);
    Ok(())
}

#[test]
fn malformed_entries_are_reported_not_turned_into_events() -> TestResult {
    let discussion = load_discussion(&fixture("2026-11-28-malformed-01"))?;
    assert_eq!(
        diagnostics(&discussion),
        [
            (DiagnosticKind::MalformedHeading, Some("dave.hmd"), Some(3)),
            (DiagnosticKind::MissingTo, Some("dave.hmd"), Some(5)),
            (DiagnosticKind::KindOnAgentLine, Some("dave.hmd"), Some(12)),
            (DiagnosticKind::MalformedHeading, Some("dave.hmd"), Some(16)),
            (DiagnosticKind::MalformedHeading, Some("dave.hmd"), Some(20)),
            (
                DiagnosticKind::UnknownKind,
                Some("feedback/jo.hmd"),
                Some(6)
            ),
        ]
    );
    assert_eq!(short_ids(&discussion), ["dave/1", "dave/2", "jo/1"]);
    let decide = discussion.events.get(1).ok_or("dave/2")?;
    assert_eq!(decide.kind, None);
    assert_eq!(
        decide.body,
        "Agents cannot decide.\n\n## Afterthought\n\nThis stays in the 09:30 entry.\n\n## 9:45 - hyphen and one digit\n\nSo does this."
    );
    assert_eq!(decide.source.last_line, 22);
    Ok(())
}

#[test]
fn a_discussion_without_a_folder_note_is_reported() -> TestResult {
    let discussion = load_discussion(&fixture("2026-11-27-no-note-01"))?;
    assert_eq!(
        diagnostics(&discussion),
        [(DiagnosticKind::MissingFolderNote, None, None)]
    );
    assert_eq!(short_ids(&discussion), ["frank/1"]);
    Ok(())
}

#[test]
fn a_folder_with_another_name_is_not_a_discussion() {
    assert!(load_discussion(&fixture("notes")).is_err());
}

#[test]
fn a_file_over_the_bound_is_reported_and_not_read() -> TestResult {
    let scratch = Scratch::new("2026-11-29-big-01", "big")?;
    fs::write(
        scratch.0.join("index.hmd"),
        "# Big\n\n| Name | Kind | Role | Session |\n| --- | --- | --- | --- |\n| **Big** | agent | x | `b` |\n| **Edge** | agent | x | `e` |\n",
    )?;
    let entry = "## 10:00 \u{2014} x\n\n**To:** all\n\n";
    let mut at_bound = entry.to_owned();
    at_bound.push_str(&"x".repeat(8_388_608 - entry.len()));
    fs::write(scratch.0.join("edge.hmd"), &at_bound)?;
    at_bound.push('x');
    fs::write(scratch.0.join("big.hmd"), &at_bound)?;

    let discussion = load_discussion(&scratch.0)?;
    assert_eq!(
        diagnostics(&discussion),
        [(DiagnosticKind::FileTooLarge, Some("big.hmd"), None)]
    );
    assert_eq!(short_ids(&discussion), ["edge/1"]);
    let big = discussion
        .files
        .iter()
        .find(|f| f.path == "big.hmd")
        .ok_or("big.hmd")?;
    assert_eq!((big.read, big.bytes, big.entries), (false, 8_388_609, 0));
    Ok(())
}

#[test]
fn a_file_appended_to_yields_only_the_new_events() -> TestResult {
    let scratch = Scratch::copy_of("2026-11-29-ui-shell-01", "append")?;
    let before = load_discussion(&scratch.0)?;
    append(
        &scratch.0.join("bob.hmd"),
        "\n## 23:30 \u{2014} tests\n\n**To:** Alice\n\nThe tests pass.\n",
    )?;
    let after = load_discussion(&scratch.0)?;
    let change = compare(&before, &after);
    let new: Vec<&str> = change.new_events.iter().map(|e| e.id.as_str()).collect();
    assert_eq!(new, ["2026-11-29-ui-shell-01/bob/3"]);
    assert!(change.diagnostics.is_empty(), "{:?}", change.diagnostics);
    assert!(change.re_changed.is_empty());
    assert!(compare(&after, &after) == Default::default());
    Ok(())
}

#[test]
fn a_late_entry_can_make_an_earlier_re_resolve() -> TestResult {
    let scratch = Scratch::copy_of("2026-11-29-ui-shell-01", "late-re")?;
    let before = load_discussion(&scratch.0)?;
    // Times in one file may go backwards: Bob writes up 21:00 late.
    append(
        &scratch.0.join("bob.hmd"),
        "\n## 21:00 \u{2014} written up late\n\n**To:** all\n",
    )?;
    let after = load_discussion(&scratch.0)?;
    let change = compare(&before, &after);
    assert_eq!(change.new_events.len(), 1);
    let changed: Vec<(&str, Option<&str>)> = change
        .re_changed
        .iter()
        .map(|e| (e.id.as_str(), e.re.as_ref().map(|r| r.as_str())))
        .collect();
    assert_eq!(
        changed,
        [(
            "2026-11-29-ui-shell-01/jo/5",
            Some("2026-11-29-ui-shell-01/bob/3")
        )]
    );
    Ok(())
}

#[test]
fn rewrites_and_shrinking_are_reported() -> TestResult {
    let scratch = Scratch::copy_of("2026-11-29-ui-shell-01", "rewrite")?;
    let before = load_discussion(&scratch.0)?;

    let alice = scratch.0.join("alice.hmd");
    let text = fs::read_to_string(&alice)?;
    fs::write(&alice, text.replace("Done for the night.", "Done."))?;
    let bob = scratch.0.join("bob.hmd");
    let text = fs::read_to_string(&bob)?;
    let cut = text.find("## 22:45").ok_or("bob's second entry")?;
    fs::write(&bob, text.get(..cut).unwrap_or_default())?;
    fs::remove_file(scratch.0.join("carol.hmd"))?;

    let after = load_discussion(&scratch.0)?;
    let change = compare(&before, &after);
    let mut found: Vec<(DiagnosticKind, Option<&str>, Option<&str>)> = change
        .diagnostics
        .iter()
        .map(|d| {
            (
                d.kind,
                d.path.as_deref(),
                d.event
                    .as_ref()
                    .map(|e| e.as_str().trim_start_matches("2026-11-29-ui-shell-01/")),
            )
        })
        .collect();
    found.sort_by_key(|(kind, path, event)| (format!("{kind:?}"), *path, *event));
    assert_eq!(
        found,
        [
            (DiagnosticKind::EntryRemoved, Some("bob.hmd"), Some("bob/2")),
            (
                DiagnosticKind::EntryRemoved,
                Some("carol.hmd"),
                Some("carol/1")
            ),
            (
                DiagnosticKind::EntryRemoved,
                Some("carol.hmd"),
                Some("carol/2")
            ),
            (
                DiagnosticKind::EntryRemoved,
                Some("carol.hmd"),
                Some("carol/3")
            ),
            (
                DiagnosticKind::EntryRewritten,
                Some("alice.hmd"),
                Some("alice/4")
            ),
            (DiagnosticKind::FileShrank, Some("alice.hmd"), None),
            (DiagnosticKind::FileShrank, Some("bob.hmd"), None),
            (DiagnosticKind::FileShrank, Some("carol.hmd"), None),
        ]
    );
    assert!(change.new_events.is_empty());
    Ok(())
}

#[test]
fn the_summary_and_the_plan_are_raw_documents() -> TestResult {
    let summary = read_summary(&fixture("2026-11-29-ui-shell-01"))?.ok_or("a summary")?;
    assert!(summary.starts_with("# Summary\n\n## Current state\n"));
    let plan = read_plan(&fixture("2026-11-29-ui-shell-01"))?.ok_or("a plan")?;
    assert!(plan.contains("- [ ] the fixtures"));

    let legacy = read_summary(&fixture("2026-10-02-release-plan-01"))?;
    assert!(legacy.is_some_and(|s| s.contains("Bob holds the linter.")));
    assert_eq!(read_plan(&fixture("2026-10-02-release-plan-01"))?, None);
    Ok(())
}

#[test]
fn a_vault_lists_its_discussions_newest_first() -> TestResult {
    let ids: Vec<String> = list_discussions(&vault())?
        .iter()
        .map(|id| id.to_string())
        .collect();
    assert_eq!(
        ids,
        [
            "2026-11-29-ui-shell-01",
            "2026-11-28-malformed-01",
            "2026-11-27-no-note-01",
            "2026-10-02-release-plan-01",
        ]
    );
    let empty = Scratch::new("vault", "no-discussions")?;
    assert!(list_discussions(&empty.0)?.is_empty());
    Ok(())
}

#[test]
fn a_discussion_is_a_collaboration_session() -> TestResult {
    let id = DiscussionId::parse("2026-11-29-ui-shell-01")?;
    assert_eq!(id.session_id().as_str(), "2026-11-29-ui-shell-01");
    Ok(())
}

#[test]
fn the_summaries_waiting_lists_are_read() -> TestResult {
    let summary = read_summary(&fixture("2026-11-29-ui-shell-01"))?.ok_or("no summary")?;
    assert_eq!(waiting_on(&summary), ["Jo: the menu depth."]);
    let older = read_summary(&fixture("2026-10-02-release-plan-01"))?.ok_or("no summary")?;
    assert!(waiting_on(&older).is_empty());
    Ok(())
}
