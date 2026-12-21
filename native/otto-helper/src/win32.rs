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
const PW_RENDERFULLCONTENT: UINT = 2;
const DIB_RGB_COLORS: UINT = 0;
const BI_RGB: DWORD = 0;
const SW_RESTORE: i32 = 9;
const GA_ROOTOWNER: UINT = 3;
const CWP_SKIPINVISIBLE: UINT = 1;
const CWP_SKIPTRANSPARENT: UINT = 4;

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

/// `otto-helper windows <pid> [pid...]` (prints `pid\tprocessName\ttitle` lines)
pub fn cmd_windows(args: &[String]) -> Result<(), String> {
    if args.is_empty() {
        return Err("usage: windows <pid> [pid...]".into());
    }
    let roots: Vec<u32> = args.iter().filter_map(|s| s.parse::<u32>().ok()).collect();
    if roots.is_empty() {
        return Ok(());
    }
    let (pids, names) = process_tree_pids(&roots);
    let wins = find_windows(pids);
    let mut seen = HashSet::new();
    for (pid, _hwnd, title, _area) in wins {
        let clean = title.replace(['\t', '\r', '\n'], " ");
        if seen.insert((pid, clean.clone())) {
            let name = process_name_for(pid, &names);
            println!("{pid}\t{name}\t{clean}");
        }
    }
    Ok(())
}

/// Bilinear resize from BGRA32 (src_w x src_h) to RGB24 (dst_w x dst_h).
fn resize_bgra_to_rgb(src: &[u8], src_w: usize, src_h: usize, dst_w: usize, dst_h: usize) -> Vec<u8> {
    let mut dst = vec![0u8; dst_w * dst_h * 3];
    if src_w == 0 || src_h == 0 || dst_w == 0 || dst_h == 0 {
        return dst;
    }
    let sx_scale = src_w as f64 / dst_w as f64;
    let sy_scale = src_h as f64 / dst_h as f64;
    for y in 0..dst_h {
        let fy = ((y as f64 + 0.5) * sy_scale - 0.5).clamp(0.0, (src_h - 1) as f64);
        let y0 = fy.floor() as usize;
        let y1 = (y0 + 1).min(src_h - 1);
        let wy = fy - y0 as f64;
        for x in 0..dst_w {
            let fx = ((x as f64 + 0.5) * sx_scale - 0.5).clamp(0.0, (src_w - 1) as f64);
            let x0 = fx.floor() as usize;
            let x1 = (x0 + 1).min(src_w - 1);
            let wx = fx - x0 as f64;

            let idx00 = (y0 * src_w + x0) * 4;
            let idx10 = (y0 * src_w + x1) * 4;
            let idx01 = (y1 * src_w + x0) * 4;
            let idx11 = (y1 * src_w + x1) * 4;

            let w00 = (1.0 - wx) * (1.0 - wy);
            let w10 = wx * (1.0 - wy);
            let w01 = (1.0 - wx) * wy;
            let w11 = wx * wy;

            let b = src[idx00] as f64 * w00 + src[idx10] as f64 * w10 + src[idx01] as f64 * w01 + src[idx11] as f64 * w11;
            let g = src[idx00 + 1] as f64 * w00 + src[idx10 + 1] as f64 * w10 + src[idx01 + 1] as f64 * w01 + src[idx11 + 1] as f64 * w11;
            let r = src[idx00 + 2] as f64 * w00 + src[idx10 + 2] as f64 * w10 + src[idx01 + 2] as f64 * w01 + src[idx11 + 2] as f64 * w11;

            let out_i = (y * dst_w + x) * 3;
            dst[out_i] = r.round().clamp(0.0, 255.0) as u8;
            dst[out_i + 1] = g.round().clamp(0.0, 255.0) as u8;
            dst[out_i + 2] = b.round().clamp(0.0, 255.0) as u8;
        }
    }
    dst
}

fn resize_rgb(src: &[u8], src_w: usize, src_h: usize, dst_w: usize, dst_h: usize) -> Vec<u8> {
    let mut dst = vec![0u8; dst_w * dst_h * 3];
    let sx_scale = src_w as f64 / dst_w as f64;
    let sy_scale = src_h as f64 / dst_h as f64;
    for y in 0..dst_h {
        let fy = ((y as f64 + 0.5) * sy_scale - 0.5).clamp(0.0, (src_h - 1) as f64);
        let y0 = fy.floor() as usize;
        let y1 = (y0 + 1).min(src_h - 1);
        let wy = fy - y0 as f64;
        for x in 0..dst_w {
            let fx = ((x as f64 + 0.5) * sx_scale - 0.5).clamp(0.0, (src_w - 1) as f64);
            let x0 = fx.floor() as usize;
            let x1 = (x0 + 1).min(src_w - 1);
            let wx = fx - x0 as f64;

            let i00 = (y0 * src_w + x0) * 3;
            let i10 = (y0 * src_w + x1) * 3;
            let i01 = (y1 * src_w + x0) * 3;
            let i11 = (y1 * src_w + x1) * 3;
            let w00 = (1.0 - wx) * (1.0 - wy);
            let w10 = wx * (1.0 - wy);
            let w01 = (1.0 - wx) * wy;
            let w11 = wx * wy;

            let oi = (y * dst_w + x) * 3;
            for c in 0..3 {
                let v = src[i00 + c] as f64 * w00 + src[i10 + c] as f64 * w10 + src[i01 + c] as f64 * w01 + src[i11 + c] as f64 * w11;
                dst[oi + c] = v.round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    dst
}

/// `otto-helper capture <pid>`: prints `U:<uniform>`, `S:<48x36 hex>`, then PNG base64.
pub fn cmd_capture(args: &[String]) -> Result<(), String> {
    if args.is_empty() {
        return Err("usage: capture <pid>".into());
    }
    let pid: u32 = args[0].parse().map_err(|_| "invalid pid".to_string())?;
    let Some(hwnd) = find_main_window(pid) else {
        return Ok(());
    };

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
    let out_rgb = resize_bgra_to_rgb(&bgra, w, h, out_w, out_h);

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
    let tiny = resize_rgb(&out_rgb, out_w, out_h, 48, 36);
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

#[derive(Debug)]
enum Action {
    Click { x: i32, y: i32, right: bool, double: bool },
    Drag { x: i32, y: i32, x2: i32, y2: i32, right: bool },
    Key { vk: u16 },
    Text { text: String },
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
        let mut x2 = 0i32;
        let mut y2 = 0i32;
        let mut right = false;
        let mut double = false;
        let mut vk = 0u16;
        let mut ms = 0u64;
        let mut text = String::new();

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
                    "x" => x = num.round() as i32,
                    "y" => y = num.round() as i32,
                    "x2" => x2 = num.round() as i32,
                    "y2" => y2 = num.round() as i32,
                    "vk" => vk = num.round().clamp(0.0, 65535.0) as u16,
                    "ms" => ms = num.round().clamp(0.0, 5000.0) as u64,
                    _ => {}
                }
            }
        }

        match t.as_str() {
            "click" => actions.push(Action::Click { x, y, right, double }),
            "drag" => actions.push(Action::Drag { x, y, x2, y2, right }),
            "key" => actions.push(Action::Key { vk }),
            "text" => actions.push(Action::Text { text }),
            "wait" => actions.push(Action::Wait { ms }),
            _ => {}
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
    let inp = INPUT {
        r#type: 0,
        u: INPUT_UNION {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouse_data: 0,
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

fn send_key(vk: u16, up: bool) {
    let scan = unsafe { MapVirtualKeyW(vk as UINT, 0) } as u16;
    let inp = INPUT {
        r#type: 1,
        u: INPUT_UNION {
            ki: KEYBDINPUT {
                w_vk: vk,
                w_scan: scan,
                dw_flags: if up { 2 } else { 0 },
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

/// `otto-helper input <pid> <actions_b64> [mode]`
pub fn cmd_input(args: &[String]) -> Result<(), String> {
    if args.len() < 2 {
        return Err("usage: input <pid> <actions_b64> [mode]".into());
    }
    let pid: u32 = args[0].parse().map_err(|_| "invalid pid".to_string())?;
    let mode_override = args.get(2).map(|s| s.as_str()).unwrap_or("");
    let raw_bytes = base64_decode(&args[1])?;
    let json = String::from_utf8(raw_bytes).map_err(|e| format!("invalid utf8: {e}"))?;
    let actions = parse_actions_json(&json)?;

    let Some(top) = find_main_window(pid) else {
        println!("NOWINDOW");
        return Ok(());
    };

    let mut r = RECT::default();
    unsafe {
        GetWindowRect(top, &mut r);
    }
    let w = (r.right - r.left).max(1) as f64;
    let hh = (r.bottom - r.top).max(1) as f64;
    let scale = (1024.0 / w.max(hh)).min(1.0);
    let sx = |x: f64| -> i32 { r.left + (x / scale) as i32 };
    let sy = |y: f64| -> i32 { r.top + (y / scale) as i32 };

    let prev_win = unsafe { GetForegroundWindow() };
    let mut prev_pos = POINT::default();
    unsafe {
        GetCursorPos(&mut prev_pos);
    }

    let real = mode_override != "post" && bring_to_front(top);
    let mode = if real { "real" } else { "post" };
    let mut done = 0usize;
    let mut note = "";

    for a in &actions {
        if real && !owns_foreground(top) {
            note = "stopped: the window lost focus (someone else is using the PC)";
            break;
        }
        match *a {
            Action::Click { x, y, right, double } => {
                let down_msg: UINT = if right { 0x204 } else { 0x201 };
                let mk: WPARAM = if right { 2 } else { 1 };
                let mdown: DWORD = if right { 0x0008 } else { 0x0002 };
                let mup: DWORD = if right { 0x0010 } else { 0x0004 };
                if real {
                    unsafe {
                        SetCursorPos(sx(x as f64), sy(y as f64));
                    }
                    thread::sleep(Duration::from_millis(40));
                    let n = if double { 2 } else { 1 };
                    for _ in 0..n {
                        send_mouse(mdown);
                        thread::sleep(Duration::from_millis(50));
                        send_mouse(mup);
                        thread::sleep(Duration::from_millis(50));
                    }
                } else {
                    let (h, cx, cy) = target_child(top, sx(x as f64), sy(y as f64));
                    let lp = make_lparam(cx, cy);
                    unsafe {
                        PostMessageW(h, 0x200, 0, lp);
                        thread::sleep(Duration::from_millis(30));
                        PostMessageW(h, down_msg, mk, lp);
                        thread::sleep(Duration::from_millis(60));
                        PostMessageW(h, down_msg + 1, 0, lp);
                        if double {
                            thread::sleep(Duration::from_millis(60));
                            PostMessageW(h, down_msg + 2, mk, lp);
                            thread::sleep(Duration::from_millis(40));
                            PostMessageW(h, down_msg + 1, 0, lp);
                        }
                    }
                }
            }
            Action::Drag { x, y, x2, y2, right } => {
                let down_msg: UINT = if right { 0x204 } else { 0x201 };
                let mk: WPARAM = if right { 2 } else { 1 };
                let mdown: DWORD = if right { 0x0008 } else { 0x0002 };
                let mup: DWORD = if right { 0x0010 } else { 0x0004 };
                let dist = (((x2 - x) as f64).hypot((y2 - y) as f64) / 6.0) as usize;
                let steps = dist.clamp(16, 120);
                if real {
                    unsafe {
                        SetCursorPos(sx(x as f64), sy(y as f64));
                    }
                    thread::sleep(Duration::from_millis(40));
                    send_mouse(mdown);
                    for step in 1..=steps {
                        let px = x as f64 + (x2 - x) as f64 * (step as f64 / steps as f64);
                        let py = y as f64 + (y2 - y) as f64 * (step as f64 / steps as f64);
                        unsafe {
                            SetCursorPos(sx(px), sy(py));
                        }
                        send_mouse(0x0001);
                        thread::sleep(Duration::from_millis(12));
                    }
                    send_mouse(mup);
                } else {
                    let (h, cx, cy) = target_child(top, sx(x as f64), sy(y as f64));
                    let dx = cx - sx(x as f64);
                    let dy = cy - sy(y as f64);
                    unsafe {
                        PostMessageW(h, 0x200, 0, make_lparam(cx, cy));
                        thread::sleep(Duration::from_millis(30));
                        PostMessageW(h, down_msg, mk, make_lparam(cx, cy));
                        for step in 1..=steps {
                            let px = x as f64 + (x2 - x) as f64 * (step as f64 / steps as f64);
                            let py = y as f64 + (y2 - y) as f64 * (step as f64 / steps as f64);
                            PostMessageW(h, 0x200, mk, make_lparam(sx(px) + dx, sy(py) + dy));
                            thread::sleep(Duration::from_millis(12));
                        }
                        PostMessageW(h, down_msg + 1, 0, make_lparam(sx(x2 as f64) + dx, sy(y2 as f64) + dy));
                    }
                }
            }
            Action::Key { vk } => {
                if real {
                    send_key(vk, false);
                    thread::sleep(Duration::from_millis(40));
                    send_key(vk, true);
                } else {
                    let (h, _, _) = target_child(top, sx(w * scale / 2.0), sy(hh * scale / 2.0));
                    let sc = unsafe { MapVirtualKeyW(vk as UINT, 0) } as isize;
                    unsafe {
                        PostMessageW(h, 0x100, vk as WPARAM, 1 | (sc << 16));
                        if (0x30..=0x5A).contains(&vk) {
                            let lower = (vk as u8 as char).to_ascii_lowercase() as WPARAM;
                            PostMessageW(h, 0x102, lower, 1 | (sc << 16));
                        }
                        thread::sleep(Duration::from_millis(40));
                        let up_lp = (1i64 | ((sc as i64) << 16) | 0xC000_0000i64) as LPARAM;
                        PostMessageW(h, 0x101, vk as WPARAM, up_lp);
                    }
                }
            }
            Action::Text { ref text } => {
                if real {
                    for unit in text.encode_utf16() {
                        send_unicode_char(unit);
                        thread::sleep(Duration::from_millis(15));
                    }
                } else {
                    let (h, _, _) = target_child(top, sx(w * scale / 2.0), sy(hh * scale / 2.0));
                    for unit in text.encode_utf16() {
                        unsafe {
                            PostMessageW(h, 0x102, unit as WPARAM, 1);
                        }
                        thread::sleep(Duration::from_millis(15));
                    }
                }
            }
            Action::Wait { ms } => {
                thread::sleep(Duration::from_millis(ms));
            }
        }
        done += 1;
        thread::sleep(Duration::from_millis(60));
    }

    if real {
        unsafe {
            SetCursorPos(prev_pos.x, prev_pos.y);
            if !prev_win.is_null() && prev_win != top {
                let _ = bring_to_front(prev_win);
            }
        }
    }

    println!("OK {done} {mode} {note}");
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
