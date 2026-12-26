//! `tab` — the Tab local application.
//!
//! A thin binary: everything it does lives in the library, under `cli`.

#![forbid(unsafe_code)]

fn main() -> std::process::ExitCode {
    tab::cli::main()
}
