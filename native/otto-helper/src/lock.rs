//! `lock [--keep-open] --write <dir>... [--protect <path>...] [--never <dir>...] -- <exe> [args...]`
//! `mark [--never <dir>] <dir>` / `unlock <dir>`: set or remove the low label on a whole folder
//!
//! Runs a command at Windows' low integrity level: it can read what the user can read, but write only to
//! folders that carry the low label. `--write` folders get that label. `--protect` paths inside them keep
//! the normal level, and are held open so they cannot be renamed and replaced either. Everything the
//! command starts is in one job, which ends with this process.
//!
//! Not covered: reading files, the network, and AppData\LocalLow (writable at this level by design).

use std::ffi::c_void;
use std::mem::{size_of, zeroed};
use std::os::windows::ffi::OsStrExt;
use std::path::{Component, Path, PathBuf, Prefix};
use std::ptr::{null, null_mut};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::Security::Authorization::*;
use windows_sys::Win32::Security::*;
use windows_sys::Win32::Storage::FileSystem::*;
use windows_sys::Win32::System::Console::*;
use windows_sys::Win32::System::JobObjects::*;
use windows_sys::Win32::System::Threading::*;

const LOW: &str = "S:(ML;OICI;NW;;;LW)";
const MEDIUM: &str = "S:(ML;OICI;NW;;;ME)";
const LOW_RID: u32 = 0x1000;
const MEDIUM_RID: u32 = 0x2000;
const LABEL_ACE: u8 = 0x11;
const STAYS_OPEN: &str = "[The command started a program that stays open (it kept running after the command returned); Otto closed it. Launch programs that stay open with start_process.]";

fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
    s.encode_wide().chain([0]).collect()
}

fn check(ok: i32, what: &str) -> Result<(), String> {
    if ok != 0 {
        return Ok(());
    }
    Err(format!("{what} failed (Windows error {})", unsafe { GetLastError() }))
}

/// Lower case, no `\\?\`, links resolved: safe to compare.
fn real(path: &Path) -> Result<PathBuf, String> {
    let full = std::fs::canonicalize(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let text = full.to_string_lossy().to_lowercase();
    Ok(PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(&text)))
}

/// Unlocking the home folder or a drive would defeat the lock and relabel the user's whole PC.
fn refuse_broad(dir: &Path, never: &[PathBuf]) -> Result<(), String> {
    let full = real(dir)?;
    let on_drive = matches!(full.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)));
    if !on_drive {
        return Err(format!("{} is not on a local drive, so commands there cannot be locked", dir.display()));
    }
    let too_broad = || Err(format!("{} is too broad to lock commands to. Open a project folder inside it", dir.display()));
    if full.parent().is_none() {
        return too_broad();
    }
    let vars = ["USERPROFILE", "APPDATA", "LOCALAPPDATA", "ProgramData", "SystemRoot", "ProgramFiles", "ProgramFiles(x86)"];
    for v in vars {
        let Some(sys) = std::env::var_os(v).and_then(|p| real(Path::new(&p)).ok()) else { continue };
        if sys.starts_with(&full) || (v.starts_with("ProgramFiles") || v == "SystemRoot") && full.starts_with(&sys) {
            return too_broad();
        }
    }
    for n in never.iter().filter_map(|p| real(p).ok()) {
        if n.starts_with(&full) {
            return too_broad();
        }
    }
    Ok(())
}

/// The path's integrity label as (level, flags), or None when it has none.
unsafe fn label_of(path: &Path) -> Option<(u32, u8)> {
    let (mut sacl, mut sd): (*mut ACL, _) = (null_mut(), null_mut());
    let name = wide(path.as_os_str());
    if GetNamedSecurityInfoW(name.as_ptr(), SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, null_mut(), null_mut(), null_mut(), &mut sacl, &mut sd) != 0 {
        return None;
    }
    let mut found = None;
    let mut ace: *mut c_void = null_mut();
    if !sacl.is_null() && (*sacl).AceCount > 0 && GetAce(sacl, 0, &mut ace) != 0 {
        let head = &*(ace as *const ACE_HEADER);
        if head.AceType == LABEL_ACE {
            let sid = &(*(ace as *const SYSTEM_MANDATORY_LABEL_ACE)).SidStart as *const u32 as PSID;
            found = Some((*GetSidSubAuthority(sid, 0), head.AceFlags));
        }
    }
    LocalFree(sd);
    found
}

/// Low, and passed on to new files and folders inside.
unsafe fn is_low(dir: &Path) -> bool {
    matches!(label_of(dir), Some((LOW_RID, flags)) if flags & 3 == 3)
}

/// Windows passes the change on to everything inside. `None` removes the label.
unsafe fn set_label(path: &Path, label: Option<&str>) -> Result<(), String> {
    let mut sd = null_mut();
    let mut sacl: *mut ACL = null_mut();
    let mut empty: ACL = zeroed();
    if let Some(text) = label {
        let (mut present, mut defaulted) = (0, 0);
        check(ConvertStringSecurityDescriptorToSecurityDescriptorW(wide(text.as_ref()).as_ptr(), SDDL_REVISION_1, &mut sd, null_mut()), "label")?;
        check(GetSecurityDescriptorSacl(sd, &mut present, &mut sacl, &mut defaulted), "label")?;
    } else {
        check(InitializeAcl(&mut empty, size_of::<ACL>() as u32, ACL_REVISION), "label")?;
        sacl = &mut empty;
    }
    let name = wide(path.as_os_str());
    let code = SetNamedSecurityInfoW(name.as_ptr() as *mut u16, SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, null_mut(), null_mut(), null(), sacl);
    LocalFree(sd);
    if code != 0 {
        return Err(format!("could not set permissions on {} (Windows error {code})", path.display()));
    }
    Ok(())
}

/// Held open without delete sharing: nobody can rename, delete or replace it meanwhile.
unsafe fn hold(path: &Path) -> Result<HANDLE, String> {
    let name = wide(path.as_os_str());
    let h = CreateFileW(name.as_ptr(), FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY, FILE_SHARE_READ | FILE_SHARE_WRITE, null(), OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, null_mut());
    if h == INVALID_HANDLE_VALUE {
        return Err(format!("could not protect {} (Windows error {})", path.display(), GetLastError()));
    }
    Ok(h)
}

/// Quotes one argument the way Windows programs split them again.
fn quote(arg: &str) -> String {
    if !arg.is_empty() && !arg.contains([' ', '\t', '\n', '"']) {
        return arg.to_string();
    }
    let mut out = String::from('"');
    let mut slashes = 0;
    for c in arg.chars() {
        if c == '\\' {
            slashes += 1;
            continue;
        }
        out.push_str(&"\\".repeat(if c == '"' { slashes * 2 + 1 } else { slashes }));
        slashes = 0;
        out.push(c);
    }
    out.push_str(&"\\".repeat(slashes * 2));
    out.push('"');
    out
}

/// When Otto runs as administrator, new objects belong to, and are open to, only administrators. The
/// command no longer is one, so it could not even open its own process. Give them to the user instead.
unsafe fn own_objects_as_user(own: HANDLE, token: HANDLE) -> Result<(), String> {
    let mut size = 0;
    GetTokenInformation(own, TokenUser, null_mut(), 0, &mut size);
    let mut buf = vec![0u64; size as usize / 8 + 1];
    check(GetTokenInformation(own, TokenUser, buf.as_mut_ptr() as *mut c_void, size, &mut size), "reading the user")?;
    let user = (*(buf.as_ptr() as *const TOKEN_USER)).User.Sid;
    let owner = TOKEN_OWNER { Owner: user };
    check(SetTokenInformation(token, TokenOwner, &owner as *const _ as *const c_void, size_of::<TOKEN_OWNER>() as u32), "setting the owner")?;

    let mut system = null_mut();
    check(ConvertStringSidToSidW(wide("S-1-5-18".as_ref()).as_ptr(), &mut system), "system account")?;
    let entries = [user, system].map(|sid| {
        let mut e: EXPLICIT_ACCESS_W = zeroed();
        e.grfAccessPermissions = GENERIC_ALL;
        e.grfAccessMode = GRANT_ACCESS;
        e.Trustee.TrusteeForm = TRUSTEE_IS_SID;
        e.Trustee.ptstrName = sid as *mut u16;
        e
    });
    let mut dacl = null_mut();
    if SetEntriesInAclW(2, entries.as_ptr(), null(), &mut dacl) != 0 {
        return Err("could not set default permissions".into());
    }
    let default = TOKEN_DEFAULT_DACL { DefaultDacl: dacl };
    check(SetTokenInformation(token, TokenDefaultDacl, &default as *const _ as *const c_void, size_of::<TOKEN_DEFAULT_DACL>() as u32), "setting default permissions")
}

unsafe fn low_token() -> Result<HANDLE, String> {
    let (mut own, mut token) = (null_mut(), null_mut());
    check(OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &mut own), "reading the user's token")?;
    // Also drops administrator rights, should Otto itself run as administrator.
    check(CreateRestrictedToken(own, DISABLE_MAX_PRIVILEGE | LUA_TOKEN, 0, null(), 0, null(), 0, null(), &mut token), "creating the token")?;
    own_objects_as_user(own, token)?;
    let mut sid = null_mut();
    check(ConvertStringSidToSidW(wide("S-1-16-4096".as_ref()).as_ptr(), &mut sid), "level")?;
    let label = TOKEN_MANDATORY_LABEL { Label: SID_AND_ATTRIBUTES { Sid: sid, Attributes: 0x20 } };
    let size = size_of::<TOKEN_MANDATORY_LABEL>() as u32 + GetLengthSid(sid);
    check(SetTokenInformation(token, TokenIntegrityLevel, &label as *const _ as *const c_void, size), "lowering the level")?;
    Ok(token)
}

unsafe fn active(job: HANDLE) -> u32 {
    let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = zeroed();
    let size = size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32;
    if QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &mut info as *mut _ as *mut c_void, size, null_mut()) == 0 {
        return 0;
    }
    info.ActiveProcesses
}

pub fn cmd_lock(args: &[String]) -> Result<i32, String> {
    let (mut write, mut protect, mut never, mut keep_open) = (Vec::new(), Vec::new(), Vec::new(), false);
    let mut it = args.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--" => break,
            "--keep-open" => keep_open = true,
            "--write" | "--protect" | "--never" => {
                let p = PathBuf::from(it.next().ok_or(format!("{a} needs a path"))?);
                match a.as_str() {
                    "--write" => write.push(p),
                    "--protect" => protect.push(p),
                    _ => never.push(p),
                }
            }
            _ => return Err(format!("unknown option {a}")),
        }
    }
    let command: Vec<String> = it.map(|a| quote(a)).collect();
    if command.is_empty() {
        return Err("no command given".into());
    }
    for d in &write {
        refuse_broad(d, &never)?;
    }
    unsafe {
        for d in &write {
            if !is_low(d) {
                set_label(d, Some(LOW))?;
            }
        }
        for p in protect.iter().filter(|p| p.symlink_metadata().is_ok()) {
            hold(p)?; // closed when this process ends, after the job is gone
            // Set on the path itself, not passed down from the project folder.
            if !matches!(label_of(p), Some((MEDIUM_RID, flags)) if flags & INHERITED_ACE as u8 == 0) {
                set_label(p, Some(MEDIUM))?;
            }
        }

        let token = low_token()?;
        let job = CreateJobObjectW(null(), null());
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let size = size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32;
        check(SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits as *const _ as *const c_void, size), "creating the job")?;

        let mut si: STARTUPINFOW = zeroed();
        si.cb = size_of::<STARTUPINFOW>() as u32;
        si.dwFlags = STARTF_USESTDHANDLES;
        si.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
        si.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
        si.hStdError = GetStdHandle(STD_ERROR_HANDLE);
        for h in [si.hStdInput, si.hStdOutput, si.hStdError] {
            SetHandleInformation(h, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
        }
        let mut pi: PROCESS_INFORMATION = zeroed();
        let mut line = wide(command.join(" ").as_ref());
        check(CreateProcessAsUserW(token, null(), line.as_mut_ptr(), null(), null(), 1, CREATE_SUSPENDED | CREATE_NO_WINDOW, null(), null(), &si, &mut pi), "starting the command")?;
        if let Err(e) = check(AssignProcessToJobObject(job, pi.hProcess), "locking the command") {
            TerminateProcess(pi.hProcess, 1);
            return Err(e);
        }
        ResumeThread(pi.hThread);
        WaitForSingleObject(pi.hProcess, INFINITE);
        let mut code = 0;
        GetExitCodeProcess(pi.hProcess, &mut code);

        // A program with a window returns control to the shell at once and runs on.
        let ended = Instant::now();
        while active(job) > 0 {
            if !keep_open && ended.elapsed() > Duration::from_secs(2) {
                eprintln!("{STAYS_OPEN}");
                break;
            }
            std::thread::sleep(Duration::from_millis(if keep_open { 250 } else { 20 }));
        }
        Ok(code as i32)
    }
}

/// Always goes through the whole folder: an earlier attempt may have been cut short.
pub fn cmd_mark(args: &[String]) -> Result<(), String> {
    let (never, dir) = match args {
        [flag, never, dir] if flag == "--never" => (vec![PathBuf::from(never)], PathBuf::from(dir)),
        [dir] => (vec![], PathBuf::from(dir)),
        _ => return Err("mark needs a folder".into()),
    };
    refuse_broad(&dir, &never)?;
    unsafe { set_label(&dir, Some(LOW)) }
}

pub fn cmd_unlock(args: &[String]) -> Result<(), String> {
    let dir = PathBuf::from(args.first().ok_or("unlock needs a folder")?);
    refuse_broad(&dir, &[])?;
    unsafe {
        set_label(&dir, None)?;
        let git = dir.join(".git");
        if git.symlink_metadata().is_ok() {
            set_label(&git, None)?;
        }
    }
    Ok(())
}
