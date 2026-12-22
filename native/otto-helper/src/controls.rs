//! The buttons, fields and texts of a window, read through UI Automation (what screen readers use),
//! so a model can pick a control by number instead of guessing pixels. Programs that draw everything
//! themselves (games, most of tkinter) expose nothing here.

use std::collections::HashSet;
use std::time::Duration;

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
    /// The window of its own that older toolkits give every control; null without one.
    pub hwnd: *mut std::ffi::c_void,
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
    if let Some(i) = all.iter().position(|c| !id.is_empty() && c.id == id && c.role != PAGE_TEXT) {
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
                c.role != PAGE_TEXT
                    && (role.is_empty() || c.role == role)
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
/// Text that can be read but not pointed at.
const PAGE_TEXT: &str = "page text";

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

/// Tells an element apart from the others. List items, tabs and menu items of classic Windows controls
/// come without an id: what they are and where they are has to do.
unsafe fn identity(e: &IUIAutomationElement) -> String {
    let id = runtime_id(e);
    if !id.is_empty() {
        return id;
    }
    let r = e.CachedBoundingRectangle().unwrap_or_default();
    format!("{}/{}/{} {} {} {}", e.CachedControlType().unwrap_or_default().0, e.CachedName().unwrap_or_default(), r.left, r.top, r.right, r.bottom)
}

/// Adds the elements not met before. True when some of the list were already there.
unsafe fn add_new(list: &IUIAutomationElementArray, seen: &mut HashSet<String>, elements: &mut Vec<IUIAutomationElement>) -> Result<bool> {
    let mut repeats = false;
    for i in 0..list.Length()?.min(MAX_ELEMENTS) {
        let Ok(e) = list.GetElement(i) else { continue };
        if seen.insert(identity(&e)) {
            elements.push(e);
        } else {
            repeats = true;
        }
    }
    Ok(repeats)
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
            ids.push(identity(&parts.GetElement(n)?));
        }
    }
    Ok(ids)
}

/// Every control of the window, in the order of the program's own tree.
///
/// `wake`: Chromium (Electron, web apps) only builds its list once someone asks, so read again until
/// it stops growing.
pub fn read(hwnd: *mut std::ffi::c_void, wake: bool) -> Result<Vec<Control>> {
    let (mut all, mut documents) = read_once(hwnd)?;
    for _ in 0..if wake { 5 } else { 0 } {
        std::thread::sleep(Duration::from_millis(150));
        let (again, docs) = read_once(hwnd)?;
        let grew = again.len() != all.len();
        (all, documents) = (again, docs);
        if !grew {
            break;
        }
    }
    for d in &documents {
        let _ = unsafe { add_page_text(d, &mut all) };
    }
    name_by_content(&mut all);
    Ok(all)
}

/// The controls, and the documents (web pages) among the window's elements.
fn read_once(hwnd: *mut std::ffi::c_void) -> Result<(Vec<Control>, Vec<IUIAutomationElement>)> {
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
            UIA_NativeWindowHandlePropertyId,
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
        let mut out: Vec<Control> = Vec::new();
        let mut documents = Vec::new();
        let mut seen = HashSet::new();
        let mut elements = Vec::new();
        if add_new(&found, &mut seen, &mut elements)? {
            // Older programs go round in circles while a dropdown is open, and what comes after it is
            // never reached: ask window by window.
            for child in crate::win32::child_windows(hwnd) {
                let Ok(e) = uia.ElementFromHandleBuildCache(HWND(child), &cache) else { continue };
                let parts = e.FindAllBuildCache(TreeScope_Children, &any, &cache);
                if seen.insert(identity(&e)) {
                    elements.push(e);
                }
                if let Ok(parts) = parts {
                    add_new(&parts, &mut seen, &mut elements)?;
                }
            }
        }
        for e in elements {
            let kind = e.CachedControlType().unwrap_or_default();
            if kind == UIA_DocumentControlTypeId {
                documents.push(e);
                continue;
            }
            let Some(role) = role_of(kind) else { continue };
            let rect = e.CachedBoundingRectangle().unwrap_or_default();
            let offscreen = e.CachedIsOffscreen().is_ok_and(|b| b.as_bool());
            let id = identity(&e);
            if frame.contains(&id) || (!offscreen && (rect.right <= rect.left || rect.bottom <= rect.top)) {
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
                hwnd: e.CachedNativeWindowHandle().map(|h| h.0).unwrap_or(std::ptr::null_mut()),
                element: e,
            });
        }
        Ok((out, documents))
    }
}

fn flat(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Electron leaves some texts (plain headings) out of its list of elements, but not out of the
/// document's text: adds what is only there, as "page text" without a position. (Asking where each
/// line is takes 0.3 s per line on a long page.)
unsafe fn add_page_text(document: &IUIAutomationElement, out: &mut Vec<Control>) -> Result<()> {
    let text = document.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)?.DocumentRange()?.GetText(20_000)?;
    // What a text box contains is part of the page's text as well.
    let known: Vec<(String, bool)> = out.iter().flat_map(|c| [(flat(&c.name), c.offscreen), (flat(&c.value), c.offscreen)]).collect();
    for (name, offscreen) in missing_text(&flat(&text.to_string().replace('\u{fffc}', " ")), &known) {
        out.push(Control {
            id: "page".into(),
            role: PAGE_TEXT,
            name,
            value: String::new(),
            enabled: true,
            focused: false,
            checked: None,
            selected: false,
            rect: RECT::default(),
            offscreen,
            hwnd: std::ptr::null_mut(),
            element: document.clone(),
        });
    }
    Ok(())
}

/// The parts of `page` that lie between the `known` names, which come in the same order. Each with
/// whether it is out of view, judged by its neighbours.
fn missing_text(page: &str, known: &[(String, bool)]) -> Vec<(String, bool)> {
    let known: Vec<&(String, bool)> = known.iter().filter(|k| !k.0.is_empty()).collect();
    let mut gaps = Vec::new();
    let mut at = 0;
    let mut hidden = known.first().is_some_and(|k| k.1);
    let mut gap = |part: &str, hidden: bool| {
        if part.chars().any(|c| c.is_alphanumeric()) {
            gaps.push((part.trim().to_string(), hidden));
        }
    };
    for (i, (name, off)) in known.iter().enumerate() {
        // A link and the text inside it: the same words once.
        if i > 0 && known[i - 1].0.contains(name.as_str()) {
            continue;
        }
        let ahead = &page[at..];
        let places = || ahead.match_indices(name.as_str()).map(|(p, _)| p);
        // The same words may also be in a missing part: prefer the place the next name follows on.
        let next = known.get(i + 1).map(|k| k.0.as_str()).unwrap_or("");
        let follows = |p: &usize| !next.is_empty() && ahead[p + name.len()..].trim_start().starts_with(next);
        let Some(p) = places().take(20).find(follows).or_else(|| places().next()) else { continue };
        gap(&ahead[..p], hidden && *off);
        at += p + name.len();
        hidden = *off;
    }
    gap(&page[at..], hidden);
    gaps
}

/// A list item, row or button without a name of its own is known by the text inside it.
fn name_by_content(all: &mut [Control]) {
    let texts: Vec<(RECT, String)> = all.iter().filter(|c| c.role == "text" && !c.offscreen).map(|c| (c.rect, flat(&c.name))).collect();
    for c in all.iter_mut().filter(|c| c.role != "text" && c.name.trim().is_empty() && !c.offscreen) {
        let inside: Vec<&str> = texts
            .iter()
            .filter(|(r, t)| {
                let (x, y) = ((r.left + r.right) / 2, (r.top + r.bottom) / 2);
                !t.is_empty() && x >= c.rect.left && x < c.rect.right && y >= c.rect.top && y < c.rect.bottom
            })
            .map(|(_, t)| t.as_str())
            .collect();
        c.name = inside.join(" ").chars().take(80).collect();
    }
}

#[cfg(test)]
mod tests {
    use super::missing_text;

    fn gaps(page: &str, known: &[&str]) -> Vec<String> {
        let known: Vec<_> = known.iter().map(|k| (k.to_string(), false)).collect();
        missing_text(page, &known).into_iter().map(|g| g.0).collect()
    }

    #[test]
    fn finds_what_the_list_leaves_out() {
        let page = "Clicks: 0 Clicks: 5 Plain heading Paragraph bold end Go Help";
        let known = ["Clicks:", "5", "Paragraph", "bold", "end", "Go", "Help", "Help"];
        assert_eq!(gaps(page, &known), ["Clicks: 0", "Plain heading"]);
        assert!(gaps("Todo Add Done", &["Todo", "Add", "Not on the page", "Done"]).is_empty());
        assert_eq!(gaps("Only a heading", &[]), ["Only a heading"]);
        assert!(gaps("", &["x"]).is_empty());
        assert_eq!(gaps("\u{e9}t\u{e9} \u{2022} Save", &["Save"]), ["\u{e9}t\u{e9} \u{2022}"]);
    }
}
