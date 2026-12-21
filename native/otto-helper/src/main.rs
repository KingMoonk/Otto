//! Fast native helper for Otto Desktop:
//! - `search <root> <query> [--glob <pat>] [--max <n>] [--max-bytes <n>]`
//! - `index <root> [--max-files <n>] [--max-bytes <n>]`
//! - `windows <pid> [pid...]` (Windows only)
//! - `capture <pid>` (Windows only)
//! - `input <pid> <actions_b64> [mode]` (Windows only)
//! - `os <key|list-windows|window|minimize-all> ...` (Windows only)
//! - `orphans <parent_pid> [since_filetime_utc]` (Windows only)

mod index;
mod png;
mod search;
#[cfg(windows)]
mod win32;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() {
        eprintln!("Usage: otto-helper <search|index|windows|capture|input|os|version> ...");
        std::process::exit(2);
    }

    match args[0].as_str() {
        "version" => {
            println!("otto-helper {}", env!("CARGO_PKG_VERSION"));
        }
        "search" => {
            if let Err(e) = search::run(&args[1..]) {
                eprintln!("search error: {e}");
                std::process::exit(1);
            }
        }
        "index" => {
            if let Err(e) = index::run(&args[1..]) {
                eprintln!("index error: {e}");
                std::process::exit(1);
            }
        }
        #[cfg(windows)]
        "windows" => {
            if let Err(e) = win32::cmd_windows(&args[1..]) {
                eprintln!("windows error: {e}");
                std::process::exit(1);
            }
        }
        #[cfg(windows)]
        "capture" => {
            if let Err(e) = win32::cmd_capture(&args[1..]) {
                eprintln!("capture error: {e}");
                std::process::exit(1);
            }
        }
        #[cfg(windows)]
        "input" => {
            if let Err(e) = win32::cmd_input(&args[1..]) {
                eprintln!("input error: {e}");
                std::process::exit(1);
            }
        }
        #[cfg(windows)]
        "os" => {
            if let Err(e) = win32::cmd_os(&args[1..]) {
                eprintln!("os error: {e}");
                std::process::exit(1);
            }
        }
        #[cfg(windows)]
        "orphans" => {
            if let Err(e) = win32::cmd_orphans(&args[1..]) {
                eprintln!("orphans error: {e}");
                std::process::exit(1);
            }
        }
        other => {
            eprintln!("Unknown subcommand: {other}");
            std::process::exit(2);
        }
    }
}
