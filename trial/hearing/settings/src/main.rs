//! `voice-settings-trial FILE` says what Tab would make of a settings file.

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::args().nth(1).ok_or("give the path of a file")?;
    let read = voice_settings_trial::read(&std::fs::read_to_string(path)?)?;
    println!("{:#?}", read.voice);
    for n in &read.errors {
        println!("error: {} {}", n.key, n.text);
    }
    for n in &read.warnings {
        println!("note: {} {}", n.key, n.text);
    }
    Ok(())
}
