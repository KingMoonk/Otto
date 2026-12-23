//! Native Win32 window enumeration, PrintWindow screenshot capture, and real/posted input.
//! Replaces PowerShell + C# Add-Type invocations (~150-400 ms) with direct Win32 calls (<5-30 ms).

use crate::png::{base64_decode, base64_encode, encode_rgb_png};
use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::c_void;
use std::mem::{size_of, zeroed};
use std::thread;
use std::time::Duration;

type HWND = *mut c_void;
type HDC = *mut c_void;
type HBITMAP = *mut c_void;
type HGDIOBJ = *mut c_void;
type HANDLE = *mut c_void;
type BOOL = i32;
type DWORD = u32;
type UINT = u32;
type WPARAM = usize;
type LPARAM = isize;

const INVALID_HANDLE_VALUE: HANDLE = -1isize as HANDLE;
const TH32CS_SNAPPROCESS: DWORD = 0x0000_0002;
const PROCESS_QUERY_LIMITED_INFORMATION: DWORD = 0x1000;
const PROCESS_TERMINATE: DWORD = 0x0001;
const SYNCHRONIZE: DWORD = 0x0010_0000;
const PW_RENDERFULLCONTENT: UINT = 2;
const DIB_RGB_COLORS: UINT = 0;
const BI_RGB: DWORD = 0;
const SW_RESTORE: i32 = 9;
const GA_PARENT: UINT = 1;
const GA_ROOT: UINT = 2;
const GA_ROOTOWNER: UINT = 3;
const CWP_SKIPINVISIBLE: UINT = 1;
const CWP_SKIPTRANSPARENT: UINT = 4;
const DPI_PER_MONITOR_V2: HANDLE = -4isize as HANDLE;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct RECT {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct POINT {
    x: i32,
    y: i32,
}

#[repr(C)]
struct GUITHREADINFO {
    cb_size: DWORD,
    flags: DWORD,
    active: HWND,
    focus: HWND,
    capture: HWND,
    menu_owner: HWND,
    move_size: HWND,
    caret: HWND,
    caret_rect: RECT,
}

#[repr(C)]
struct LASTINPUTINFO {
    cb_size: UINT,
    dw_time: DWORD,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct FILETIME {
    dw_low_date_time: DWORD,
    dw_high_date_time: DWORD,
}

#[repr(C)]
struct PROCESSENTRY32W {
    dw_size: DWORD,
    cnt_usage: DWORD,
    th32_process_id: DWORD,
    th32_default_heap_id: usize,
    th32_module_id: DWORD,
    cnt_threads: DWORD,
    th32_parent_process_id: DWORD,
    pc_pri_class_base: i32,
    dw_flags: DWORD,
    sz_exe_file: [u16; 260],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct BITMAPINFOHEADER {
    bi_size: DWORD,
    bi_width: i32,
    bi_height: i32,
    bi_planes: u16,
    bi_bit_count: u16,
    bi_compression: DWORD,
    bi_size_image: DWORD,
    bi_x_pels_per_meter: i32,
    bi_y_pels_per_meter: i32,
    bi_clr_used: DWORD,
    bi_clr_important: DWORD,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct BITMAPINFO {
    bmi_header: BITMAPINFOHEADER,
    bmi_colors: [DWORD; 1],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct MOUSEINPUT {
    dx: i32,
    dy: i32,
    mouse_data: DWORD,
    dw_flags: DWORD,
    time: DWORD,
    dw_extra_info: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct KEYBDINPUT {
    w_vk: u16,
    w_scan: u16,
    dw_flags: DWORD,
    time: DWORD,
    dw_extra_info: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct HARDWAREINPUT {
    u_msg: DWORD,
    w_param_l: u16,
    w_param_h: u16,
}

#[repr(C)]
#[derive(Clone, Copy)]
union INPUT_UNION {
    mi: MOUSEINPUT,
    ki: KEYBDINPUT,
    hi: HARDWAREINPUT,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct INPUT {
    r#type: DWORD,
    u: INPUT_UNION,
}

type EnumWindowsProc = unsafe extern "system" fn(HWND, LPARAM) -> BOOL;

#[link(name = "kernel32")]
extern "system" {
    fn CreateToolhelp32Snapshot(dw_flags: DWORD, th32_process_id: DWORD) -> HANDLE;
    fn Process32FirstW(h_snapshot: HANDLE, lppe: *mut PROCESSENTRY32W) -> BOOL;
    fn Process32NextW(h_snapshot: HANDLE, lppe: *mut PROCESSENTRY32W) -> BOOL;
    fn CloseHandle(h_object: HANDLE) -> BOOL;
    fn GetTickCount() -> DWORD;
    fn GetCurrentThreadId() -> DWORD;
    fn TerminateProcess(h_process: HANDLE, u_exit_code: UINT) -> BOOL;
    fn WaitForSingleObject(h_handle: HANDLE, dw_milliseconds: DWORD) -> DWORD;
    fn OpenProcess(dw_desired_access: DWORD, b_inherit_handle: BOOL, dw_process_id: DWORD) -> HANDLE;
    fn QueryFullProcessImageNameW(h_process: HANDLE, dw_flags: DWORD, lp_exe_name: *mut u16, lpdw_size: *mut DWORD) -> BOOL;
    fn GetProcessTimes(
        h_process: HANDLE,
        lp_creation_time: *mut FILETIME,
        lp_exit_time: *mut FILETIME,
        lp_kernel_time: *mut FILETIME,
        lp_user_time: *mut FILETIME,
    ) -> BOOL;
}

#[link(name = "user32")]
extern "system" {
    fn EnumWindows(lp_enum_func: EnumWindowsProc, l_param: LPARAM) -> BOOL;
    fn IsWindowVisible(h_wnd: HWND) -> BOOL;
    fn GetWindowThreadProcessId(h_wnd: HWND, lpdw_process_id: *mut DWORD) -> DWORD;
    fn GetWindowTextLengthW(h_wnd: HWND) -> i32;
    fn GetWindowTextW(h_wnd: HWND, lp_string: *mut u16, n_max_count: i32) -> i32;
    fn GetWindowRect(h_wnd: HWND, lp_rect: *mut RECT) -> BOOL;
    fn PrintWindow(h_wnd: HWND, hdc_blt: HDC, n_flags: UINT) -> BOOL;
    fn GetDC(h_wnd: HWND) -> HDC;
    fn ReleaseDC(h_wnd: HWND, h_dc: HDC) -> i32;
    fn ScreenToClient(h_wnd: HWND, lp_point: *mut POINT) -> BOOL;
    fn ChildWindowFromPointEx(hwnd_parent: HWND, pt: POINT, u_flags: UINT) -> HWND;
    fn PostMessageW(h_wnd: HWND, msg: UINT, w_param: WPARAM, l_param: LPARAM) -> BOOL;
    fn MapVirtualKeyW(u_code: UINT, u_map_type: UINT) -> UINT;
    fn GetCursorPos(lp_point: *mut POINT) -> BOOL;
    fn SetCursorPos(x: i32, y: i32) -> BOOL;
    fn GetForegroundWindow() -> HWND;
    fn SetForegroundWindow(h_wnd: HWND) -> BOOL;
    fn ShowWindow(h_wnd: HWND, n_cmd_show: i32) -> BOOL;
    fn IsIconic(h_wnd: HWND) -> BOOL;
    fn GetAncestor(h_wnd: HWND, ga_flags: UINT) -> HWND;
    fn SendInput(c_inputs: UINT, p_inputs: *const INPUT, cb_size: i32) -> UINT;
    fn IsWindow(h_wnd: HWND) -> BOOL;
    fn GetLastInputInfo(plii: *mut LASTINPUTINFO) -> BOOL;
    fn GetThreadDesktop(thread: DWORD) -> HANDLE;
    fn GetUserObjectInformationW(object: HANDLE, index: i32, info: *mut std::ffi::c_void, length: DWORD, needed: *mut DWORD) -> BOOL;
    fn EnumChildWindows(h_wnd: HWND, lp_enum_func: EnumWindowsProc, l_param: LPARAM) -> BOOL;
    fn GetGUIThreadInfo(id_thread: DWORD, pgui: *mut GUITHREADINFO) -> BOOL;
    fn WindowFromPoint(point: POINT) -> HWND;
    fn GetWindowDpiAwarenessContext(h_wnd: HWND) -> HANDLE;
    fn SetThreadDpiAwarenessContext(context: HANDLE) -> HANDLE;
    fn SetProcessDpiAwarenessContext(context: HANDLE) -> BOOL;
    fn GetClassNameW(h_wnd: HWND, lp_class_name: *mut u16, n_max_count: i32) -> i32;
}

#[link(name = "gdi32")]
extern "system" {
    fn CreateCompatibleDC(h_dc: HDC) -> HDC;
    fn DeleteDC(h_dc: HDC) -> BOOL;
    fn CreateCompatibleBitmap(h_dc: HDC, cx: i32, cy: i32) -> HBITMAP;
    fn SelectObject(h_dc: HDC, h: HGDIOBJ) -> HGDIOBJ;
    fn DeleteObject(ho: HGDIOBJ) -> BOOL;
    fn GetDIBits(
        hdc: HDC,
        hbm: HBITMAP,
        start: UINT,
        c_lines: UINT,
        lpv_bits: *mut c_void,
        lpbmi: *mut BITMAPINFO,
        usage: UINT,
    ) -> i32;
}

fn process_tree_pids(roots: &[u32]) -> (HashSet<u32>, HashMap<u32, String>) {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut names: HashMap<u32, String> = HashMap::new();

    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap != INVALID_HANDLE_VALUE && !snap.is_null() {
            let mut pe: PROCESSENTRY32W = zeroed();
            pe.dw_size = size_of::<PROCESSENTRY32W>() as DWORD;
            if Process32FirstW(snap, &mut pe) != 0 {
                loop {
                    let pid = pe.th32_process_id;
                    let ppid = pe.th32_parent_process_id;
                    children.entry(ppid).or_default().push(pid);
                    let end = pe.sz_exe_file.iter().position(|&c| c == 0).unwrap_or(pe.sz_exe_file.len());
                    let raw_name = String::from_utf16_lossy(&pe.sz_exe_file[..end]);
                    let stem = raw_name
                        .strip_suffix(".exe")
                        .or_else(|| raw_name.strip_suffix(".EXE"))
                        .unwrap_or(&raw_name)
                        .to_string();
                    names.insert(pid, stem);
                    if Process32NextW(snap, &mut pe) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snap);
        }
    }

    let mut set = HashSet::new();
    let mut q = VecDeque::new();
    for &r in roots {
        if set.insert(r) {
            q.push_back(r);
        }
    }
    while let Some(p) = q.pop_front() {
        if let Some(kids) = children.get(&p) {
            for &k in kids {
                if set.insert(k) {
                    q.push_back(k);
                }
            }
        }
    }
    (set, names)
}

fn process_name_for(pid: u32, cache: &HashMap<u32, String>) -> String {
    if let Some(n) = cache.get(&pid) {
        return n.clone();
    }
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if !h.is_null() {
            let mut buf = [0u16; 512];
            let mut len = buf.len() as DWORD;
            if QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut len) != 0 {
                CloseHandle(h);
                let full = String::from_utf16_lossy(&buf[..len as usize]);
                let base = full.rsplit(['\\', '/']).next().unwrap_or(&full);
                return base
                    .strip_suffix(".exe")
                    .or_else(|| base.strip_suffix(".EXE"))
                    .unwrap_or(base)
                    .to_string();
            }
            CloseHandle(h);
        }
    }
    "process".to_string()
}

struct EnumCtx {
    pids: HashSet<u32>,
    found: Vec<(u32, HWND, String, i64)>,
}

unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam as *mut EnumCtx);
    if IsWindowVisible(hwnd) == 0 {
        return 1;
    }
    let mut pid: DWORD = 0;
    GetWindowThreadProcessId(hwnd, &mut pid);
    if !ctx.pids.contains(&pid) {
        return 1;
    }
    let len = GetWindowTextLengthW(hwnd);
    if len <= 0 {
        return 1;
    }
    let mut buf = vec![0u16; (len as usize) + 1];
    let got = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
    if got <= 0 {
        return 1;
    }
    let title = String::from_utf16_lossy(&buf[..got as usize]).trim().to_string();
    if title.is_empty() {
        return 1;
    }
    let mut r = RECT::default();
    GetWindowRect(hwnd, &mut r);
    let area = ((r.right - r.left).max(0) as i64) * ((r.bottom - r.top).max(0) as i64);
    ctx.found.push((pid, hwnd, title, area));
    1
}

fn find_windows(pids: HashSet<u32>) -> Vec<(u32, HWND, String, i64)> {
    let mut ctx = EnumCtx {
        pids,
        found: Vec::new(),
    };
    unsafe {
        EnumWindows(enum_proc, (&mut ctx as *mut EnumCtx) as LPARAM);
    }
    ctx.found
}

fn find_main_window(pid: u32) -> Option<HWND> {
    let mut set = HashSet::new();
    set.insert(pid);
    let mut wins = find_windows(set);
    if wins.is_empty() {
        let (tree, _) = process_tree_pids(&[pid]);
        wins = find_windows(tree);
    }
    wins.into_iter().max_by_key(|w| w.3).map(|w| w.1)
}

/// The window `handle` names, if it still belongs to `pid` or something it started; without a
/// handle, the program's largest window.
fn chosen_window(pid: u32, handle: Option<&String>) -> Option<HWND> {
    let Some(h) = handle.and_then(|s| s.parse::<usize>().ok()).filter(|&h| h != 0) else {
        return find_main_window(pid);
    };
    let hwnd = h as HWND;
    let mut owner: DWORD = 0;
    unsafe {
        if IsWindow(hwnd) == 0 || IsWindowVisible(hwnd) == 0 {
            return None;
        }
        GetWindowThreadProcessId(hwnd, &mut owner);
    }
    process_tree_pids(&[pid]).0.contains(&owner).then_some(hwnd)
}

/// Work in the coordinates the window itself uses. On a scaled display Windows otherwise reports
/// this process smaller sizes than the window draws at: screenshots are cut off and clicks miss.
fn match_dpi(hwnd: HWND) {
    unsafe {
        let context = GetWindowDpiAwarenessContext(hwnd);
        if !context.is_null() {
            SetThreadDpiAwarenessContext(context);
        }
    }
}

/// `otto-helper windows <pid> [pid...]` (prints `pid\tprocessName\ttitle\thandle` lines, largest window first)
pub fn cmd_windows(args: &[String]) -> Result<(), String> {
    if args.is_empty() {
        return Err("usage: windows <pid> [pid...]".into());
    }
    let roots: Vec<u32> = args.iter().filter_map(|s| s.parse::<u32>().ok()).collect();
    if roots.is_empty() {
        return Ok(());
    }
    let (pids, names) = process_tree_pids(&roots);
    let mut wins = find_windows(pids);
    wins.sort_by_key(|w| std::cmp::Reverse(w.3));
    let mut seen = HashSet::new();
    for (pid, hwnd, title, _area) in wins {
        let clean = title.replace(['\t', '\r', '\n'], " ");
        if seen.insert((pid, clean.clone())) {
            let name = process_name_for(pid, &names);
            println!("{pid}\t{name}\t{clean}\t{}", hwnd as usize);
        }
    }
    Ok(())
}

/// Which source pixels each destination pixel covers, and by how much.
fn coverage(src: usize, dst: usize) -> Vec<Vec<(usize, f32)>> {
    let step = src as f64 / dst as f64;
    (0..dst)
        .map(|i| {
            let (from, to) = (i as f64 * step, ((i + 1) as f64 * step).min(src as f64));
            (from as usize..(to.ceil() as usize).min(src))
                .map(|p| (p, ((to.min((p + 1) as f64) - from.max(p as f64)) / step) as f32))
                .filter(|&(_, share)| share > 0.0)
                .collect()
        })
        .collect()
}

/// Shrinks an image to RGB24 by averaging every source pixel (`bpp` 4 = BGRA, 3 = RGB). Sampling a
/// few pixels instead loses thin lines and small text, so a typed letter could look like no change.
fn shrink(src: &[u8], src_w: usize, src_h: usize, bpp: usize, dst_w: usize, dst_h: usize) -> Vec<u8> {
    let order: [usize; 3] = if bpp == 4 { [2, 1, 0] } else { [0, 1, 2] };
    let cols = coverage(src_w, dst_w);
    let mut dst = vec![0u8; dst_w * dst_h * 3];
    let mut line = vec![0f32; dst_w * 3];
    for (y, rows) in coverage(src_h, dst_h).iter().enumerate() {
        line.fill(0.0);
        for &(sy, wy) in rows {
            let row = &src[sy * src_w * bpp..(sy + 1) * src_w * bpp];
            for (x, col) in cols.iter().enumerate() {
                for &(sx, wx) in col {
                    let px = &row[sx * bpp..sx * bpp + bpp];
                    for c in 0..3 {
                        line[x * 3 + c] += px[order[c]] as f32 * wx * wy;
                    }
                }
            }
        }
        for (out, v) in dst[y * dst_w * 3..(y + 1) * dst_w * 3].iter_mut().zip(&line) {
            *out = v.round().clamp(0.0, 255.0) as u8;
        }
    }
    dst
}

/// `otto-helper capture <pid> [window_handle]`: prints `U:<uniform>`, `S:<48x36 hex>`, then PNG base64.
pub fn cmd_capture(args: &[String]) -> Result<(), String> {
    if args.is_empty() {
        return Err("usage: capture <pid> [window_handle]".into());
    }
    let pid: u32 = args[0].parse().map_err(|_| "invalid pid".to_string())?;
    let Some(hwnd) = chosen_window(pid, args.get(1)) else {
        return Ok(());
    };
    match_dpi(hwnd);

    let mut rect = RECT::default();
    if unsafe { GetWindowRect(hwnd, &mut rect) } == 0 {
        return Ok(());
    }
    let w = (rect.right - rect.left).max(0) as usize;
    let h = (rect.bottom - rect.top).max(0) as usize;
    if w == 0 || h == 0 || w > 8192 || h > 8192 {
        return Ok(());
    }

    let mut bgra = vec![0u8; w * h * 4];
    unsafe {
        let screen_dc = GetDC(std::ptr::null_mut());
        if screen_dc.is_null() {
            return Ok(());
        }
        let mem_dc = CreateCompatibleDC(screen_dc);
        let bmp = CreateCompatibleBitmap(screen_dc, w as i32, h as i32);
        let old = SelectObject(mem_dc, bmp);
        let _ = PrintWindow(hwnd, mem_dc, PW_RENDERFULLCONTENT);

        let mut bmi = BITMAPINFO {
            bmi_header: BITMAPINFOHEADER {
                bi_size: size_of::<BITMAPINFOHEADER>() as DWORD,
                bi_width: w as i32,
                bi_height: -(h as i32), // top-down DIB
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: BI_RGB,
                bi_size_image: 0,
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            bmi_colors: [0],
        };
        let rows = GetDIBits(
            mem_dc,
            bmp,
            0,
            h as UINT,
            bgra.as_mut_ptr() as *mut c_void,
            &mut bmi,
            DIB_RGB_COLORS,
        );
        SelectObject(mem_dc, old);
        DeleteObject(bmp);
        DeleteDC(mem_dc);
        ReleaseDC(std::ptr::null_mut(), screen_dc);
        if rows == 0 {
            return Ok(());
        }
    }

    let scale = (1024.0f64 / (w.max(h) as f64)).min(1.0);
    let out_w = ((w as f64 * scale).floor() as usize).max(1);
    let out_h = ((h as f64 * scale).floor() as usize).max(1);
    let out_rgb = shrink(&bgra, w, h, 4, out_w, out_h);

    // Uniformity check matching ProcessManager::captureWindowPng
    let top = (out_h as f64 * 0.12) as usize;
    let x0 = (out_w as f64 * 0.05) as usize;
    let x1 = (out_w as f64 * 0.95) as usize;
    let y1 = (out_h as f64 * 0.95) as usize;
    let cx = out_w / 2;
    let cy = ((out_h + top) / 2).min(out_h - 1);
    let c0_i = (cy * out_w + cx) * 3;
    let c0 = (out_rgb[c0_i], out_rgb[c0_i + 1], out_rgb[c0_i + 2]);
    let mut n = 0usize;
    let mut same = 0usize;
    let mut y = top;
    while y < y1 {
        let mut x = x0;
        while x < x1 {
            n += 1;
            let pi = (y * out_w + x) * 3;
            if (out_rgb[pi], out_rgb[pi + 1], out_rgb[pi + 2]) == c0 {
                same += 1;
            }
            x += 8;
        }
        y += 8;
    }
    let uniform = ((same as f64 / n.max(1) as f64) * 1000.0).round() / 1000.0;

    // 48x36 hex signature
    let tiny = shrink(&out_rgb, out_w, out_h, 3, 48, 36);
    let mut sig = String::with_capacity(48 * 36 * 6);
    const HEX: &[u8; 16] = b"0123456789abcdef";
    for &b in &tiny {
        sig.push(HEX[(b >> 4) as usize] as char);
        sig.push(HEX[(b & 0xF) as usize] as char);
    }

    let png_bytes = encode_rgb_png(out_w as u32, out_h as u32, &out_rgb);
    let b64 = base64_encode(&png_bytes);
    println!("U:{uniform:.3}");
    println!("S:{sig}");
    println!("{b64}");
    Ok(())
}

// ---- Minimal zero-dependency JSON parser for Otto's InputAction[] ----

/// Where a step goes: a position in the screenshot, or a control (by id, else by name).
#[derive(Debug)]
enum Place {
    At(i32, i32),
    Control { id: String, role: String, name: String },
    Middle,
}

#[derive(Debug)]
enum Action {
    Click { at: Place, right: bool, double: bool },
    Drag { x: i32, y: i32, x2: i32, y2: i32, right: bool },
    Key { vk: u16, mods: u8 },
    /// In wheel notches: `dy` > 0 is down, `dx` > 0 is right.
    Scroll { at: Place, dx: i32, dy: i32 },
    Text { text: String },
    /// Replace everything in a text box.
    Fill { at: Place, text: String },
    Wait { ms: u64 },
}

fn parse_json_str(bytes: &[u8], i: &mut usize) -> Result<String, String> {
    if *i >= bytes.len() || bytes[*i] != b'"' {
        return Err("expected string".into());
    }
    *i += 1;
    let mut out = String::new();
    while *i < bytes.len() {
        let b = bytes[*i];
        *i += 1;
        if b == b'"' {
            return Ok(out);
        }
        if b == b'\\' && *i < bytes.len() {
            let esc = bytes[*i];
            *i += 1;
            match esc {
                b'"' => out.push('"'),
                b'\\' => out.push('\\'),
                b'/' => out.push('/'),
                b'n' => out.push('\n'),
                b'r' => out.push('\r'),
                b't' => out.push('\t'),
                b'u' if *i + 4 <= bytes.len() => {
                    let hex = std::str::from_utf8(&bytes[*i..*i + 4]).unwrap_or("0000");
                    if let Ok(code) = u32::from_str_radix(hex, 16) {
                        if let Some(ch) = char::from_u32(code) {
                            out.push(ch);
                        }
                    }
                    *i += 4;
                }
                other => out.push(other as char),
            }
        } else {
            let start = *i - 1;
            while *i < bytes.len() && bytes[*i] != b'"' && bytes[*i] != b'\\' {
                *i += 1;
            }
            out.push_str(&String::from_utf8_lossy(&bytes[start..*i]));
        }
    }
    Err("unterminated string".into())
}

fn skip_ws(bytes: &[u8], i: &mut usize) {
    while *i < bytes.len() && matches!(bytes[*i], b' ' | b'\t' | b'\r' | b'\n') {
        *i += 1;
    }
}

fn parse_actions_json(json: &str) -> Result<Vec<Action>, String> {
    let b = json.as_bytes();
    let mut i = 0;
    skip_ws(b, &mut i);
    if i >= b.len() || b[i] != b'[' {
        return Err("expected JSON array".into());
    }
    i += 1;
    let mut actions = Vec::new();
    loop {
        skip_ws(b, &mut i);
        if i >= b.len() {
            break;
        }
        if b[i] == b']' {
            break;
        }
        if b[i] == b',' {
            i += 1;
            continue;
        }
        if b[i] != b'{' {
            return Err("expected object in actions array".into());
        }
        i += 1;
        let mut t = String::new();
        let mut x = 0i32;
        let mut y = 0i32;
        let mut has_x = false;
        let (mut dx, mut dy) = (0i32, 0i32);
        let mut mods = 0u8;
        let mut x2 = 0i32;
        let mut y2 = 0i32;
        let mut right = false;
        let mut double = false;
        let mut vk = 0u16;
        let mut ms = 0u64;
        let mut text = String::new();
        let (mut id, mut role, mut name) = (String::new(), String::new(), String::new());
        let mut by_control = false;

        loop {
            skip_ws(b, &mut i);
            if i >= b.len() || b[i] == b'}' {
                if i < b.len() {
                    i += 1;
                }
                break;
            }
            if b[i] == b',' {
                i += 1;
                continue;
            }
            let key = parse_json_str(b, &mut i)?;
            skip_ws(b, &mut i);
            if i >= b.len() || b[i] != b':' {
                return Err("expected ':'".into());
            }
            i += 1;
            skip_ws(b, &mut i);
            if i >= b.len() {
                break;
            }
            if b[i] == b'"' {
                let s = parse_json_str(b, &mut i)?;
                match key.as_str() {
                    "t" => t = s,
                    "text" => text = s,
                    "id" => id = s,
                    "role" => role = s,
                    "control" => {
                        name = s;
                        by_control = true;
                    }
                    _ => {}
                }
            } else if b[i..].starts_with(b"true") {
                i += 4;
                match key.as_str() {
                    "right" => right = true,
                    "double" => double = true,
                    _ => {}
                }
            } else if b[i..].starts_with(b"false") {
                i += 5;
            } else if b[i..].starts_with(b"null") {
                i += 4;
            } else {
                let start = i;
                while i < b.len() && !matches!(b[i], b',' | b'}' | b']' | b' ' | b'\t' | b'\r' | b'\n') {
                    i += 1;
                }
                let num_str = std::str::from_utf8(&b[start..i]).unwrap_or("0");
                let num = num_str.parse::<f64>().unwrap_or(0.0);
                match key.as_str() {
                    "x" => {
                        x = num.round() as i32;
                        has_x = true;
                    }
                    "dx" => dx = num.round().clamp(-50.0, 50.0) as i32,
                    "dy" => dy = num.round().clamp(-50.0, 50.0) as i32,
                    "mods" => mods = num.round().clamp(0.0, 7.0) as u8,
                    "y" => y = num.round() as i32,
                    "x2" => x2 = num.round() as i32,
                    "y2" => y2 = num.round() as i32,
                    "vk" => vk = num.round().clamp(0.0, 65535.0) as u16,
                    "ms" => ms = num.round().clamp(0.0, 5000.0) as u64,
                    _ => {}
                }
            }
        }

        let at = if by_control {
            Place::Control { id, role, name }
        } else if has_x {
            Place::At(x, y)
        } else {
            Place::Middle
        };
        match t.as_str() {
            "click" => actions.push(Action::Click { at, right, double }),
            "drag" => actions.push(Action::Drag { x, y, x2, y2, right }),
            "key" => actions.push(Action::Key { vk, mods }),
            "scroll" => actions.push(Action::Scroll { at, dx, dy }),
            "text" => actions.push(Action::Text { text }),
            "fill" => actions.push(Action::Fill { at, text }),
            "wait" => actions.push(Action::Wait { ms }),
            other => return Err(format!("unknown action \"{other}\"")),
        }
    }
    Ok(actions)
}

fn make_lparam(x: i32, y: i32) -> LPARAM {
    (((y & 0xFFFF) << 16) | (x & 0xFFFF)) as isize
}

fn target_child(top: HWND, sx: i32, sy: i32) -> (HWND, i32, i32) {
    let mut h = top;
    unsafe {
        for _ in 0..12 {
            let mut p = POINT { x: sx, y: sy };
            ScreenToClient(h, &mut p);
            let c = ChildWindowFromPointEx(h, p, CWP_SKIPINVISIBLE | CWP_SKIPTRANSPARENT);
            if c.is_null() || c == h {
                return (h, p.x, p.y);
            }
            h = c;
        }
        let mut q = POINT { x: sx, y: sy };
        ScreenToClient(h, &mut q);
        (h, q.x, q.y)
    }
}

fn send_mouse(flags: DWORD) {
    send_mouse_data(flags, 0);
}

fn send_mouse_data(flags: DWORD, data: i32) {
    let inp = INPUT {
        r#type: 0,
        u: INPUT_UNION {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouse_data: data as DWORD,
                dw_flags: flags,
                time: 0,
                dw_extra_info: 0,
            },
        },
    };
    unsafe {
        SendInput(1, &inp, size_of::<INPUT>() as i32);
    }
}

/// Arrows, Home/End, PageUp/Down, Insert, Delete and the Windows keys. Sent without the "extended"
/// flag they are the number pad's keys, and Shift+arrow then moves without selecting.
fn is_extended(vk: u16) -> bool {
    matches!(vk, 0x21..=0x28 | 0x2D | 0x2E | 0x5B | 0x5C)
}

fn send_key(vk: u16, up: bool) {
    let scan = unsafe { MapVirtualKeyW(vk as UINT, 0) } as u16;
    let inp = INPUT {
        r#type: 1,
        u: INPUT_UNION {
            ki: KEYBDINPUT {
                w_vk: vk,
                w_scan: scan,
                dw_flags: if up { 2 } else { 0 } | if is_extended(vk) { 1 } else { 0 },
                time: 0,
                dw_extra_info: 0,
            },
        },
    };
    unsafe {
        SendInput(1, &inp, size_of::<INPUT>() as i32);
    }
}

fn send_unicode_char(ch: u16) {
    let down = INPUT {
        r#type: 1,
        u: INPUT_UNION {
            ki: KEYBDINPUT {
                w_vk: 0,
                w_scan: ch,
                dw_flags: 4, // KEYEVENTF_UNICODE
                time: 0,
                dw_extra_info: 0,
            },
        },
    };
    let up = INPUT {
        r#type: 1,
        u: INPUT_UNION {
            ki: KEYBDINPUT {
                w_vk: 0,
                w_scan: ch,
                dw_flags: 4 | 2,
                time: 0,
                dw_extra_info: 0,
            },
        },
    };
    unsafe {
        SendInput(1, &down, size_of::<INPUT>() as i32);
        SendInput(1, &up, size_of::<INPUT>() as i32);
    }
}

fn bring_to_front(h: HWND) -> bool {
    unsafe {
        if IsIconic(h) != 0 {
            ShowWindow(h, SW_RESTORE);
        }
        if GetForegroundWindow() == h {
            return true;
        }
        // Lone Alt tap unlocks SetForegroundWindow from a background process
        send_key(0x12, false);
        send_key(0x12, true);
        SetForegroundWindow(h);
        for _ in 0..20 {
            if GetForegroundWindow() == h {
                return true;
            }
            thread::sleep(Duration::from_millis(25));
        }
        GetForegroundWindow() == h
    }
}

fn owns_foreground(top: HWND) -> bool {
    unsafe {
        let f = GetForegroundWindow();
        f == top || GetAncestor(f, GA_ROOTOWNER) == top
    }
}

/// Waits for a pause in the person's own typing and mouse use (up to 10 s), so taking the window to
/// the front does not mix their keys into the program, or ours into what they are writing.
fn wait_for_pause() {
    for _ in 0..100 {
        let mut last = LASTINPUTINFO { cb_size: size_of::<LASTINPUTINFO>() as UINT, dw_time: 0 };
        let quiet = unsafe {
            if GetLastInputInfo(&mut last) == 0 {
                return;
            }
            GetTickCount().wrapping_sub(last.dw_time)
        };
        if quiet >= 800 {
            return;
        }
        thread::sleep(Duration::from_millis(100));
    }
}

/// False on a desktop nobody sees (the benchmark uses one) or while the PC is locked: the mouse and
/// keyboard are not connected to it.
fn takes_real_input() -> bool {
    const UOI_IO: i32 = 6;
    let mut io: BOOL = 0;
    let known = unsafe { GetUserObjectInformationW(GetThreadDesktop(GetCurrentThreadId()), UOI_IO, &mut io as *mut BOOL as *mut _, size_of::<BOOL>() as DWORD, std::ptr::null_mut()) };
    known == 0 || io != 0
}

/// UI Automation reports real pixels only to a process that knows about scaling.
fn aware_of_scaling() {
    unsafe {
        SetProcessDpiAwarenessContext(DPI_PER_MONITOR_V2);
    }
}

fn is_chromium(hwnd: HWND) -> bool {
    let mut name = [0u16; 64];
    let n = unsafe { GetClassNameW(hwnd, name.as_mut_ptr(), name.len() as i32) }.max(0) as usize;
    String::from_utf16_lossy(&name[..n]).starts_with("Chrome_")
}

/// Runs `f` in real pixels, whatever coordinates this thread otherwise works in.
fn in_real_pixels<T>(f: impl FnOnce() -> T) -> T {
    unsafe {
        let before = SetThreadDpiAwarenessContext(DPI_PER_MONITOR_V2);
        let out = f();
        if !before.is_null() {
            SetThreadDpiAwarenessContext(before);
        }
        out
    }
}

/// Where a control is, in the coordinates `match_dpi` works in. Windows' own conversion leaves
/// points outside the window as they are, and a control can be scrolled out of it.
fn control_rect(hwnd: HWND, c: &crate::controls::Control) -> RECT {
    let (real, own) = (in_real_pixels(|| window_rect(hwnd)), window_rect(hwnd));
    let ((rw, rh), (w, h)) = (size_of_rect(&real), size_of_rect(&own));
    let x = |v: i32| own.left + ((v - real.left) as f64 * w as f64 / rw as f64).round() as i32;
    let y = |v: i32| own.top + ((v - real.top) as f64 * h as f64 / rh as f64).round() as i32;
    RECT { left: x(c.rect.left), top: y(c.rect.top), right: x(c.rect.right), bottom: y(c.rect.bottom) }
}

fn inside(r: &RECT, (x, y): (i32, i32)) -> bool {
    x >= r.left && x < r.right && y >= r.top && y < r.bottom
}

fn window_rect(h: HWND) -> RECT {
    let mut r = RECT::default();
    unsafe {
        GetWindowRect(h, &mut r);
    }
    r
}

unsafe extern "system" fn collect_child(hwnd: HWND, list: LPARAM) -> BOOL {
    if IsWindowVisible(hwnd) != 0 {
        (*(list as *mut Vec<HWND>)).push(hwnd);
    }
    1
}

/// Every visible window inside `top`: older toolkits give each control one.
pub fn child_windows(top: HWND) -> Vec<HWND> {
    let mut all: Vec<HWND> = Vec::new();
    unsafe {
        EnumChildWindows(top, collect_child, &mut all as *mut Vec<HWND> as LPARAM);
    }
    all
}

/// The panel a control is scrolled out of. Windows itself calls such a control visible.
fn clipped_by(top: HWND, control: HWND, middle: (i32, i32)) -> Option<HWND> {
    let mut h = control;
    while !h.is_null() && h != top {
        h = unsafe { GetAncestor(h, GA_PARENT) };
        if !h.is_null() && !inside(&window_rect(h), middle) {
            return Some(h);
        }
    }
    None
}

fn middle_of(r: &RECT) -> (i32, i32) {
    ((r.left + r.right) / 2, (r.top + r.bottom) / 2)
}

/// Turns the wheel over the panel until the control is in it, or it does not move any more.
fn wheel_into_view(top: HWND, control: HWND) {
    for _ in 0..80 {
        let at = middle_of(&window_rect(control));
        let Some(panel) = clipped_by(top, control, at) else { return };
        let r = window_rect(panel);
        let (x, y) = middle_of(&r);
        let (msg, turn) = if at.1 < r.top {
            (0x20A, 120)
        } else if at.1 >= r.bottom {
            (0x20A, -120)
        } else {
            (0x20E, if at.0 < r.left { -120 } else { 120 })
        };
        unsafe {
            PostMessageW(panel, msg, ((turn & 0xFFFF) << 16) as u32 as WPARAM, make_lparam(x, y));
        }
        thread::sleep(Duration::from_millis(25));
        if middle_of(&window_rect(control)) == at {
            return;
        }
    }
}

/// The window's controls, with those scrolled out of a panel marked as out of view.
fn read_controls(top: HWND, wake: bool) -> Result<Vec<crate::controls::Control>, String> {
    // UI Automation answers in the coordinates of the thread that asks.
    let mut all = in_real_pixels(|| crate::controls::read(top, wake)).map_err(|e| e.message())?;
    for c in &mut all {
        c.offscreen = c.offscreen || clipped_by(top, c.hwnd, middle_of(&control_rect(top, c))).is_some();
    }
    Ok(all)
}

/// The window input goes to, and the scale of the screenshot the coordinates come from.
struct Target {
    top: HWND,
    /// The program and everything it started: menus and dialogs may belong to any of them.
    pids: HashSet<u32>,
    size: (i32, i32),
    scale: f64,
    real: bool,
}

fn size_of_rect(r: &RECT) -> (i32, i32) {
    ((r.right - r.left).max(1), (r.bottom - r.top).max(1))
}

impl Target {
    fn rect(&self) -> RECT {
        let mut r = RECT::default();
        unsafe {
            GetWindowRect(self.top, &mut r);
        }
        r
    }

    fn screen(&self, x: f64, y: f64) -> (i32, i32) {
        let r = self.rect();
        (r.left + (x / self.scale) as i32, r.top + (y / self.scale) as i32)
    }

    /// Where posted keys and text go: the control that has the program's own focus, else the one in
    /// the middle of the window.
    fn keyboard_goes_to(&self) -> HWND {
        let (x, y) = middle_of(&self.rect());
        unsafe {
            let mut info: GUITHREADINFO = std::mem::zeroed();
            info.cb_size = size_of::<GUITHREADINFO>() as DWORD;
            let thread = GetWindowThreadProcessId(self.top, std::ptr::null_mut());
            if GetGUIThreadInfo(thread, &mut info) != 0 && !info.focus.is_null() && GetAncestor(info.focus, GA_ROOT) == self.top {
                return info.focus;
            }
        }
        target_child(self.top, x, y).0
    }

    fn is_ours(&self, h: HWND) -> bool {
        let mut pid: DWORD = 0;
        unsafe {
            GetWindowThreadProcessId(h, &mut pid);
        }
        self.pids.contains(&pid)
    }

    /// Err with the reason when the window can no longer take input.
    fn ready(&self) -> Result<(), String> {
        if unsafe { IsWindow(self.top) } == 0 {
            return Err("the window closed".into());
        }
        if !self.real {
            return Ok(());
        }
        // Closing a menu or dialog leaves no window active for a moment.
        for _ in 0..12 {
            if owns_foreground(self.top) {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(25));
        }
        let front = unsafe { GetForegroundWindow() };
        if !front.is_null() && self.is_ours(front) {
            return Err("the program opened another window, which now has the focus".into());
        }
        Err("the window lost focus (someone else is using the PC)".into())
    }

    /// Screen position of a step's target, if input there reaches this program.
    fn locate(&self, place: &Place) -> Result<(i32, i32), String> {
        match place {
            Place::At(x, y) => self.point(*x, *y),
            Place::Middle => {
                let half = |v: i32| (v as f64 * self.scale / 2.0) as i32;
                self.point(half(self.size.0), half(self.size.1))
            }
            Place::Control { id, role, name } => self.control(id, role, name).map(|(at, _)| at),
        }
    }

    /// Finds the control now, not where it was in the last list: earlier steps may have moved it.
    fn control(&self, id: &str, role: &str, name: &str) -> Result<((i32, i32), crate::controls::Control), String> {
        let mut why = String::new();
        // The step before may still be opening what this one needs.
        for attempt in 0..6 {
            if attempt > 0 {
                thread::sleep(Duration::from_millis(250));
            }
            let mut all = read_controls(self.top, attempt == 0 && is_chromium(self.top))?;
            let c = match crate::controls::find(&all, id, role, name) {
                Ok(i) => all.swap_remove(i),
                Err(e) => {
                    why = e;
                    continue;
                }
            };
            if !c.enabled {
                why = format!("{} is disabled", c.describe());
                continue;
            }
            if c.offscreen {
                why = format!("{} is outside the visible part of the window: scroll to it first", c.describe());
                if !c.scroll_into_view() {
                    wheel_into_view(self.top, c.hwnd);
                }
                continue;
            }
            let r = control_rect(self.top, &c);
            let (sx, sy) = ((r.left + r.right) / 2, (r.top + r.bottom) / 2);
            if self.real && !self.reaches(sx, sy) {
                return Err(format!("another program's window covers {}", c.describe()));
            }
            return Ok(((sx, sy), c));
        }
        Err(why)
    }

    fn reaches(&self, sx: i32, sy: i32) -> bool {
        let h = unsafe { WindowFromPoint(POINT { x: sx, y: sy }) };
        !h.is_null() && self.is_ours(h)
    }

    /// Screen position of a screenshot position, if a click there reaches this program.
    fn point(&self, x: i32, y: i32) -> Result<(i32, i32), String> {
        let r = self.rect();
        if size_of_rect(&r) != self.size {
            return Err("the window changed size, so positions from the last screenshot no longer fit".into());
        }
        let (sx, sy) = self.screen(x as f64, y as f64);
        if self.real && !self.reaches(sx, sy) {
            let inside = sx >= r.left && sx < r.right && sy >= r.top && sy < r.bottom;
            return Err(if inside {
                format!("another program's window covers {x},{y}")
            } else {
                format!("{x},{y} is outside the window")
            });
        }
        Ok((sx, sy))
    }

    fn click(&self, at: &Place, right: bool, double: bool) -> Result<(), String> {
        let (px, py) = self.locate(at)?;
        if self.real {
            let (down, up) = if right { (0x0008, 0x0010) } else { (0x0002, 0x0004) };
            unsafe {
                SetCursorPos(px, py);
            }
            thread::sleep(Duration::from_millis(40));
            for _ in 0..if double { 2 } else { 1 } {
                send_mouse(down);
                thread::sleep(Duration::from_millis(50));
                send_mouse(up);
                thread::sleep(Duration::from_millis(50));
            }
            return Ok(());
        }
        let (down, held): (UINT, WPARAM) = if right { (0x204, 2) } else { (0x201, 1) };
        let (h, cx, cy) = target_child(self.top, px, py);
        let lp = make_lparam(cx, cy);
        unsafe {
            PostMessageW(h, 0x200, 0, lp);
            thread::sleep(Duration::from_millis(30));
            // Again: the real pointer is elsewhere, so games have been told that the mouse left.
            PostMessageW(h, 0x200, 0, lp);
            PostMessageW(h, down, held, lp);
            thread::sleep(Duration::from_millis(60));
            PostMessageW(h, down + 1, 0, lp);
            if double {
                thread::sleep(Duration::from_millis(60));
                PostMessageW(h, down + 2, held, lp);
                thread::sleep(Duration::from_millis(40));
                PostMessageW(h, down + 1, 0, lp);
            }
        }
        Ok(())
    }

    fn drag(&self, (x, y): (i32, i32), (x2, y2): (i32, i32), right: bool) -> Result<(), String> {
        let (px, py) = self.point(x, y)?;
        let steps = ((((x2 - x) as f64).hypot((y2 - y) as f64) / 6.0) as usize).clamp(16, 120);
        let along = |step: usize| {
            let t = step as f64 / steps as f64;
            self.screen(x as f64 + (x2 - x) as f64 * t, y as f64 + (y2 - y) as f64 * t)
        };
        if self.real {
            let (down, up) = if right { (0x0008, 0x0010) } else { (0x0002, 0x0004) };
            unsafe {
                SetCursorPos(px, py);
            }
            thread::sleep(Duration::from_millis(40));
            send_mouse(down);
            for step in 1..=steps {
                if !owns_foreground(self.top) {
                    send_mouse(up);
                    return Err("the window lost focus in the middle of the drag".into());
                }
                let (mx, my) = along(step);
                unsafe {
                    SetCursorPos(mx, my);
                }
                send_mouse(0x0001);
                thread::sleep(Duration::from_millis(12));
            }
            send_mouse(up);
            return Ok(());
        }
        let (down, held): (UINT, WPARAM) = if right { (0x204, 2) } else { (0x201, 1) };
        let (h, cx, cy) = target_child(self.top, px, py);
        let local = |(mx, my): (i32, i32)| make_lparam(mx + cx - px, my + cy - py);
        unsafe {
            PostMessageW(h, 0x200, 0, make_lparam(cx, cy));
            thread::sleep(Duration::from_millis(30));
            PostMessageW(h, 0x200, 0, make_lparam(cx, cy));
            PostMessageW(h, down, held, make_lparam(cx, cy));
            for step in 1..=steps {
                PostMessageW(h, 0x200, held, local(along(step)));
                thread::sleep(Duration::from_millis(12));
            }
            PostMessageW(h, down + 1, 0, local(along(steps)));
        }
        Ok(())
    }

    fn scroll(&self, at: &Place, dx: i32, dy: i32) -> Result<(), String> {
        let (px, py) = self.locate(at)?;
        if self.real {
            unsafe {
                SetCursorPos(px, py);
            }
            send_mouse(0x0001);
            thread::sleep(Duration::from_millis(40));
        }
        let (h, _, _) = target_child(self.top, px, py);
        // Windows counts up and right as positive.
        for (amount, flag, msg, sign) in [(dy, 0x0800, 0x20A, -1), (dx, 0x1000, 0x20E, 1)] {
            for _ in 0..amount.abs() {
                let delta = 120 * amount.signum() * sign;
                if self.real {
                    if !owns_foreground(self.top) {
                        return Err("the window lost focus while scrolling".into());
                    }
                    send_mouse_data(flag, delta);
                } else {
                    unsafe {
                        PostMessageW(h, msg, ((delta & 0xFFFF) << 16) as u32 as WPARAM, make_lparam(px, py));
                    }
                }
                thread::sleep(Duration::from_millis(30));
            }
        }
        Ok(())
    }

    /// `mods`: 1 ctrl, 2 shift, 4 alt.
    fn key(&self, vk: u16, mods: u8) -> Result<(), String> {
        let held: Vec<u16> = [(1, 0x11), (2, 0x10), (4, 0x12)]
            .iter()
            .filter(|(bit, _)| mods & bit != 0)
            .map(|&(_, k)| k)
            .collect();
        if self.real {
            for &m in &held {
                send_key(m, false);
                thread::sleep(Duration::from_millis(15));
            }
            send_key(vk, false);
            thread::sleep(Duration::from_millis(40));
            send_key(vk, true);
            for &m in held.iter().rev() {
                thread::sleep(Duration::from_millis(15));
                send_key(m, true);
            }
            return Ok(());
        }
        if !held.is_empty() {
            return Err("key combinations only work with the window in front, and Windows did not allow that".into());
        }
        let h = self.keyboard_goes_to();
        let mut lp = 1 | ((unsafe { MapVirtualKeyW(vk as UINT, 0) } as i64) << 16);
        if is_extended(vk) {
            lp |= 1 << 24;
        }
        unsafe {
            PostMessageW(h, 0x100, vk as WPARAM, lp as LPARAM);
            thread::sleep(Duration::from_millis(40));
            PostMessageW(h, 0x101, vk as WPARAM, (lp | 0xC000_0000) as LPARAM);
        }
        Ok(())
    }

    /// Sets the text directly where the control allows it, else selects what is there and types over it.
    fn fill(&self, at: &Place, text: &str) -> Result<(), String> {
        if let Place::Control { id, role, name } = at {
            let (_, c) = self.control(id, role, name)?;
            if c.set_text(text)? {
                return Ok(());
            }
            if c.role != "text box" {
                return Err(format!("{} did not take that text", c.describe()));
            }
        }
        if !self.real {
            return Err("replacing text here needs the window in front, and Windows did not allow that".into());
        }
        self.click(at, false, false)?;
        // Not Ctrl+A: older Windows text boxes ignore it.
        self.key(0x24, 1)?;
        self.key(0x23, 1 | 2)?;
        self.key(0x2E, 0)?;
        self.text(text)
    }

    fn text(&self, text: &str) -> Result<(), String> {
        let posted_to = if self.real { std::ptr::null_mut() } else { self.keyboard_goes_to() };
        for (typed, ch) in text.chars().enumerate() {
            // Checked for every character: the rest must not end up in someone's other window.
            if self.real && !owns_foreground(self.top) {
                return Err(format!(
                    "the window lost focus while typing; {typed} of {} characters were typed",
                    text.chars().count()
                ));
            }
            for &unit in ch.encode_utf16(&mut [0; 2]).iter() {
                if self.real {
                    send_unicode_char(unit);
                } else {
                    unsafe {
                        PostMessageW(posted_to, 0x102, unit as WPARAM, 1);
                    }
                }
            }
            thread::sleep(Duration::from_millis(15));
        }
        Ok(())
    }
}

/// `otto-helper input <pid> <actions_b64> [mode] [window_handle]`: prints `NOWINDOW`, or
/// `OK <actions done> <real|post> <why it stopped early>`.
pub fn cmd_input(args: &[String]) -> Result<(), String> {
    if args.len() < 2 {
        return Err("usage: input <pid> <actions_b64> [mode] [window_handle]".into());
    }
    let pid: u32 = args[0].parse().map_err(|_| "invalid pid".to_string())?;
    let mode_override = args.get(2).map(|s| s.as_str()).unwrap_or("");
    let raw_bytes = base64_decode(&args[1])?;
    let json = String::from_utf8(raw_bytes).map_err(|e| format!("invalid utf8: {e}"))?;
    let actions = parse_actions_json(&json)?;

    let Some(top) = chosen_window(pid, args.get(3)) else {
        println!("NOWINDOW");
        return Ok(());
    };

    let try_real = mode_override != "post" && takes_real_input();
    if try_real {
        wait_for_pause();
    }
    aware_of_scaling();
    let prev_win = unsafe { GetForegroundWindow() };
    let mut prev_pos = POINT::default();
    unsafe {
        SetThreadDpiAwarenessContext(DPI_PER_MONITOR_V2);
        GetCursorPos(&mut prev_pos);
    }
    match_dpi(top);

    // Before measuring: a minimized window only gets its real size back here.
    let real = try_real && bring_to_front(top);
    let mut target = Target { top, pids: process_tree_pids(&[pid]).0, size: (1, 1), scale: 1.0, real };
    target.size = size_of_rect(&target.rect());
    target.scale = (1024.0 / target.size.0.max(target.size.1) as f64).min(1.0);

    let mut done = 0usize;
    let mut note = String::new();
    for a in &actions {
        let result = target.ready().and_then(|_| match *a {
            Action::Click { ref at, right, double } => target.click(at, right, double),
            Action::Drag { x, y, x2, y2, right } => target.drag((x, y), (x2, y2), right),
            Action::Scroll { ref at, dx, dy } => target.scroll(at, dx, dy),
            Action::Key { vk, mods } => target.key(vk, mods),
            Action::Text { ref text } => target.text(text),
            Action::Fill { ref at, ref text } => target.fill(at, text),
            Action::Wait { ms } => {
                thread::sleep(Duration::from_millis(ms));
                Ok(())
            }
        });
        if let Err(why) = result {
            note = why;
            break;
        }
        done += 1;
        thread::sleep(Duration::from_millis(60));
    }

    if real {
        unsafe {
            SetThreadDpiAwarenessContext(DPI_PER_MONITOR_V2);
            SetCursorPos(prev_pos.x, prev_pos.y);
            // Not if the person already moved on to another window themselves.
            let front = GetForegroundWindow();
            if !prev_win.is_null() && prev_win != top && (front.is_null() || target.is_ours(front)) {
                let _ = bring_to_front(prev_win);
            }
        }
    }

    println!("OK {done} {} {note}", if real { "real" } else { "post" });
    Ok(())
}

/// One line of text for a tab-separated output, at most `max` characters.
fn one_line(s: &str, max: usize) -> String {
    let flat = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max {
        return flat;
    }
    flat.chars().take(max - 3).chain("...".chars()).collect()
}

/// `otto-helper controls <pid> [window_handle]`: one line per control,
/// `id\trole\tname\tvalue\tstate\tx y w h` in screenshot pixels.
pub fn cmd_controls(args: &[String]) -> Result<(), String> {
    let pid: u32 = args.first().and_then(|s| s.parse().ok()).ok_or("usage: controls <pid> [window_handle]")?;
    let Some(hwnd) = chosen_window(pid, args.get(1)) else {
        return Ok(());
    };
    aware_of_scaling();
    match_dpi(hwnd);
    let mut r = RECT::default();
    unsafe {
        GetWindowRect(hwnd, &mut r);
    }
    let (w, h) = size_of_rect(&r);
    let scale = (1024.0 / w.max(h) as f64).min(1.0);
    for c in read_controls(hwnd, is_chromium(hwnd))? {
        let state: Vec<&str> = [
            (!c.enabled, "disabled"),
            (c.focused, "focused"),
            (c.checked == Some(true), "on"),
            (c.checked == Some(false), "off"),
            (c.selected, "selected"),
            (c.offscreen, "offscreen"),
        ]
        .iter()
        .filter(|s| s.0)
        .map(|s| s.1)
        .collect();
        let place = control_rect(hwnd, &c);
        let at = |v: i32, from: i32| ((v - from) as f64 * scale) as i32;
        println!(
            "{}\t{}\t{}\t{}\t{}\t{} {} {} {}",
            c.id,
            c.role,
            one_line(&c.name, 80),
            one_line(&c.value, 80),
            state.join(","),
            at(place.left, r.left),
            at(place.top, r.top),
            at(place.right, place.left),
            at(place.bottom, place.top)
        );
    }
    Ok(())
}

// ---- Native Windows OS control subcommands (no PowerShell spawn overhead) ----

struct AllWinCtx {
    found: Vec<(u32, HWND, String)>,
}

unsafe extern "system" fn enum_all_visible(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam as *mut AllWinCtx);
    if IsWindowVisible(hwnd) == 0 {
        return 1;
    }
    let len = GetWindowTextLengthW(hwnd);
    if len <= 0 {
        return 1;
    }
    let mut buf = vec![0u16; (len as usize) + 1];
    let got = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
    if got <= 0 {
        return 1;
    }
    let title = String::from_utf16_lossy(&buf[..got as usize]).trim().to_string();
    if title.is_empty() {
        return 1;
    }
    let mut pid: DWORD = 0;
    GetWindowThreadProcessId(hwnd, &mut pid);
    ctx.found.push((pid, hwnd, title));
    1
}

fn list_all_visible_windows() -> Vec<(u32, HWND, String, String)> {
    let (_, names) = process_tree_pids(&[]);
    let mut ctx = AllWinCtx { found: Vec::new() };
    unsafe {
        EnumWindows(enum_all_visible, (&mut ctx as *mut AllWinCtx) as LPARAM);
    }
    ctx.found
        .into_iter()
        .map(|(pid, hwnd, title)| {
            let pname = process_name_for(pid, &names);
            (pid, hwnd, pname, title)
        })
        .collect()
}

/// `otto-helper os <key|list-windows|window|minimize-all> ...`
pub fn cmd_os(args: &[String]) -> Result<(), String> {
    if args.is_empty() {
        return Err("usage: os <key|list-windows|window|minimize-all> ...".into());
    }
    match args[0].as_str() {
        "key" => {
            if args.len() < 2 {
                return Err("usage: os key <vk> [repeats]".into());
            }
            let vk: u16 = args[1].parse().map_err(|_| "invalid vk".to_string())?;
            let repeats: usize = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(1).clamp(1, 25);
            for _ in 0..repeats {
                send_key(vk, false);
                send_key(vk, true);
                if repeats > 1 {
                    thread::sleep(Duration::from_millis(12));
                }
            }
            println!("OK");
            Ok(())
        }
        "minimize-all" => {
            // Send Win+M via SendInput
            send_key(0x5B, false); // VK_LWIN down
            send_key(0x4D, false); // 'M' down
            send_key(0x4D, true);  // 'M' up
            send_key(0x5B, true);  // VK_LWIN up
            println!("OK");
            Ok(())
        }
        "list-windows" => {
            let wins = list_all_visible_windows();
            for (_, _, pname, title) in wins.into_iter().take(20) {
                println!("{pname}: {}", title.replace(['\r', '\n'], " "));
            }
            Ok(())
        }
        "window" => {
            if args.len() < 3 {
                return Err("usage: os window <focus|minimize|maximize|close> <query>".into());
            }
            let action = args[1].as_str();
            let q = args[2..].join(" ").to_lowercase();
            let wins = list_all_visible_windows();
            let hit = wins
                .into_iter()
                .find(|(_, _, pname, title)| pname.to_lowercase().contains(&q) || title.to_lowercase().contains(&q));
            let Some((_, hwnd, pname, title)) = hit else {
                println!("NOT_FOUND");
                return Ok(());
            };
            match action {
                "close" => {
                    unsafe {
                        PostMessageW(hwnd, 0x0010, 0, 0); // WM_CLOSE
                    }
                    println!("Closed {pname} ({title})");
                }
                "minimize" => {
                    unsafe {
                        ShowWindow(hwnd, 6); // SW_MINIMIZE
                    }
                    println!("minimize: {pname} — {title}");
                }
                "maximize" => {
                    unsafe {
                        ShowWindow(hwnd, 3); // SW_MAXIMIZE
                    }
                    println!("maximize: {pname} — {title}");
                }
                "focus" => {
                    let _ = bring_to_front(hwnd);
                    println!("focus: {pname} — {title}");
                }
                other => return Err(format!("unknown window action: {other}")),
            }
            Ok(())
        }
        other => Err(format!("unknown os subcommand: {other}")),
    }
}

/// A process to end. The open handle also keeps Windows from giving its number to another program.
struct Doomed {
    pid: DWORD,
    handle: HANDLE,
    created: u64,
}

impl Doomed {
    fn open(pid: DWORD) -> Option<Doomed> {
        if pid <= 4 || pid == std::process::id() {
            return None;
        }
        unsafe {
            let handle = OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid);
            if handle.is_null() {
                return None;
            }
            let (mut made, mut exit_t, mut kern, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
            if GetProcessTimes(handle, &mut made, &mut exit_t, &mut kern, &mut user) == 0 {
                CloseHandle(handle);
                return None;
            }
            Some(Doomed { pid, handle, created: ((made.dw_high_date_time as u64) << 32) | made.dw_low_date_time as u64 })
        }
    }
}

impl Drop for Doomed {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.handle);
        }
    }
}

/// Every running process with the number of the one that started it.
fn all_parents() -> Vec<(DWORD, DWORD)> {
    let mut out = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE || snap.is_null() {
            return out;
        }
        let mut entry: PROCESSENTRY32W = zeroed();
        entry.dw_size = size_of::<PROCESSENTRY32W>() as DWORD;
        let mut more = Process32FirstW(snap, &mut entry) != 0;
        while more {
            out.push((entry.th32_process_id, entry.th32_parent_process_id));
            more = Process32NextW(snap, &mut entry) != 0;
        }
        CloseHandle(snap);
    }
    out
}

/// `otto-helper stop <pid>`: ends a program and everything it started, and waits until they are gone.
/// taskkill asks a Windows service for the list first, which can refuse ("Call cancelled") on a busy PC.
pub fn cmd_stop(args: &[String]) -> Result<(), String> {
    let pid: DWORD = args.first().and_then(|s| s.parse().ok()).ok_or("usage: stop <pid>")?;
    let mut tree = vec![Doomed::open(pid).ok_or_else(|| format!("cannot open process {pid}"))?];
    let mut ended = 0;
    // Again until nothing new turns up: a program may start another just before it ends.
    while ended < tree.len() {
        for p in &tree[ended..] {
            unsafe {
                TerminateProcess(p.handle, 1);
            }
        }
        ended = tree.len();
        let all = all_parents();
        let mut i = 0;
        while i < tree.len() {
            let (pid, created) = (tree[i].pid, tree[i].created);
            for &(child, parent) in &all {
                if parent != pid || tree.iter().any(|p| p.pid == child) {
                    continue;
                }
                // Older than its parent: that number belonged to another program back then.
                if let Some(found) = Doomed::open(child).filter(|c| c.created >= created) {
                    tree.push(found);
                }
            }
            i += 1;
        }
    }
    let left = tree.iter().filter(|p| unsafe { WaitForSingleObject(p.handle, 2000) } != 0).count();
    if left > 0 {
        return Err(format!("{left} of {} did not end", tree.len()));
    }
    println!("OK {}", tree.len());
    Ok(())
}

/// Native Win32 orphan child lookup: `orphans <parent_pid> [since_filetime_utc]`.
/// Replaces slow PowerShell `Get-CimInstance Win32_Process` (~500-1500ms) with a <2ms Toolhelp32 scan.
pub fn cmd_orphans(args: &[String]) -> Result<(), String> {
    if args.is_empty() {
        return Err("usage: orphans <parent_pid> [since_filetime_utc]".into());
    }
    let parent_pid: DWORD = args[0]
        .parse()
        .map_err(|_| format!("invalid parent pid: {}", args[0]))?;
    if parent_pid == 0 {
        return Err("parent_pid must be > 0".into());
    }
    let since_ft: u64 = match args.get(1) {
        Some(s) => s
            .parse::<u64>()
            .map_err(|_| format!("invalid since_filetime_utc: {}", s))?,
        None => 0,
    };

    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE || snap.is_null() {
            return Err("CreateToolhelp32Snapshot failed".into());
        }
        let mut entry: PROCESSENTRY32W = zeroed();
        entry.dw_size = size_of::<PROCESSENTRY32W>() as DWORD;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                if entry.th32_parent_process_id == parent_pid && entry.th32_process_id != 0 {
                    let nul = entry
                        .sz_exe_file
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(entry.sz_exe_file.len());
                    let exe_name = String::from_utf16_lossy(&entry.sz_exe_file[..nul]);
                    if !exe_name.eq_ignore_ascii_case("conhost.exe") {
                        // Fail closed when since_ft > 0: only match processes whose creation time
                        // we could verify is >= since_ft (protects against PID reuse / uninspectable SYSTEM procs).
                        let mut ok = since_ft == 0;
                        if since_ft > 0 {
                            let h = OpenProcess(
                                PROCESS_QUERY_LIMITED_INFORMATION,
                                0,
                                entry.th32_process_id,
                            );
                            if !h.is_null() {
                                let mut created = FILETIME::default();
                                let mut exit_t = FILETIME::default();
                                let mut kern = FILETIME::default();
                                let mut user = FILETIME::default();
                                if GetProcessTimes(h, &mut created, &mut exit_t, &mut kern, &mut user) != 0 {
                                    let ft = ((created.dw_high_date_time as u64) << 32)
                                        | (created.dw_low_date_time as u64);
                                    if ft >= since_ft {
                                        ok = true;
                                    }
                                }
                                CloseHandle(h);
                            }
                        }
                        if ok {
                            println!("{}", entry.th32_process_id);
                        }
                    }
                }
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
    }
    Ok(())
}
