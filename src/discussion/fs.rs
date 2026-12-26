//! The filesystem loader: gathers a discussion folder's files for the pure
//! reader, lists a vault's discussions, and reads the summary and the plan.

use std::fmt;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use crate::discussion::MAX_FILE_BYTES;
use crate::discussion::event::Line;
use crate::discussion::id::{DiscussionId, InvalidDiscussionName, ParticipantName};
use crate::discussion::reader::{
    Content, Discussion, DiscussionFiles, Layout, ParticipantFile, SourceFile, read_discussion,
};

/// The folder under a vault that holds its discussions.
pub const DISCUSSIONS_DIR: &str = "discussion";

/// The folder under a discussion that holds people's files.
pub const FEEDBACK_DIR: &str = "feedback";

/// What can go wrong reading from the filesystem.
#[derive(Debug)]
pub enum Error {
    Io {
        path: PathBuf,
        source: io::Error,
    },
    /// The folder's name is not a discussion name.
    InvalidName(InvalidDiscussionName),
    /// A document over the size bound.
    TooLarge {
        path: PathBuf,
        bytes: u64,
    },
    /// A document that is not UTF-8 text.
    NotUtf8 {
        path: PathBuf,
    },
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io { path, source } => write!(f, "{}: {source}", path.display()),
            Self::InvalidName(invalid) => invalid.fmt(f),
            Self::TooLarge { path, bytes } => write!(
                f,
                "{}: {bytes} bytes is over the bound of {MAX_FILE_BYTES} bytes",
                path.display()
            ),
            Self::NotUtf8 { path } => write!(f, "{}: not UTF-8 text", path.display()),
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io { source, .. } => Some(source),
            Self::InvalidName(invalid) => Some(invalid),
            Self::TooLarge { .. } | Self::NotUtf8 { .. } => None,
        }
    }
}

fn io_error(path: &Path) -> impl FnOnce(io::Error) -> Error + '_ {
    move |source| Error::Io {
        path: path.to_owned(),
        source,
    }
}

/// Reads a file within the size bound. A file over it is not read.
fn read_bounded(path: &Path) -> Result<Content, Error> {
    let bytes = fs::metadata(path).map_err(io_error(path))?.len();
    if bytes > MAX_FILE_BYTES {
        return Ok(Content::TooLarge { bytes });
    }
    let mut data = Vec::new();
    File::open(path)
        .map_err(io_error(path))?
        .take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(io_error(path))?;
    let bytes = u64::try_from(data.len()).unwrap_or(u64::MAX);
    if bytes > MAX_FILE_BYTES {
        // The file grew past the bound between the two looks.
        return Ok(Content::TooLarge { bytes });
    }
    Ok(match String::from_utf8(data) {
        Ok(text) => Content::Text(text),
        Err(_) => Content::NotUtf8 { bytes },
    })
}

/// The regular files directly in a folder, by name, sorted. Hidden files
/// and names that are not UTF-8 are left out.
fn files_in(folder: &Path) -> Result<Vec<String>, Error> {
    let mut names = Vec::new();
    for entry in fs::read_dir(folder).map_err(io_error(folder))? {
        let entry = entry.map_err(io_error(folder))?;
        let path = entry.path();
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.starts_with('.') || !path.is_file() {
            continue;
        }
        names.push(name);
    }
    names.sort();
    Ok(names)
}

/// The participant files of one line in a folder: files with the
/// extension, except the reserved names.
fn participants_in(
    folder: &Path,
    prefix: &str,
    extension: &str,
    reserved: &[&str],
    line: Line,
) -> Result<Vec<ParticipantFile>, Error> {
    let mut out = Vec::new();
    for name in files_in(folder)? {
        let Some(stem) = name.strip_suffix(extension) else {
            continue;
        };
        if stem.is_empty() || reserved.iter().any(|r| r.eq_ignore_ascii_case(stem)) {
            continue;
        }
        out.push(ParticipantFile {
            line,
            author: ParticipantName::new(stem),
            file: SourceFile {
                path: format!("{prefix}{name}"),
                content: read_bounded(&folder.join(&name))?,
            },
        });
    }
    Ok(out)
}

/// Gathers a discussion folder's files. A folder with `index.hmd` is in the
/// current layout; one with only `README.md` is in the older layout, read
/// with no human line.
pub fn load_files(folder: &Path) -> Result<DiscussionFiles, Error> {
    let name = folder
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    let id = DiscussionId::parse(name).map_err(Error::InvalidName)?;

    let index = folder.join("index.hmd");
    let readme = folder.join("README.md");
    let (layout, note) = if index.is_file() {
        (Layout::Current, Some(("index.hmd", index)))
    } else if readme.is_file() {
        (Layout::Legacy, Some(("README.md", readme)))
    } else {
        // Without a folder note, the folder is still read as current; the
        // reader reports the missing note.
        if !folder.is_dir() {
            return Err(Error::Io {
                path: folder.to_owned(),
                source: io::Error::from(io::ErrorKind::NotFound),
            });
        }
        (Layout::Current, None)
    };
    let folder_note = match note {
        Some((path, full)) => Some(SourceFile {
            path: path.to_owned(),
            content: read_bounded(&full)?,
        }),
        None => None,
    };

    let mut participants = Vec::new();
    match layout {
        Layout::Current => {
            participants.extend(participants_in(
                folder,
                "",
                ".hmd",
                &["index", "summary", "plan"],
                Line::Agent,
            )?);
            let feedback = folder.join(FEEDBACK_DIR);
            if feedback.is_dir() {
                participants.extend(participants_in(
                    &feedback,
                    "feedback/",
                    ".hmd",
                    &[],
                    Line::Human,
                )?);
            }
        }
        Layout::Legacy => participants.extend(participants_in(
            folder,
            "",
            ".md",
            &["readme", "summary", "plan"],
            Line::Agent,
        )?),
    }

    Ok(DiscussionFiles {
        id,
        layout,
        folder_note,
        participants,
    })
}

/// Reads a discussion folder.
pub fn load_discussion(folder: &Path) -> Result<Discussion, Error> {
    load_files(folder).map(read_discussion)
}

/// The folder of a discussion in a vault.
pub fn discussion_folder(vault: &Path, id: &DiscussionId) -> PathBuf {
    vault.join(DISCUSSIONS_DIR).join(id.as_str())
}

/// The discussions in a vault: the folders under `discussion/` whose names
/// follow the pattern, newest first. Within one date, by slug, then by
/// counter, highest first. A vault without `discussion/` has none.
pub fn list_discussions(vault: &Path) -> Result<Vec<DiscussionId>, Error> {
    let dir = vault.join(DISCUSSIONS_DIR);
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(io_error(&dir)(e)),
    };
    let mut out = Vec::new();
    for entry in entries {
        let entry = entry.map_err(io_error(&dir))?;
        if !entry.path().is_dir() {
            continue;
        }
        if let Some(id) = entry
            .file_name()
            .to_str()
            .and_then(|n| DiscussionId::parse(n).ok())
        {
            out.push(id);
        }
    }
    out.sort_by(|a, b| {
        b.date()
            .cmp(&a.date())
            .then_with(|| a.slug().cmp(b.slug()))
            .then(b.counter().cmp(&a.counter()))
    });
    Ok(out)
}

/// The two documents the orchestrator keeps.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Document {
    Summary,
    Plan,
}

impl Document {
    fn stem(self) -> &'static str {
        match self {
            Self::Summary => "summary",
            Self::Plan => "plan",
        }
    }
}

/// Reads a discussion's summary or plan as raw text: `<stem>.hmd`, or in
/// the older layout `<stem>.md`. None when the discussion has none.
pub fn read_document(folder: &Path, document: Document) -> Result<Option<String>, Error> {
    for extension in ["hmd", "md"] {
        let path = folder.join(format!("{}.{extension}", document.stem()));
        if !path.is_file() {
            continue;
        }
        return match read_bounded(&path)? {
            Content::Text(text) => Ok(Some(text)),
            Content::TooLarge { bytes } => Err(Error::TooLarge { path, bytes }),
            Content::NotUtf8 { .. } => Err(Error::NotUtf8 { path }),
        };
    }
    Ok(None)
}

/// Reads `summary.hmd` as raw text.
pub fn read_summary(folder: &Path) -> Result<Option<String>, Error> {
    read_document(folder, Document::Summary)
}

/// Reads `plan.hmd` as raw text.
pub fn read_plan(folder: &Path) -> Result<Option<String>, Error> {
    read_document(folder, Document::Plan)
}
