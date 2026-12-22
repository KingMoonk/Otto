//! The buttons, fields and texts of a window, read through UI Automation (what screen readers use),
//! so a model can pick a control by number instead of guessing pixels. Programs that draw everything
//! themselves (games, most of tkinter) expose nothing here.

use windows::core::{Interface, Result, BSTR};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, SAFEARRAY, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
use windows::Win32::System::Ole::{SafeArrayDestroy, SafeArrayGetElement, SafeArrayGetLBound, SafeArrayGetUBound};
use windows::Win32::UI::Accessibility::*;

pub struct Control {
    /// Stays the same while the control exists.
    pub id: String,
    pub role: &'static str,
    pub name: String,
    pub value: String,
    pub enabled: bool,
    pub focused: bool,
    /// Some for check boxes and toggles; true when on.
    pub checked: Option<bool>,
    pub selected: bool,
    pub rect: RECT,
    /// Scrolled out of view, further down a page or list.
    pub offscreen: bool,
    element: IUIAutomationElement,
}

impl Control {
    pub fn scroll_into_view(&self) -> bool {
        unsafe {
            self.element
                .GetCurrentPatternAs::<IUIAutomationScrollItemPattern>(UIA_ScrollItemPatternId)
                .and_then(|p| p.ScrollIntoView())
                .is_ok()
        }
    }

    /// Replaces the control's whole text. False when it can't be set this way (or did not take it).
    pub fn set_text(&self, text: &str) -> std::result::Result<bool, String> {
        let same = |a: &str| a.replace("\r\n", "\n") == text.replace("\r\n", "\n");
        unsafe {
            let Ok(p) = self.element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) else { return Ok(false) };
            if p.CurrentIsReadOnly().is_ok_and(|b| b.as_bool()) {
                return Err(format!("{} is read-only", self.describe()));
            }
            if p.SetValue(&BSTR::from(text)).is_err() {
                return Ok(false);
            }
            if self.element.CurrentIsPassword().is_ok_and(|b| b.as_bool()) {
                return Ok(true);
            }
            // The program applies it in its own time.
            for _ in 0..10 {
                if p.CurrentValue().is_ok_and(|v| same(&v.to_string())) {
                    return Ok(true);
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }
        Ok(false)
    }

    pub fn describe(&self) -> String {
        format!("{} \"{}\"", self.role, self.name)
    }
}

/// The control with this id; if it was rebuilt since (web pages do that), or without an id, the only
/// one with that name. `role` narrows down which.
pub fn find(all: &[Control], id: &str, role: &str, name: &str) -> std::result::Result<usize, String> {
    if let Some(i) = all.iter().position(|c| !id.is_empty() && c.id == id) {
        return Ok(i);
    }
    let wanted = name.trim().to_lowercase();
    if wanted.is_empty() {
        return Err("that control is no longer there".into());
    }
    // A label often has the same name as the field it belongs to: the field is meant.
    for (exact, texts) in [(true, false), (true, true), (false, false), (false, true)] {
        let hits: Vec<usize> = (0..all.len())
            .filter(|&i| {
                let c = &all[i];
                let has = c.name.trim().to_lowercase();
                (role.is_empty() || c.role == role)
                    && (texts || c.role != "text")
                    && if exact { has == wanted } else { has.contains(&wanted) }
            })
            .collect();
        match hits.len() {
            0 => continue,
            1 => return Ok(hits[0]),
            n => return Err(format!("{n} controls match \"{}\": use the #number of the right one", name.trim())),
        }
    }
    Err(format!("there is no control called \"{}\"", name.trim()))
}

/// More than this is a huge list or page: reading it all would take seconds.
const MAX_ELEMENTS: i32 = 1500;

fn role_of(kind: UIA_CONTROLTYPE_ID) -> Option<&'static str> {
    #[allow(non_upper_case_globals)]
    Some(match kind {
        UIA_ButtonControlTypeId | UIA_SplitButtonControlTypeId => "button",
        UIA_CheckBoxControlTypeId => "checkbox",
        UIA_RadioButtonControlTypeId => "radio button",
        UIA_EditControlTypeId => "text box",
        UIA_ComboBoxControlTypeId => "dropdown",
        UIA_HyperlinkControlTypeId => "link",
        UIA_ListItemControlTypeId | UIA_DataItemControlTypeId => "list item",
        UIA_MenuItemControlTypeId => "menu item",
        UIA_TabItemControlTypeId => "tab",
        UIA_TreeItemControlTypeId => "tree item",
        UIA_SliderControlTypeId => "slider",
        UIA_SpinnerControlTypeId => "number box",
        UIA_TextControlTypeId => "text",
        _ => return None,
    })
}

unsafe fn runtime_id(e: &IUIAutomationElement) -> String {
    let Ok(array) = e.GetRuntimeId() else { return String::new() };
    let array: *mut SAFEARRAY = array;
    if array.is_null() {
        return String::new();
    }
    let mut parts = Vec::new();
    if let (Ok(from), Ok(to)) = (SafeArrayGetLBound(array, 1), SafeArrayGetUBound(array, 1)) {
        for i in from..=to {
            let mut v = 0i32;
            if SafeArrayGetElement(array, &i, &mut v as *mut i32 as *mut _).is_ok() {
                parts.push(format!("{v:x}"));
            }
        }
    }
    let _ = SafeArrayDestroy(array);
    parts.join(".")
}

/// Minimize, maximize, close and the system menu: the window's frame, not the program.
unsafe fn title_bar_ids(root: &IUIAutomationElement, any: &IUIAutomationCondition, cache: &IUIAutomationCacheRequest) -> Result<Vec<String>> {
    let mut ids = Vec::new();
    let children = root.FindAllBuildCache(TreeScope_Children, any, cache)?;
    for i in 0..children.Length()? {
        let child = children.GetElement(i)?;
        if child.CachedControlType()? != UIA_TitleBarControlTypeId {
            continue;
        }
        let parts = child.FindAllBuildCache(TreeScope_Descendants, any, cache)?;
        for n in 0..parts.Length()? {
            ids.push(runtime_id(&parts.GetElement(n)?));
        }
    }
    Ok(ids)
}

/// Every control of the window, in the order of the program's own tree.
///
/// `wake`: Chromium (Electron, web apps) only builds its list once someone asks, so read again until
/// it stops growing.
pub fn read(hwnd: *mut std::ffi::c_void, wake: bool) -> Result<Vec<Control>> {
    let mut all = read_once(hwnd)?;
    for _ in 0..if wake { 5 } else { 0 } {
        std::thread::sleep(std::time::Duration::from_millis(150));
        let again = read_once(hwnd)?;
        let grew = again.len() != all.len();
        all = again;
        if !grew {
            break;
        }
    }
    Ok(all)
}

fn read_once(hwnd: *mut std::ffi::c_void) -> Result<Vec<Control>> {
    unsafe {
        // Already initialised on this thread is fine.
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let uia: IUIAutomation = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
        if let Ok(limits) = uia.cast::<IUIAutomation2>() {
            // A hung program must not hang Otto.
            let _ = limits.SetConnectionTimeout(2000);
            let _ = limits.SetTransactionTimeout(3000);
            // Setting a text would first wait up to 2 s for the field to get the focus.
            let _ = limits.SetAutoSetFocus(false);
        }
        // Fetch everything in one round trip: asking per property takes seconds on a web page.
        let cache = uia.CreateCacheRequest()?;
        for p in [
            UIA_NamePropertyId,
            UIA_ControlTypePropertyId,
            UIA_BoundingRectanglePropertyId,
            UIA_IsEnabledPropertyId,
            UIA_IsOffscreenPropertyId,
            UIA_HasKeyboardFocusPropertyId,
            UIA_IsPasswordPropertyId,
        ] {
            cache.AddProperty(p)?;
        }
        for p in [UIA_ValuePatternId, UIA_TogglePatternId, UIA_SelectionItemPatternId] {
            cache.AddPattern(p)?;
        }
        for p in [UIA_ValueValuePropertyId, UIA_ToggleToggleStatePropertyId, UIA_SelectionItemIsSelectedPropertyId] {
            cache.AddProperty(p)?;
        }
        let root = uia.ElementFromHandle(HWND(hwnd))?;
        let any = uia.ControlViewCondition()?;
        let found = root.FindAllBuildCache(TreeScope_Descendants, &any, &cache)?;
        let frame = title_bar_ids(&root, &any, &cache).unwrap_or_default();
        let mut out = Vec::new();
        for i in 0..found.Length()?.min(MAX_ELEMENTS) {
            let Ok(e) = found.GetElement(i) else { continue };
            let Some(role) = e.CachedControlType().ok().and_then(role_of) else { continue };
            let rect = e.CachedBoundingRectangle().unwrap_or_default();
            let offscreen = e.CachedIsOffscreen().is_ok_and(|b| b.as_bool());
            let id = runtime_id(&e);
            if id.is_empty() || frame.contains(&id) || (!offscreen && (rect.right <= rect.left || rect.bottom <= rect.top)) {
                continue;
            }
            let secret = e.CachedIsPassword().is_ok_and(|b| b.as_bool());
            // A link's value is its address: long, and its name says enough.
            let value = if role == "link" { String::new() } else { e
                .GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .and_then(|p| p.CachedValue())
                .map(|v| v.to_string())
                .unwrap_or_default() };
            out.push(Control {
                id,
                role,
                name: e.CachedName().map(|n| n.to_string()).unwrap_or_default(),
                value: if secret && !value.is_empty() { "(hidden)".into() } else { value },
                enabled: !e.CachedIsEnabled().is_ok_and(|b| !b.as_bool()),
                focused: e.CachedHasKeyboardFocus().is_ok_and(|b| b.as_bool()),
                checked: e
                    .GetCachedPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
                    .and_then(|p| p.CachedToggleState())
                    .ok()
                    .map(|s| s == ToggleState_On),
                selected: e
                    .GetCachedPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
                    .and_then(|p| p.CachedIsSelected())
                    .is_ok_and(|b| b.as_bool()),
                rect,
                offscreen,
                element: e,
            });
        }
        Ok(out)
    }
}
