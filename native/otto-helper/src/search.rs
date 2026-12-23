//! Multi-threaded case-insensitive workspace search for Otto's `search_files` tool: text, patterns
//! (`--regex`) and file names (`--files`).

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

const SKIP_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "dist",
    "dist-electron",
    "release",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".turbo",
    ".cache",
    "coverage",
    "__pycache__",
    ".venv",
    "venv",
    "target",
    ".otto",
];

fn glob_matches(patterns: &[String], rel_path: &str) -> bool {
    patterns.is_empty() || patterns.iter().any(|p| one_glob_matches(p, rel_path))
}

fn one_glob_matches(pattern: &str, rel_path: &str) -> bool {
    let pat = pattern.replace('\\', "/").to_ascii_lowercase();
    let path = rel_path.replace('\\', "/").to_ascii_lowercase();
    let target = if pat.contains('/') {
        path.as_str()
    } else {
        path.rsplit('/').next().unwrap_or(path.as_str())
    };
    wildcard_match(pat.as_bytes(), target.as_bytes())
}

fn wildcard_match(p: &[u8], s: &[u8]) -> bool {
    let (mut pi, mut si) = (0usize, 0usize);
    let (mut star_p, mut star_s) = (None, 0usize);
    while si < s.len() {
        if pi < p.len() && (p[pi] == b'?' || p[pi] == s[si]) {
            pi += 1;
            si += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            while pi < p.len() && p[pi] == b'*' {
                pi += 1;
            }
            star_p = Some(pi);
            star_s = si;
        } else if let Some(sp) = star_p {
            star_s += 1;
            si = star_s;
            pi = sp;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

fn collect_files(
    root: &Path,
    dir: &Path,
    depth: usize,
    max_depth: usize,
    glob: &[String],
    skip: &HashSet<&str>,
    out: &mut Vec<(PathBuf, String)>,
) {
    if depth > max_depth || out.len() >= 100_000 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut dirs = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        let full = entry.path();
        if ft.is_dir() {
            if !skip.contains(name_str.as_ref()) {
                dirs.push(full);
            }
        } else if ft.is_file() {
            let rel = full
                .strip_prefix(root)
                .unwrap_or(&full)
                .to_string_lossy()
                .replace('\\', "/");
            if glob_matches(glob, &rel) {
                out.push((full, rel));
            }
        }
    }
    for sub in dirs {
        collect_files(root, &sub, depth + 1, max_depth, glob, skip, out);
    }
}

fn find_ascii_ci(haystack: &str, needle_lower: &str) -> bool {
    if haystack.is_ascii() && needle_lower.is_ascii() {
        let h = haystack.as_bytes();
        let n = needle_lower.as_bytes();
        if n.is_empty() || n.len() > h.len() {
            return false;
        }
        return h.windows(n.len()).any(|w| w.eq_ignore_ascii_case(n));
    }
    haystack.to_lowercase().contains(needle_lower)
}

enum Matcher {
    /// Lower case.
    Text(String),
    Pattern(regex_lite::Regex),
}

impl Matcher {
    fn new(query: &str, is_pattern: bool) -> Result<Self, String> {
        if !is_pattern {
            return Ok(Matcher::Text(query.to_lowercase()));
        }
        regex_lite::RegexBuilder::new(query)
            .case_insensitive(true)
            .build()
            .map(Matcher::Pattern)
            .map_err(|e| e.to_string())
    }

    fn is_match(&self, line: &str) -> bool {
        match self {
            Matcher::Text(needle) => needle.is_empty() || find_ascii_ci(line, needle),
            Matcher::Pattern(re) => re.is_match(line),
        }
    }
}

pub fn run(args: &[String]) -> Result<(), String> {
    if args.len() < 2 {
        return Err("usage: search <root> <query> [--regex] [--files] [--glob <pat>]... [--max <n>] [--max-bytes <n>] [--max-depth <n>]".into());
    }
    let root = PathBuf::from(&args[0]);
    let query = args[1].trim();
    let mut globs: Vec<String> = Vec::new();
    let mut is_pattern = false;
    let mut names_only = false;
    let mut max_hits: usize = 60;
    let mut max_bytes: u64 = 512_000;
    let mut max_depth: usize = 8;

    let mut i = 2;
    while i < args.len() {
        match args[i].as_str() {
            "--glob" if i + 1 < args.len() => {
                if !args[i + 1].is_empty() {
                    globs.push(args[i + 1].clone());
                }
                i += 2;
            }
            "--regex" => {
                is_pattern = true;
                i += 1;
            }
            "--files" => {
                names_only = true;
                i += 1;
            }
            "--max" if i + 1 < args.len() => {
                max_hits = args[i + 1].parse().unwrap_or(60).clamp(1, 500);
                i += 2;
            }
            "--max-bytes" if i + 1 < args.len() => {
                max_bytes = args[i + 1].parse().unwrap_or(512_000);
                i += 2;
            }
            "--max-depth" if i + 1 < args.len() => {
                max_depth = args[i + 1].parse().unwrap_or(8).clamp(1, 20);
                i += 2;
            }
            _ => i += 1,
        }
    }

    if query.is_empty() && !names_only {
        return Ok(());
    }
    let matcher = Arc::new(Matcher::new(query, is_pattern)?);

    let skip: HashSet<&str> = SKIP_DIRS.iter().copied().collect();
    let mut files = Vec::new();
    collect_files(&root, &root, 0, max_depth, &globs, &skip, &mut files);
    files.sort_by(|a, b| a.1.cmp(&b.1));

    if names_only {
        for (_, rel) in files.iter().filter(|(_, rel)| matcher.is_match(rel)).take(max_hits) {
            println!("{rel}");
        }
        return Ok(());
    }

    let files = Arc::new(files);
    let cursor = Arc::new(AtomicUsize::new(0));
    let hit_count = Arc::new(AtomicUsize::new(0));
    let results: Arc<Mutex<Vec<(usize, String)>>> = Arc::new(Mutex::new(Vec::new()));

    let workers = thread::available_parallelism()
        .map(|n| n.get().min(8))
        .unwrap_or(4)
        .min(files.len().max(1));

    let mut handles = Vec::with_capacity(workers);
    for _ in 0..workers {
        let files = Arc::clone(&files);
        let matcher = Arc::clone(&matcher);
        let cursor = Arc::clone(&cursor);
        let hit_count = Arc::clone(&hit_count);
        let results = Arc::clone(&results);
        handles.push(thread::spawn(move || {
            loop {
                if hit_count.load(Ordering::Relaxed) >= max_hits {
                    break;
                }
                let idx = cursor.fetch_add(1, Ordering::Relaxed);
                if idx >= files.len() {
                    break;
                }
                let (ref full, ref rel) = files[idx];
                let Ok(meta) = fs::metadata(full) else {
                    continue;
                };
                if meta.len() == 0 || meta.len() > max_bytes {
                    continue;
                }
                let Ok(bytes) = fs::read(full) else {
                    continue;
                };
                // Skip binary files (null byte in first 4 KB)
                let probe_len = bytes.len().min(4096);
                if bytes[..probe_len].contains(&0) {
                    continue;
                }
                let text = String::from_utf8_lossy(&bytes);
                let mut local = Vec::new();
                for (line_idx, line) in text.lines().enumerate() {
                    if matcher.is_match(line) {
                        let trimmed: String = line.trim().chars().take(140).collect();
                        local.push(format!("{rel}:{}: {trimmed}", line_idx + 1));
                        if local.len() + hit_count.load(Ordering::Relaxed) >= max_hits {
                            break;
                        }
                    }
                }
                if !local.is_empty() {
                    let prev = hit_count.fetch_add(local.len(), Ordering::Relaxed);
                    if prev < max_hits {
                        let mut guard = results.lock().unwrap();
                        for (off, line) in local.into_iter().enumerate() {
                            if prev + off < max_hits {
                                guard.push((idx * 100_000 + off, line));
                            }
                        }
                    }
                }
            }
        }));
    }

    for h in handles {
        let _ = h.join();
    }

    let mut out = results.lock().unwrap();
    out.sort_by_key(|(k, _)| *k);
    for (_, line) in out.iter().take(max_hits) {
        println!("{line}");
    }
    Ok(())
}
