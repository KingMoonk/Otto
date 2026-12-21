//! Multi-threaded Rust workspace indexer + symbol extractor for Otto's `CodebaseIndexEngine`.
//! Outputs compact TSV records (fast to parse, zero JSON overhead):
//!   F\t<relPath>\t<lineCount>\t<byteSize>
//!   S\t<kind>\t<name>\t<line>\t<signature>

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

const IGNORE_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "dist",
    "dist-electron",
    "build",
    ".next",
    ".nuxt",
    "__pycache__",
    ".venv",
    "venv",
    "target",
    "coverage",
    ".cache",
    ".turbo",
];

const INDEXABLE_EXTS: &[&str] = &[
    "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rs", "go", "java", "cs", "cpp", "c", "h", "hpp",
    "md", "json", "yaml", "yml", "toml", "sql", "html", "css", "ps1", "sh",
];

struct FileIndexOut {
    rel: String,
    line_count: usize,
    size: usize,
    symbols: Vec<(&'static str, String, usize, String)>,
}

fn looks_indexable(bytes: &[u8]) -> bool {
    let probe = bytes.len().min(8192);
    if bytes[..probe].contains(&0) {
        return false;
    }
    if bytes.len() > 20_000 {
        let newlines = bytes.iter().filter(|&&b| b == b'\n').count();
        if bytes.len() / (newlines + 1) > 500 {
            return false;
        }
    }
    true
}

fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

fn extract_ident(s: &str) -> Option<&str> {
    let bytes = s.as_bytes();
    if bytes.is_empty() || !(bytes[0].is_ascii_alphabetic() || bytes[0] == b'_' || bytes[0] == b'$') {
        return None;
    }
    let mut end = 1;
    while end < bytes.len() && is_ident_char(bytes[end]) {
        end += 1;
    }
    Some(&s[..end])
}

fn strip_word<'a>(s: &'a str, word: &str) -> Option<&'a str> {
    let rest = s.strip_prefix(word)?;
    if rest.is_empty() || rest.as_bytes()[0].is_ascii_whitespace() {
        Some(rest.trim_start())
    } else {
        None
    }
}

fn clean_sig(line: &str) -> String {
    let s: String = line.trim().chars().take(120).collect();
    s.replace(['\t', '\r', '\n'], " ")
}

fn extract_symbols(ext: &str, text: &str) -> Vec<(&'static str, String, usize, String)> {
    let mut syms = Vec::new();
    let is_ts_js = matches!(ext, "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs");
    let is_py = ext == "py";
    let is_rs = ext == "rs";
    let is_go = ext == "go";
    let is_c_like = matches!(ext, "java" | "cs" | "cpp" | "c" | "h" | "hpp");

    for (idx, raw) in text.lines().enumerate() {
        if syms.len() >= 120 {
            break;
        }
        let line_no = idx + 1;
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with("//") || trimmed.starts_with('#') || trimmed.starts_with("/*") || trimmed.starts_with('*') {
            continue;
        }

        if is_ts_js {
            let mut s = trimmed;
            if let Some(r) = strip_word(s, "export") {
                s = r;
                if let Some(r2) = strip_word(s, "default") {
                    s = r2;
                }
            }
            if let Some(r) = strip_word(s, "declare") {
                s = r;
            }
            if let Some(r) = strip_word(s, "abstract") {
                s = r;
            }
            if let Some(r) = strip_word(s, "async") {
                s = r;
            }
            if let Some(r) = strip_word(s, "function") {
                let r = r.trim_start_matches('*').trim_start();
                if let Some(name) = extract_ident(r) {
                    syms.push(("function", name.to_string(), line_no, clean_sig(trimmed)));
                    continue;
                }
            }
            if let Some(r) = strip_word(s, "class") {
                if let Some(name) = extract_ident(r) {
                    syms.push(("class", name.to_string(), line_no, clean_sig(trimmed)));
                    continue;
                }
            }
            if let Some(r) = strip_word(s, "interface") {
                if let Some(name) = extract_ident(r) {
                    syms.push(("interface", name.to_string(), line_no, clean_sig(trimmed)));
                    continue;
                }
            }
            if let Some(r) = strip_word(s, "type") {
                if let Some(name) = extract_ident(r) {
                    syms.push(("type", name.to_string(), line_no, clean_sig(trimmed)));
                    continue;
                }
            }
            if let Some(r) = strip_word(s, "enum") {
                if let Some(name) = extract_ident(r) {
                    syms.push(("enum", name.to_string(), line_no, clean_sig(trimmed)));
                    continue;
                }
            }
            if trimmed.starts_with("export ") {
                if let Some(r) = strip_word(s, "const").or_else(|| strip_word(s, "let")) {
                    if let Some(name) = extract_ident(r) {
                        syms.push(("const", name.to_string(), line_no, clean_sig(trimmed)));
                        continue;
                    }
                }
            }
        } else if is_py {
            let mut s = trimmed;
            if let Some(r) = strip_word(s, "async") {
                s = r;
            }
            if let Some(r) = strip_word(s, "def") {
                if let Some(name) = extract_ident(r) {
                    syms.push(("function", name.to_string(), line_no, clean_sig(trimmed)));
                    continue;
                }
            }
            if let Some(r) = strip_word(s, "class") {
                if let Some(name) = extract_ident(r) {
                    syms.push(("class", name.to_string(), line_no, clean_sig(trimmed)));
                    continue;
                }
            }
        } else if is_rs {
            let mut s = trimmed;
            if let Some(r) = s.strip_prefix("pub(") {
                if let Some(pos) = r.find(')') {
                    s = r[pos + 1..].trim_start();
                }
            } else if let Some(r) = strip_word(s, "pub") {
                s = r;
            }
            if let Some(r) = strip_word(s, "async") {
                s = r;
            }
            if let Some(r) = strip_word(s, "unsafe") {
                s = r;
            }
            for (kw, kind) in [
                ("fn", "function"),
                ("struct", "class"),
                ("enum", "enum"),
                ("trait", "interface"),
                ("type", "type"),
            ] {
                if let Some(r) = strip_word(s, kw) {
                    if let Some(name) = extract_ident(r) {
                        syms.push((kind, name.to_string(), line_no, clean_sig(trimmed)));
                        break;
                    }
                }
            }
        } else if is_go {
            if let Some(r) = strip_word(trimmed, "func") {
                let mut r = r;
                if r.starts_with('(') {
                    if let Some(pos) = r.find(')') {
                        r = r[pos + 1..].trim_start();
                    }
                }
                if let Some(name) = extract_ident(r) {
                    syms.push(("function", name.to_string(), line_no, clean_sig(trimmed)));
                }
            } else if let Some(r) = strip_word(trimmed, "type") {
                if let Some(name) = extract_ident(r) {
                    syms.push(("type", name.to_string(), line_no, clean_sig(trimmed)));
                }
            }
        } else if is_c_like {
            for kw in ["class", "struct", "interface", "enum"] {
                if let Some(pos) = trimmed.find(&format!("{kw} ")) {
                    if let Some(name) = extract_ident(trimmed[pos + kw.len() + 1..].trim_start()) {
                        let kind = if kw == "interface" { "interface" } else if kw == "enum" { "enum" } else { "class" };
                        syms.push((kind, name.to_string(), line_no, clean_sig(trimmed)));
                        break;
                    }
                }
            }
        }
    }
    syms
}

fn collect_indexable(
    root: &Path,
    dir: &Path,
    depth: usize,
    max_files: usize,
    ignore: &HashSet<&str>,
    exts: &HashSet<&str>,
    out: &mut Vec<(PathBuf, String, String)>,
) {
    if depth > 7 || out.len() >= max_files {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut dirs = Vec::new();
    for entry in entries.flatten() {
        if out.len() >= max_files {
            return;
        }
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') && name_str != ".env.example" {
            continue;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        let full = entry.path();
        if ft.is_dir() {
            if !ignore.contains(name_str.as_ref()) {
                dirs.push(full);
            }
        } else if ft.is_file() {
            let ext = full
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if exts.contains(ext.as_str()) {
                let rel = full
                    .strip_prefix(root)
                    .unwrap_or(&full)
                    .to_string_lossy()
                    .replace('\\', "/");
                out.push((full, rel, ext));
            }
        }
    }
    for sub in dirs {
        if out.len() >= max_files {
            break;
        }
        collect_indexable(root, &sub, depth + 1, max_files, ignore, exts, out);
    }
}

pub fn run(args: &[String]) -> Result<(), String> {
    if args.is_empty() {
        return Err("usage: index <root> [--max-files <n>] [--max-bytes <n>]".into());
    }
    let root = PathBuf::from(&args[0]);
    let mut max_files: usize = 900;
    let mut max_bytes: u64 = 260_000;
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--max-files" if i + 1 < args.len() => {
                max_files = args[i + 1].parse().unwrap_or(900).clamp(1, 5000);
                i += 2;
            }
            "--max-bytes" if i + 1 < args.len() => {
                max_bytes = args[i + 1].parse().unwrap_or(260_000);
                i += 2;
            }
            _ => i += 1,
        }
    }

    let ignore: HashSet<&str> = IGNORE_DIRS.iter().copied().collect();
    let exts: HashSet<&str> = INDEXABLE_EXTS.iter().copied().collect();
    let mut files = Vec::new();
    collect_indexable(&root, &root, 0, max_files, &ignore, &exts, &mut files);
    files.sort_by(|a, b| a.1.cmp(&b.1));

    let files = Arc::new(files);
    let cursor = Arc::new(AtomicUsize::new(0));
    let results: Arc<Mutex<Vec<(usize, FileIndexOut)>>> = Arc::new(Mutex::new(Vec::new()));
    let workers = thread::available_parallelism()
        .map(|n| n.get().min(8))
        .unwrap_or(4)
        .min(files.len().max(1));

    let mut handles = Vec::with_capacity(workers);
    for _ in 0..workers {
        let files = Arc::clone(&files);
        let cursor = Arc::clone(&cursor);
        let results = Arc::clone(&results);
        handles.push(thread::spawn(move || {
            let mut local = Vec::new();
            loop {
                let idx = cursor.fetch_add(1, Ordering::Relaxed);
                if idx >= files.len() {
                    break;
                }
                let (ref full, ref rel, ref ext) = files[idx];
                let Ok(meta) = fs::metadata(full) else {
                    continue;
                };
                if meta.len() > max_bytes {
                    continue;
                }
                let Ok(bytes) = fs::read(full) else {
                    continue;
                };
                if !looks_indexable(&bytes) {
                    continue;
                }
                let text = String::from_utf8_lossy(&bytes);
                let line_count = text.lines().count().max(1);
                let symbols = extract_symbols(ext, &text);
                local.push((
                    idx,
                    FileIndexOut {
                        rel: rel.clone(),
                        line_count,
                        size: text.len(),
                        symbols,
                    },
                ));
            }
            if !local.is_empty() {
                results.lock().unwrap().extend(local);
            }
        }));
    }

    for h in handles {
        let _ = h.join();
    }

    let mut out = results.lock().unwrap();
    out.sort_by_key(|(idx, _)| *idx);
    let mut buf = String::with_capacity(out.len() * 128);
    for (_, f) in out.iter() {
        buf.push_str(&format!("F\t{}\t{}\t{}\n", f.rel, f.line_count, f.size));
        for (kind, name, line, sig) in &f.symbols {
            buf.push_str(&format!("S\t{kind}\t{name}\t{line}\t{sig}\n"));
        }
    }
    print!("{buf}");
    Ok(())
}
