//! A trial of the `[voice]` settings of TAB-0012: reading them so that a wrong
//! value turns only voice off, saying which of them the model cannot follow,
//! and writing one key without touching the rest of the file.

use toml_edit::{DocumentMut, Item, Table, TableLike, Value, value};

/// What a local model can do through transcribe.cpp 0.6.0, as measured.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Model {
    pub name: &'static str,
    pub vocabulary: bool,
    /// Whether it writes while it listens. None of the four does.
    pub live: bool,
    /// The languages it can be told, or none when every one is listed elsewhere.
    pub languages: &'static [&'static str],
}

pub const MODELS: [Model; 4] = [
    Model {
        name: "qwen3-asr-1.7b",
        vocabulary: true,
        live: false,
        languages: &[
            "ar", "cs", "da", "de", "el", "en", "es", "fa", "fi", "fil", "fr", "hi", "hu", "id",
            "it", "ja", "ko", "mk", "ms", "nl", "pl", "pt", "ro", "ru", "sv", "th", "tr", "vi",
            "yue", "zh",
        ],
    },
    Model {
        name: "cohere-transcribe-2.0",
        vocabulary: false,
        live: false,
        languages: &[
            "ar", "de", "el", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "vi", "zh",
        ],
    },
    Model {
        name: "parakeet-tdt-0.6b-v3",
        vocabulary: true,
        live: false,
        languages: &[
            "bg", "cs", "da", "de", "el", "en", "es", "et", "fi", "fr", "hr", "hu", "it", "lt",
            "lv", "mt", "nl", "pl", "pt", "ro", "ru", "sk", "sl", "sv", "uk",
        ],
    },
    // Whisper takes a hundred, so the trial does not check them.
    Model {
        name: "whisper-large-v3",
        vocabulary: true,
        live: false,
        languages: &[],
    },
];

/// Something to tell the person about one key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Note {
    /// The full key, such as `voice.send`.
    pub key: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Voice {
    pub enabled: bool,
    pub engine: String,
    pub model: String,
    pub languages: Vec<String>,
    pub send: String,
    pub record: String,
    pub live: bool,
    pub max_minutes: i64,
    pub project_vocabulary: bool,
    pub vocabulary: Vec<String>,
    pub stop_phrases: Vec<String>,
    pub speech: Speech,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Speech {
    pub enabled: bool,
    pub engine: String,
    pub voice: String,
    pub speed: f64,
    pub follow: bool,
}

impl Default for Voice {
    fn default() -> Self {
        Self {
            enabled: true,
            engine: "local".into(),
            // Stands in until the measurement on the owner's recordings.
            model: "qwen3-asr-1.7b".into(),
            languages: vec!["en".into()],
            send: "review".into(),
            record: "toggle".into(),
            live: true,
            max_minutes: 5,
            project_vocabulary: true,
            vocabulary: Vec::new(),
            stop_phrases: vec!["emergency shutdown".into()],
            speech: Speech {
                enabled: true,
                engine: "system".into(),
                voice: "default".into(),
                speed: 1.0,
                follow: true,
            },
        }
    }
}

/// The settings as read, with what is to be said about them.
#[derive(Debug, Clone, PartialEq)]
pub struct Read {
    pub voice: Voice,
    /// Wrong values. Any of them turns voice off.
    pub errors: Vec<Note>,
    /// Settings that do nothing with the chosen model, and unknown keys.
    pub warnings: Vec<Note>,
}

struct Reader<'a> {
    prefix: &'static str,
    table: Option<&'a dyn TableLike>,
    known: Vec<&'static str>,
    errors: Vec<Note>,
}

impl<'a> Reader<'a> {
    fn new(prefix: &'static str, item: Option<&'a Item>) -> Self {
        let mut errors = Vec::new();
        let table = item.and_then(|i| {
            let table = i.as_table_like();
            if table.is_none() {
                errors.push(Note {
                    key: prefix.into(),
                    text: "must be a table".into(),
                });
            }
            table
        });
        Self {
            prefix,
            table,
            known: Vec::new(),
            errors,
        }
    }

    /// Reads one key into `slot`, or says what is allowed and leaves the default.
    fn key<T>(
        &mut self,
        name: &'static str,
        slot: &mut T,
        allowed: &str,
        read: impl Fn(&Value) -> Option<T>,
    ) {
        self.known.push(name);
        let Some(item) = self.table.and_then(|t| t.get(name)) else {
            return;
        };
        match item.as_value().and_then(read) {
            Some(v) => *slot = v,
            None => self.errors.push(Note {
                key: format!("{}.{name}", self.prefix),
                text: format!("must be {allowed}"),
            }),
        }
    }

    fn unknown(&self) -> Vec<Note> {
        let Some(table) = self.table else {
            return Vec::new();
        };
        table
            .iter()
            .filter(|(k, _)| !self.known.contains(k))
            .map(|(k, _)| Note {
                key: format!("{}.{k}", self.prefix),
                text: "is not a setting Tab knows; it is kept and has no effect".into(),
            })
            .collect()
    }
}

fn one_of(names: &'static [&'static str]) -> impl Fn(&Value) -> Option<String> {
    move |v| v.as_str().filter(|s| names.contains(s)).map(str::to_owned)
}

fn texts(v: &Value) -> Option<Vec<String>> {
    v.as_array()?
        .iter()
        .map(|v| {
            let s = v.as_str()?.trim();
            (!s.is_empty()).then(|| s.to_owned())
        })
        .collect()
}

fn text(v: &Value) -> Option<String> {
    v.as_str()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned)
}

/// Reads the voice settings out of the whole file. The error is for a file
/// that is not TOML at all.
pub fn read(file: &str) -> Result<Read, toml_edit::TomlError> {
    let doc: DocumentMut = file.parse()?;
    let mut v = Voice::default();

    let mut r = Reader::new("voice", doc.get("voice"));
    r.key("enabled", &mut v.enabled, "true or false", Value::as_bool);
    r.key(
        "engine",
        &mut v.engine,
        "\"local\", since no cloud engine exists yet",
        one_of(&["local"]),
    );
    r.key(
        "model",
        &mut v.model,
        "\"qwen3-asr-1.7b\", \"cohere-transcribe-2.0\", \"parakeet-tdt-0.6b-v3\", \
         \"whisper-large-v3\", or the absolute path of a .gguf file",
        |v| {
            v.as_str()
                .filter(|s| {
                    MODELS.iter().any(|m| m.name == *s)
                        || (s.starts_with('/') && s.ends_with(".gguf"))
                })
                .map(str::to_owned)
        },
    );
    r.key(
        "languages",
        &mut v.languages,
        "a list of at least one language code, such as [\"en\"]",
        |v| {
            texts(v).filter(|l| {
                !l.is_empty()
                    && l.iter().all(|c| {
                        (2..=3).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_lowercase())
                    })
            })
        },
    );
    r.key(
        "send",
        &mut v.send,
        "\"review\" or \"auto\"",
        one_of(&["review", "auto"]),
    );
    r.key(
        "record",
        &mut v.record,
        "\"toggle\" or \"hold\"",
        one_of(&["toggle", "hold"]),
    );
    r.key("live", &mut v.live, "true or false", Value::as_bool);
    r.key(
        "max_minutes",
        &mut v.max_minutes,
        "a whole number from 1 to 30",
        |v| v.as_integer().filter(|n| (1..=30).contains(n)),
    );
    r.key(
        "project_vocabulary",
        &mut v.project_vocabulary,
        "true or false",
        Value::as_bool,
    );
    r.key("vocabulary", &mut v.vocabulary, "a list of words", texts);
    r.key(
        "stop_phrases",
        &mut v.stop_phrases,
        "a list of phrases, or [] to turn this off",
        texts,
    );
    r.known.push("speech");
    let mut errors = std::mem::take(&mut r.errors);
    let mut warnings = r.unknown();

    let speech = r.table.and_then(|t| t.get("speech"));
    let mut r = Reader::new("voice.speech", speech);
    let s = &mut v.speech;
    r.key("enabled", &mut s.enabled, "true or false", Value::as_bool);
    r.key(
        "engine",
        &mut s.engine,
        "\"system\" or \"kokoro\"",
        one_of(&["system", "kokoro"]),
    );
    r.key("voice", &mut s.voice, "the name of a voice", text);
    r.key("speed", &mut s.speed, "a number from 0.5 to 2.0", |v| {
        v.as_float()
            .or_else(|| v.as_integer().map(|n| n as f64))
            .filter(|n| (0.5..=2.0).contains(n))
    });
    r.key("follow", &mut s.follow, "true or false", Value::as_bool);
    errors.append(&mut r.errors);
    warnings.append(&mut r.unknown());

    warnings.append(&mut without_effect(&v));
    if !errors.is_empty() {
        v.enabled = false;
    }
    Ok(Read {
        voice: v,
        errors,
        warnings,
    })
}

/// The settings the chosen model cannot follow. Nothing is known about a model
/// given by its path until it is loaded, so none is claimed here.
fn without_effect(v: &Voice) -> Vec<Note> {
    let Some(model) = MODELS.iter().find(|m| m.name == v.model) else {
        return Vec::new();
    };
    let mut notes = Vec::new();
    let mut note = |key: &str, text: String| {
        notes.push(Note {
            key: format!("voice.{key}"),
            text,
        });
    };
    if !model.vocabulary {
        if v.project_vocabulary {
            note(
                "project_vocabulary",
                format!("has no effect: {} takes no vocabulary", model.name),
            );
        }
        if !v.vocabulary.is_empty() {
            note(
                "vocabulary",
                format!("has no effect: {} takes no vocabulary", model.name),
            );
        }
    }
    if v.live && !model.live {
        note(
            "live",
            format!(
                "{} writes only after a recording ends; the words shown while speaking come \
                 from transcribing it again and again",
                model.name
            ),
        );
    }
    if v.languages.len() > 1 {
        note(
            "languages",
            format!(
                "{} is told one language or none, so with several it detects the language \
                 itself, and may detect one that is not listed",
                model.name
            ),
        );
    }
    for l in &v.languages {
        if !model.languages.is_empty() && !model.languages.contains(&l.as_str()) {
            note(
                "languages",
                format!("{} does not know the language {l:?}", model.name),
            );
        }
    }
    notes
}

/// Sets one key, such as `["voice", "send"]`, and returns the whole file.
/// Every other key, every comment and the order stay as they were.
pub fn set(file: &str, path: &[&str], new: impl Into<Value>) -> Result<String, String> {
    let mut doc: DocumentMut = file.parse().map_err(|e| format!("{e}"))?;
    let Some((name, tables)) = path.split_last() else {
        return Err("no key given".into());
    };
    let mut table: &mut dyn TableLike = doc.as_table_mut();
    for t in tables {
        table = table
            .entry(t)
            .or_insert_with(|| Item::Table(Table::new()))
            .as_table_like_mut()
            .ok_or_else(|| format!("{t} is not a table"))?;
    }
    let mut new = new.into();
    match table.get_mut(name) {
        Some(item) => {
            // The spaces and the comment after a value belong to the value.
            if let Some(old) = item.as_value() {
                *new.decor_mut() = old.decor().clone();
            }
            *item = value(new.clone());
            if let Some(v) = item.as_value_mut() {
                *v = new;
            }
        }
        None => {
            table.insert(name, value(new));
        }
    }
    Ok(doc.to_string())
}
