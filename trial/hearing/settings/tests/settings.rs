#![allow(clippy::unwrap_used)]

use voice_settings_trial::{Voice, read, set};

/// The example of TAB-0012, word for word, but for the stop phrases.
const EXAMPLE: &str = r#"name = "yy"

[voice]
enabled = true
engine = "local"            # "local", or the name of a cloud engine
model = "qwen3-asr-1.7b"    # or "cohere-transcribe-2.0", "parakeet-tdt-0.6b-v3",
                            # "whisper-large-v3", or the path of a model file
languages = ["en"]          # the languages the person speaks
send = "review"             # "review": read it first; "auto": send at once
record = "toggle"           # "toggle": click to start and stop; "hold": while held
live = true                 # show the words while speaking
max_minutes = 5             # the longest recording
project_vocabulary = true   # give the recogniser the project's own names
vocabulary = ["HyperMarkDown", "TabHub", "HQL"]
stop_phrases = ["emergency shutdown"]   # [] turns this off

[voice.speech]
enabled = true              # answer aloud
engine = "system"           # the browser's voices, or "kokoro"
voice = "default"
speed = 1.0
follow = true               # let the screen change while Tab speaks
"#;

fn keys(notes: &[voice_settings_trial::Note]) -> Vec<&str> {
    notes.iter().map(|n| n.key.as_str()).collect()
}

#[test]
fn a_file_without_voice_is_the_defaults() {
    for file in ["", "name = \"yy\"\n"] {
        let r = read(file).unwrap();
        assert_eq!(r.voice, Voice::default());
        assert!(r.errors.is_empty());
    }
}

#[test]
fn the_example_reads() {
    let r = read(EXAMPLE).unwrap();
    assert!(r.errors.is_empty(), "{:?}", r.errors);
    assert_eq!(r.voice.vocabulary.len(), 3);
    assert_eq!(r.voice.stop_phrases, ["emergency shutdown"]);
    // The example's own default: no model writes while it listens.
    assert_eq!(keys(&r.warnings), ["voice.live"]);
}

#[test]
fn each_wrong_value_names_its_key_and_turns_voice_off() {
    for (line, key) in [
        ("enabled = \"yes\"", "voice.enabled"),
        ("engine = \"cloud\"", "voice.engine"),
        ("model = \"whisper\"", "voice.model"),
        ("languages = []", "voice.languages"),
        ("languages = [\"English\"]", "voice.languages"),
        ("languages = \"en\"", "voice.languages"),
        ("send = \"now\"", "voice.send"),
        ("record = 1", "voice.record"),
        ("live = 1", "voice.live"),
        ("max_minutes = 0", "voice.max_minutes"),
        ("max_minutes = 2.5", "voice.max_minutes"),
        ("project_vocabulary = \"on\"", "voice.project_vocabulary"),
        ("vocabulary = [1]", "voice.vocabulary"),
        ("stop_phrases = [\"\"]", "voice.stop_phrases"),
        ("speech = 1", "voice.speech"),
        ("speech.enabled = 1", "voice.speech.enabled"),
        ("speech.engine = \"x\"", "voice.speech.engine"),
        ("speech.voice = \"\"", "voice.speech.voice"),
        ("speech.speed = 9", "voice.speech.speed"),
        ("speech.follow = 0", "voice.speech.follow"),
    ] {
        let r = read(&format!("name = \"yy\"\n[voice]\n{line}\n")).unwrap();
        assert_eq!(keys(&r.errors), [key], "{line}");
        assert!(!r.voice.enabled, "{line}");
    }
    let r = read("voice = 3").unwrap();
    assert_eq!(keys(&r.errors), ["voice"]);
}

#[test]
fn what_the_model_cannot_follow_is_said() {
    let r = read("[voice]\nmodel = \"cohere-transcribe-2.0\"\nvocabulary = [\"HQL\"]\nlanguages = [\"en\", \"uk\"]\n").unwrap();
    assert!(r.errors.is_empty());
    assert!(r.voice.enabled);
    assert_eq!(
        keys(&r.warnings),
        [
            "voice.project_vocabulary",
            "voice.vocabulary",
            "voice.live",
            "voice.languages",
            "voice.languages"
        ]
    );
}

#[test]
fn an_unknown_key_is_named_and_harmless() {
    let r = read("[voice]\nstop_phrase = [\"halt\"]\n").unwrap();
    assert!(r.voice.enabled && r.errors.is_empty());
    assert!(keys(&r.warnings).contains(&"voice.stop_phrase"));
}

#[test]
fn writing_changes_only_the_value() {
    let file = format!("# mine\nfuture = {{ a = 1 }}   # kept\n{EXAMPLE}\n[other]\nx = 1 # y\n");
    // Nothing is lost when the same value is written.
    assert_eq!(set(&file, &["voice", "send"], "review").unwrap(), file);
    assert_eq!(
        set(&file, &["voice", "send"], "auto").unwrap(),
        file.replace("send = \"review\"  ", "send = \"auto\"  ")
    );
    assert_eq!(
        set(&file, &["voice", "speech", "speed"], 1.5).unwrap(),
        file.replace("speed = 1.0", "speed = 1.5")
    );
    // The settings write the name to this file today.
    assert_eq!(
        set(&file, &["name"], "jo").unwrap(),
        file.replace("\"yy\"", "\"jo\"")
    );
}

#[test]
fn writing_makes_what_is_missing() {
    let file = set("name = \"yy\" # me\n", &["voice", "send"], "auto").unwrap();
    assert!(file.starts_with("name = \"yy\" # me\n"));
    assert_eq!(read(&file).unwrap().voice.send, "auto");
    let file = set("", &["voice", "speech", "follow"], false).unwrap();
    assert!(!read(&file).unwrap().voice.speech.follow);
    assert!(set("voice = 1", &["voice", "send"], "auto").is_err());
    assert!(set("not toml", &["voice", "send"], "auto").is_err());
}
