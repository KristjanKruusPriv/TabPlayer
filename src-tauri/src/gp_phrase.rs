#[tauri::command]
pub async fn choose_guitar_pro_source_layout(
    window: tauri::WebviewWindow,
    title: String,
) -> Result<tauri::ipc::Response, String> {
    use tauri_plugin_dialog::DialogExt;
    tauri::async_runtime::spawn_blocking(move || {
        let selected = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title(title)
            .add_filter("Guitar Pro", &["gp"])
            .blocking_pick_file();
        let Some(selected) = selected else {
            return Ok(tauri::ipc::Response::new(Vec::<u8>::new()));
        };
        let path = selected.into_path().map_err(|e| e.to_string())?;
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("gp"))
        {
            return Err("Choose the saved Guitar Pro .gp source score.".into());
        }
        let (_, bytes) = crate::intake::read_stable(&path, None, crate::intake::SCORE_LIMIT)?;
        if !bytes.starts_with(b"PK\x03\x04") {
            return Err("Choose the saved Guitar Pro .gp source score.".into());
        }
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GuitarProPasteFilters {
    track_automations: bool,
    master_automations: bool,
    sections: bool,
    diagrams: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GuitarProTempo {
    bpm: f64,
    unit: u8,
    linear: bool,
    visible: bool,
    has_prefix: bool,
}

#[tauri::command]
pub async fn read_guitar_pro_tempo(window: tauri::WebviewWindow) -> Result<GuitarProTempo, String> {
    #[cfg(windows)]
    {
        let caller = window.hwnd().map_err(|e| e.to_string())?.0 as usize;
        tauri::async_runtime::spawn_blocking(move || windows::read_tempo(caller))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Err("The Guitar Pro tempo helper requires Windows.".into())
    }
}

#[tauri::command]
pub async fn read_guitar_pro_phrase(
    window: tauri::WebviewWindow,
    sequence: u32,
    template: Option<Vec<u8>>,
    special: Option<GuitarProPasteFilters>,
) -> Result<tauri::ipc::Response, String> {
    #[cfg(windows)]
    {
        let caller = window.hwnd().map_err(|e| e.to_string())?.0 as usize;
        tauri::async_runtime::spawn_blocking(move || {
            windows::read(
                caller,
                sequence,
                template.as_deref().unwrap_or(windows::TEMPLATE),
                special,
            )
        })
        .await
        .map_err(|e| e.to_string())?
        .map(tauri::ipc::Response::new)
    }
    #[cfg(not(windows))]
    {
        let _ = (window, sequence, template, special);
        Err("The Guitar Pro paste helper requires Windows.".into())
    }
}

#[tauri::command]
pub async fn copy_to_guitar_pro(
    window: tauri::WebviewWindow,
    bytes: Vec<u8>,
    beats: u32,
    all_tracks: bool,
    start_beat: Option<u32>,
) -> Result<u32, String> {
    #[cfg(windows)]
    {
        let caller = window.hwnd().map_err(|e| e.to_string())?.0 as usize;
        tauri::async_runtime::spawn_blocking(move || {
            windows::copy(caller, &bytes, beats, all_tracks, start_beat.unwrap_or(0))
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, bytes, beats, all_tracks, start_beat);
        Err("Copy to Guitar Pro requires Windows.".into())
    }
}

#[cfg(windows)]
mod windows {
    use super::{GuitarProPasteFilters, GuitarProTempo};
    use std::os::windows::ffi::OsStrExt;
    use std::{
        collections::HashSet,
        fs,
        mem::size_of,
        path::{Path, PathBuf},
        ptr,
        sync::Mutex,
        thread,
        time::{Duration, Instant},
    };
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HWND, LPARAM},
        System::{
            DataExchange::GetClipboardOwner,
            Threading::{
                OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
            },
        },
        UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
    };

    static TRANSFER: Mutex<()> = Mutex::new(());
    pub(super) const TEMPLATE: &[u8] =
        include_bytes!("../../src/interchange/fixtures/gp8-clipboard-voice-boundary.gp");

    fn title(hwnd: HWND) -> String {
        let mut buf = [0; 1024];
        let n = unsafe { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        String::from_utf16_lossy(&buf[..n as usize])
    }
    fn class(hwnd: HWND) -> String {
        let mut buf = [0; 128];
        let n = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        String::from_utf16_lossy(&buf[..n as usize])
    }
    fn pid(hwnd: HWND) -> u32 {
        let mut id = 0;
        unsafe { GetWindowThreadProcessId(hwnd, &mut id) };
        id
    }
    fn is_guitar_pro(owner: u32) -> bool {
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, owner) };
        if process.is_null() {
            return false;
        }
        let mut buf = [0; 32768];
        let mut len = buf.len() as u32;
        let ok = unsafe { QueryFullProcessImageNameW(process, 0, buf.as_mut_ptr(), &mut len) };
        unsafe { CloseHandle(process) };
        ok != 0
            && String::from_utf16_lossy(&buf[..len as usize])
                .to_lowercase()
                .ends_with("\\guitarpro.exe")
    }
    fn guitar_pro_window(owner: Option<u32>) -> Result<HWND, String> {
        let mut candidates = (owner, Vec::<HWND>::new());
        unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> i32 {
            let (owner, windows) = unsafe { &mut *(data as *mut (Option<u32>, Vec<HWND>)) };
            if unsafe { IsWindowVisible(hwnd) } != 0
                // Floating instrument views share the score title suffix but belong to its window.
                && unsafe { GetAncestor(hwnd, GA_ROOTOWNER) } == hwnd
                && owner.is_none_or(|id| pid(hwnd) == id)
                && title(hwnd).ends_with(" - Guitar Pro 8")
                && class(hwnd).starts_with("Qt")
                && is_guitar_pro(pid(hwnd))
            {
                windows.push(hwnd);
            }
            1
        }
        unsafe { EnumWindows(Some(collect), &mut candidates as *mut _ as LPARAM) };
        match candidates.1.as_slice() {
            [hwnd] if unsafe { IsWindowEnabled(*hwnd) } != 0 => Ok(*hwnd),
            _ => Err(
                "Open one Guitar Pro 8 score window and close any dialogs before transferring music.".into(),
            ),
        }
    }
    fn wait_for<T>(mut check: impl FnMut() -> Option<T>, message: &str) -> Result<T, String> {
        let end = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(value) = check() {
                return Ok(value);
            }
            if Instant::now() >= end {
                return Err(message.into());
            }
            thread::sleep(Duration::from_millis(40));
        }
    }
    fn foreground(hwnd: HWND) -> bool {
        unsafe { GetForegroundWindow() == hwnd && IsWindowEnabled(hwnd) != 0 }
    }
    fn wait_for_guitar_pro_focus<W: PartialEq>(
        caller: W,
        guitar_pro: W,
        mut active: impl FnMut() -> Option<W>,
        mut request: impl FnMut(),
    ) -> Result<(), String> {
        wait_for(
            || match active() {
                Some(window) if window == guitar_pro => Some(Ok(())),
                Some(window) if window == caller => {
                    request();
                    None
                }
                Some(_) => Some(Err("TabPlayer lost focus.".into())),
                None => None,
            },
            "Windows could not switch to Guitar Pro.",
        )?
    }

    fn switch_to_guitar_pro(caller: HWND, gp: HWND) -> Result<(), String> {
        wait_for_guitar_pro_focus(
            caller,
            gp,
            || {
                let hwnd = unsafe { GetForegroundWindow() };
                (!hwnd.is_null()).then_some(hwnd)
            },
            || {
                if foreground(caller) {
                    unsafe {
                        if IsIconic(gp) != 0 {
                            ShowWindow(gp, SW_RESTORE);
                        }
                        SetForegroundWindow(gp);
                    }
                }
            },
        )?;
        if !foreground(gp) {
            return Err("Guitar Pro lost focus.".into());
        }
        Ok(())
    }

    #[cfg(test)]
    mod foreground_tests {
        use super::wait_for_guitar_pro_focus;
        use std::cell::Cell;

        #[test]
        fn retries_a_declined_switch_while_tabplayer_stays_active() {
            let requests = Cell::new(0);
            let result = wait_for_guitar_pro_focus(
                1,
                2,
                || Some(if requests.get() >= 2 { 2 } else { 1 }),
                || requests.set(requests.get() + 1),
            );
            assert_eq!(result, Ok(()));
            assert_eq!(requests.get(), 2);
        }

        #[test]
        fn stops_when_another_application_takes_focus() {
            let requests = Cell::new(0);
            let result = wait_for_guitar_pro_focus(
                1,
                2,
                || Some(if requests.get() == 0 { 1 } else { 3 }),
                || requests.set(requests.get() + 1),
            );
            assert_eq!(result, Err("TabPlayer lost focus.".into()));
            assert_eq!(requests.get(), 1);
        }
    }
    fn key(vk: u16, flags: u32) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    dwFlags: flags,
                    ..Default::default()
                },
            },
        }
    }
    fn shortcut(hwnd: HWND, vk: u16) -> Result<(), String> {
        send_keys(
            hwnd,
            &[
                key(VK_CONTROL, 0),
                key(vk, 0),
                key(vk, KEYEVENTF_KEYUP),
                key(VK_CONTROL, KEYEVENTF_KEYUP),
            ],
        )
    }
    fn send_keys(hwnd: HWND, events: &[INPUT]) -> Result<(), String> {
        let busy = [VK_CONTROL, VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN]
            .iter()
            .any(|&k| unsafe { GetAsyncKeyState(i32::from(k)) < 0 });
        if busy || !foreground(hwnd) {
            return Err("Guitar Pro lost focus or a modifier key is held.".into());
        }
        if unsafe {
            SendInput(
                events.len() as u32,
                events.as_ptr(),
                size_of::<INPUT>() as i32,
            )
        } != events.len() as u32
        {
            return Err("Windows could not send the Guitar Pro shortcut.".into());
        }
        Ok(())
    }
    fn check_copy(sequence: u32) -> Result<(), String> {
        if crate::midi_clipboard::guitar_pro_copy_sequence() == Some(sequence) {
            Ok(())
        } else {
            Err("The clipboard changed. Copy the Guitar Pro phrase again.".into())
        }
    }

    pub(super) fn read_tempo(caller: usize) -> Result<GuitarProTempo, String> {
        let _lock = TRANSFER
            .try_lock()
            .map_err(|_| "Another Guitar Pro transfer is in progress.")?;
        let gp = guitar_pro_window(None)?;
        let original = title(gp);
        if !original.ends_with(" - Guitar Pro 8") {
            return Err("Open the receiving score in Guitar Pro and place the cursor at the insertion measure.".into());
        }
        let caller = caller as HWND;
        if !foreground(caller) {
            return Err("Bring TabPlayer to the foreground and try again.".into());
        }
        switch_to_guitar_pro(caller, gp)?;
        let result = tempo_editor::capture(gp, &original);
        if foreground(gp) {
            unsafe { SetForegroundWindow(caller) };
            wait_for(
                || foreground(caller).then_some(()),
                "TabPlayer did not regain focus.",
            )?;
        }
        result
    }

    mod tempo_editor {
        use super::*;
        use windows::Win32::{
            Foundation::HWND as AutomationHwnd,
            System::{
                Com::{
                    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
                    CoUninitialize,
                },
                Variant::VARIANT,
            },
            UI::Accessibility::{
                CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationRangeValuePattern,
                IUIAutomationSelectionItemPattern, IUIAutomationTogglePattern,
                IUIAutomationValuePattern, ToggleState_Off, ToggleState_On, TreeScope_Descendants,
                UIA_AutomationIdPropertyId, UIA_ButtonControlTypeId, UIA_CheckBoxControlTypeId,
                UIA_ControlTypePropertyId, UIA_ListItemControlTypeId, UIA_NamePropertyId,
                UIA_RangeValuePatternId, UIA_SelectionItemPatternId, UIA_TogglePatternId,
                UIA_ToolBarControlTypeId, UIA_ValuePatternId,
            },
        };

        struct Apartment;
        impl Drop for Apartment {
            fn drop(&mut self) {
                unsafe { CoUninitialize() };
            }
        }

        fn transport_tempo(buttons: &[String]) -> Option<(u32, f64)> {
            let digits = |s: &str| !s.is_empty() && s.bytes().all(|v| v.is_ascii_digit());
            let time = |s: &str| {
                let s = s.trim();
                s.contains(':') && s.split(':').all(digits)
            };
            // Build 18 exposes the tempo as the sole named button after the elapsed/total clock,
            // between the swing and meter controls. It has no automation ID of its own.
            let mut readings = buttons.windows(6).filter_map(|cluster| {
                let [bar, _, clock, swing, tempo, meter] = cluster else {
                    return None;
                };
                let (bar, total) = bar.split_once('/')?;
                let bar = bar.parse::<u32>().ok()?;
                let total = total.parse::<u32>().ok()?;
                if bar == 0
                    || bar > total
                    || !clock
                        .split_once('/')
                        .is_some_and(|(a, b)| time(a) && time(b))
                    || !swing.is_empty()
                    || !meter.is_empty()
                {
                    return None;
                }
                let normalized = if let Some((whole, fractional)) = tempo.split_once(['.', ',']) {
                    if !digits(whole) || fractional.len() != 1 || !digits(fractional) {
                        return None;
                    }
                    tempo.replace(',', ".")
                } else {
                    if !digits(tempo) {
                        return None;
                    }
                    tempo.clone()
                };
                normalized
                    .parse::<f64>()
                    .ok()
                    .filter(|v| *v > 0.0 && v.is_finite())
                    .map(|bpm| (bar, bpm))
            });
            let bpm = readings.next()?;
            readings.next().is_none().then_some(bpm)
        }

        fn read_transport(automation: &IUIAutomation, gp: HWND) -> Option<(u32, f64)> {
            unsafe {
                let root = automation.ElementFromHandle(AutomationHwnd(gp)).ok()?;
                let toolbar = automation
                    .CreatePropertyCondition(UIA_NamePropertyId, &VARIANT::from("documentToolbar"))
                    .ok()?;
                let toolbar = root.FindFirst(TreeScope_Descendants, &toolbar).ok()?;
                if toolbar.CurrentControlType().ok()? != UIA_ToolBarControlTypeId {
                    return None;
                }
                let button = automation
                    .CreatePropertyCondition(
                        UIA_ControlTypePropertyId,
                        &VARIANT::from(UIA_ButtonControlTypeId.0),
                    )
                    .ok()?;
                let buttons = toolbar.FindAll(TreeScope_Descendants, &button).ok()?;
                let names = (0..buttons.Length().ok()?)
                    .map(|i| Some(buttons.GetElement(i).ok()?.CurrentName().ok()?.to_string()))
                    .collect::<Option<Vec<_>>>()?;
                transport_tempo(&names)
            }
        }

        #[cfg(test)]
        mod tests {
            use super::transport_tempo;

            #[test]
            fn clipboard_transport_tempo_reads_the_position_cluster() {
                for (label, expected) in [
                    ("141.8", Some(141.8)),
                    ("94,5", Some(94.5)),
                    ("64", Some(64.0)),
                    ("50%", None),
                    ("0", None),
                ] {
                    let buttons = [
                        "100%",
                        "1. Guitar",
                        "2/3",
                        "4.0:4.0",
                        "00:02 / 00:04",
                        "",
                        label,
                        "",
                        "",
                        "0",
                    ]
                    .map(String::from);
                    assert_eq!(transport_tempo(&buttons), expected.map(|bpm| (2, bpm)));
                }
                let cluster = ["2/3", "4.0:4.0", "00:02 / 00:04", "", "94.5", ""].map(String::from);
                assert_eq!(transport_tempo(&[cluster.clone(), cluster].concat()), None);
                assert_eq!(
                    transport_tempo(&["1. Guitar", "94.5"].map(String::from)),
                    None
                );
                let first = ["1/3", "4.0:4.0", "00:00 / 00:04", "", "96", ""].map(String::from);
                assert_eq!(transport_tempo(&first), Some((1, 96.0)));
            }
        }

        pub(super) fn capture(gp: HWND, original: &str) -> Result<GuitarProTempo, String> {
            unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok() }
                .map_err(|e| e.to_string())?;
            let _apartment = Apartment;
            let automation: IUIAutomation =
                unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }
                    .map_err(|e| e.to_string())?;
            if title(gp) != original {
                return Err(
                    "Guitar Pro switched scores before reading the destination tempo.".into(),
                );
            }
            let sounding = read_transport(&automation, gp);
            send_keys(gp, &[key(VK_F10, 0), key(VK_F10, KEYEVENTF_KEYUP)])?;
            let (hwnd, root) = wait_for(
                || {
                    let hwnd = unsafe { GetForegroundWindow() };
                    if hwnd == gp
                        || pid(hwnd) != pid(gp)
                        || unsafe { GetAncestor(hwnd, GA_ROOTOWNER) } != gp
                        || title(gp) != original
                    {
                        return None;
                    }
                    let root =
                        unsafe { automation.ElementFromHandle(AutomationHwnd(hwnd)) }.ok()?;
                    let id = unsafe { root.CurrentAutomationId() }.ok()?;
                    (id.to_string() == "MainWindow.AutomationEditorDialog").then_some((hwnd, root))
                },
                "Guitar Pro did not open its Tempo Automation Editor.",
            )?;

            let tempo = read_controls(&automation, &root).ok_or_else(|| {
                "Guitar Pro did not expose the receiving tempo and note unit.".to_owned()
            });
            send_keys(hwnd, &[key(VK_ESCAPE, 0), key(VK_ESCAPE, KEYEVENTF_KEYUP)])?;
            wait_for(
                || (foreground(gp) && title(gp) == original).then_some(()),
                "Guitar Pro did not return to the receiving score.",
            )?;
            let mut tempo = tempo?;
            let (bar, bpm) = sounding
                .filter(|before| Some(*before) == read_transport(&automation, gp))
                .ok_or(
                    "Guitar Pro did not expose a stable tempo and measure at the insertion point.",
                )?;
            tempo.has_prefix = bar > 1;
            if tempo.linear {
                // The graph interpolates in written ticks. The transport reports the audible BPM
                // in the same active note unit.
                tempo.bpm = bpm;
            }
            Ok(tempo)
        }

        fn read_controls(
            automation: &IUIAutomation,
            root: &IUIAutomationElement,
        ) -> Option<GuitarProTempo> {
            let control = |name: &str| unsafe {
                let id = format!("MainWindow.AutomationEditorDialog.controlsWidget.{name}");
                let condition = automation
                    .CreatePropertyCondition(
                        UIA_AutomationIdPropertyId,
                        &VARIANT::from(id.as_str()),
                    )
                    .ok()?;
                root.FindFirst(TreeScope_Descendants, &condition).ok()
            };
            unsafe {
                let spin: IUIAutomationRangeValuePattern = control("tempoSpinBox")?
                    .GetCurrentPatternAs(UIA_RangeValuePatternId)
                    .ok()?;
                let bpm = spin.CurrentValue().ok()?;
                let combo = control("unitComboBox")?;
                let value: IUIAutomationValuePattern =
                    combo.GetCurrentPatternAs(UIA_ValuePatternId).ok()?;
                let current = value.CurrentValue().ok()?;
                let list_items = automation
                    .CreatePropertyCondition(
                        UIA_ControlTypePropertyId,
                        &VARIANT::from(UIA_ListItemControlTypeId.0),
                    )
                    .ok()?;
                let options = combo.FindAll(TreeScope_Descendants, &list_items).ok()?;
                if options.Length().ok()? != 5 || !bpm.is_finite() || bpm <= 0.0 {
                    return None;
                }
                let index = (0..5).find(|index| {
                    options
                        .GetElement(*index)
                        .and_then(|element| element.CurrentName())
                        .ok()
                        .as_ref()
                        == Some(&current)
                })?;
                let progression: IUIAutomationSelectionItemPattern =
                    control("progressiveProgressionRadioButton")?
                        .GetCurrentPatternAs(UIA_SelectionItemPatternId)
                        .ok()?;
                let checkbox = automation
                    .CreatePropertyCondition(
                        UIA_ControlTypePropertyId,
                        &VARIANT::from(UIA_CheckBoxControlTypeId.0),
                    )
                    .ok()?;
                let hide: IUIAutomationTogglePattern = control("hideAutomationSwitchBox")?
                    .FindFirst(TreeScope_Descendants, &checkbox)
                    .ok()?
                    .GetCurrentPatternAs(UIA_TogglePatternId)
                    .ok()?;
                let hidden = hide.CurrentToggleState().ok()?;
                if hidden != ToggleState_On && hidden != ToggleState_Off {
                    return None;
                }
                Some(GuitarProTempo {
                    bpm,
                    unit: (index + 1) as u8,
                    linear: progression.CurrentIsSelected().ok()?.as_bool(),
                    visible: hidden == ToggleState_Off,
                    has_prefix: false,
                })
            }
        }
    }
    fn open_scratch(gp: HWND, path: &Path) -> Result<(), String> {
        shortcut(gp, u16::from(b'O'))?;
        let dialog = wait_for(
            || {
                let h = unsafe { GetForegroundWindow() };
                (pid(h) == pid(gp)
                    && class(h) == "#32770"
                    && unsafe { GetWindow(h, GW_OWNER) } == gp)
                    .then_some(h)
            },
            "Guitar Pro did not open its file picker.",
        )?;
        let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        let mut input = vec![
            key(VK_CONTROL, 0),
            key(u16::from(b'A'), 0),
            key(u16::from(b'A'), KEYEVENTF_KEYUP),
            key(VK_CONTROL, KEYEVENTF_KEYUP),
        ];
        for &character in &name[..name.len() - 1] {
            for flags in [KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP] {
                let mut event = key(0, flags);
                event.Anonymous.ki.wScan = character;
                input.push(event);
            }
        }
        let mut readback = vec![0u16; name.len() + 1];
        let mut focused_edit = ptr::null_mut();
        let mut focused_since = Instant::now();
        let mut attempts = 0;
        let mut last_input = None::<Instant>;
        let mut seen = None;
        // The shell can replace or clear its focused Edit while loading the
        // initial folder. Sending WM_SETTEXT to that control during loading can
        // crash the portable build's picker. Type into its focused filename field.
        let ready = wait_for(
            || {
                if !foreground(dialog) {
                    return None;
                }
                let mut info = GUITHREADINFO {
                    cbSize: size_of::<GUITHREADINFO>() as u32,
                    ..Default::default()
                };
                let thread = unsafe { GetWindowThreadProcessId(dialog, ptr::null_mut()) };
                if unsafe { GetGUIThreadInfo(thread, &mut info) } == 0 {
                    return None;
                }
                let edit = info.hwndFocus;
                if edit.is_null()
                    || class(edit) != "Edit"
                    || unsafe { IsChild(dialog, edit) == 0 || GetDlgCtrlID(edit) != 1148 }
                {
                    focused_edit = ptr::null_mut();
                    seen = None;
                    return None;
                }
                if edit != focused_edit {
                    focused_edit = edit;
                    focused_since = Instant::now();
                    seen = None;
                }
                if focused_since.elapsed() < Duration::from_millis(250) {
                    return None;
                }
                let mut n = 0;
                if unsafe {
                    SendMessageTimeoutW(
                        edit,
                        WM_GETTEXT,
                        readback.len(),
                        readback.as_mut_ptr() as _,
                        SMTO_ABORTIFHUNG,
                        300,
                        &mut n,
                    )
                } == 0
                {
                    return None;
                }
                if n + 1 != name.len() || readback[..name.len()] != name {
                    seen = None;
                    if attempts < 2
                        && last_input
                            .is_none_or(|time| time.elapsed() >= Duration::from_millis(750))
                    {
                        if let Err(message) = send_keys(dialog, &input) {
                            return Some(Err(message));
                        }
                        attempts += 1;
                        last_input = Some(Instant::now());
                    }
                    return None;
                }
                (seen.get_or_insert_with(Instant::now).elapsed() >= Duration::from_millis(250))
                    .then_some(Ok(()))
            },
            "Guitar Pro did not retain the temporary score path.",
        );
        if let Err(message) = ready.and_then(|result| result) {
            if foreground(dialog) && unsafe { GetWindow(dialog, GW_OWNER) } == gp {
                unsafe { PostMessageW(dialog, WM_CLOSE, 0, 0) };
                let _ = wait_for(
                    || foreground(gp).then_some(()),
                    "File picker remained open.",
                );
            }
            return Err(message);
        }
        // Enter commits the shell's typed path; a synthetic IDOK notification
        // can submit just its basename against the old folder.
        send_keys(
            dialog,
            &[key(VK_RETURN, 0), key(VK_RETURN, KEYEVENTF_KEYUP)],
        )
    }
    fn transfer(
        gp: HWND,
        path: &Path,
        stem: &str,
        sequence: u32,
        template: &[u8],
        closed: &mut bool,
        special: Option<GuitarProPasteFilters>,
    ) -> Result<Vec<u8>, String> {
        let clean = format!("{stem} - Guitar Pro 8");
        open_scratch(gp, path)?;
        wait_for(
            || (foreground(gp) && title(gp) == clean).then_some(()),
            "Guitar Pro did not activate the temporary score.",
        )?;
        check_copy(sequence)?;
        let original_options = if let Some(filters) = special {
            Some(special_paste::apply(gp, &clean, sequence, filters)?)
        } else {
            shortcut(gp, u16::from(b'V'))?;
            None
        };
        let restore_options = original_options.filter(|original| Some(*original) != special);
        if special.is_some() && dismiss_refused_paste(gp, &clean)? {
            if let Some(original) = restore_options {
                special_paste::apply(gp, &clean, sequence, original)?;
                if !dismiss_refused_paste(gp, &clean)? {
                    shortcut(gp, u16::from(b'S'))?;
                }
            }
            close_scratch(gp, &clean, closed)?;
            return Ok(Vec::new());
        }
        // Build 18 leaves its title unchanged when edits are pending. Save is
        // queued after Paste; changed file contents and the boundary notes
        // are the acknowledgement that music actually arrived.
        if title(gp) != clean {
            return Err("Guitar Pro switched scores.".into());
        }
        shortcut(gp, u16::from(b'S'))?;
        wait_for(
            || {
                if !foreground(gp) || title(gp) != clean {
                    return refusal_dialog(gp, &clean)
                        .map(|_| Err("Guitar Pro refused the paste."));
                }
                fs::read(path)
                    .ok()
                    .filter(|bytes| bytes.starts_with(b"PK") && bytes != template)
                    .map(|_| Ok(()))
            },
            "Guitar Pro did not save the pasted phrase.",
        )??;
        let saved = if let Some(original) = restore_options {
            // The dialog remembers accepted options. Restore them in this same temporary score.
            let (_, captured) = crate::intake::read_stable(path, None, crate::intake::SCORE_LIMIT)?;
            shortcut(gp, u16::from(b'Z'))?;
            special_paste::apply(gp, &clean, sequence, original)?;
            if dismiss_refused_paste(gp, &clean)? {
                close_scratch(gp, &clean, closed)?;
                return Err(
                    "Guitar Pro refused to restore its previous Special Paste options.".into(),
                );
            }
            shortcut(gp, u16::from(b'S'))?;
            Some(captured)
        } else {
            None
        };
        close_scratch(gp, &clean, closed)?;
        saved.map_or_else(|| fs::read(path).map_err(|e| e.to_string()), Ok)
    }

    fn close_scratch(gp: HWND, scratch: &str, closed: &mut bool) -> Result<(), String> {
        if title(gp) != scratch {
            return Err("Guitar Pro switched away from the temporary score.".into());
        }
        shortcut(gp, u16::from(b'W'))?;
        wait_for(
            || (foreground(gp) && title(gp) != scratch).then_some(()),
            "Guitar Pro did not close the temporary score.",
        )?;
        *closed = true;
        Ok(())
    }

    mod special_paste {
        use super::*;
        use ::windows::Win32::{
            Foundation::HWND as AutomationHwnd,
            System::{
                Com::{
                    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
                    CoUninitialize,
                },
                Variant::VARIANT,
            },
            UI::Accessibility::{
                CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationTogglePattern,
                ToggleState_Off, ToggleState_On, TreeScope_Descendants, UIA_AutomationIdPropertyId,
                UIA_CheckBoxControlTypeId, UIA_ControlTypePropertyId, UIA_TogglePatternId,
            },
        };

        struct Apartment;
        impl Drop for Apartment {
            fn drop(&mut self) {
                unsafe { CoUninitialize() };
            }
        }

        const OPTION_GROUPS: [&str; 4] = [
            "MainWindow.SpecialPasteDialog.trackAutomationCheckBox",
            "MainWindow.SpecialPasteDialog.masterAutomationCheckBox",
            "MainWindow.SpecialPasteDialog.sectionCheckBox",
            "MainWindow.SpecialPasteDialog.chordCheckBox",
        ];

        fn option(
            root: &IUIAutomationElement,
            automation: &IUIAutomation,
            id: &str,
        ) -> Option<IUIAutomationTogglePattern> {
            unsafe {
                let with_id = automation
                    .CreatePropertyCondition(UIA_AutomationIdPropertyId, &VARIANT::from(id))
                    .ok()?;
                let checkbox = automation
                    .CreatePropertyCondition(
                        UIA_ControlTypePropertyId,
                        &VARIANT::from(UIA_CheckBoxControlTypeId.0),
                    )
                    .ok()?;
                let group = root.FindFirst(TreeScope_Descendants, &with_id).ok()?;
                let control = group.FindFirst(TreeScope_Descendants, &checkbox).ok()?;
                control.GetCurrentPatternAs(UIA_TogglePatternId).ok()
            }
        }

        fn dialog(gp: HWND, scratch: &str) -> Option<HWND> {
            let hwnd = unsafe { GetForegroundWindow() };
            let caption = title(hwnd);
            let name = caption.strip_suffix(" - Guitar Pro 8").unwrap_or(&caption);
            (hwnd != gp
                && pid(hwnd) == pid(gp)
                && title(gp) == scratch
                && unsafe { GetAncestor(hwnd, GA_ROOTOWNER) } == gp
                && (name.eq_ignore_ascii_case("Paste Special")
                    || name.eq_ignore_ascii_case("Special Paste")))
            .then_some(hwnd)
        }

        pub(super) fn apply(
            gp: HWND,
            scratch: &str,
            sequence: u32,
            filters: GuitarProPasteFilters,
        ) -> Result<GuitarProPasteFilters, String> {
            unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok() }
                .map_err(|e| e.to_string())?;
            let _apartment = Apartment;
            let automation: IUIAutomation =
                unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }
                    .map_err(|e| e.to_string())?;
            if title(gp) != scratch {
                return Err("Guitar Pro switched scores before Special Paste.".into());
            }
            check_copy(sequence)?;
            let v = u16::from(b'V');
            send_keys(
                gp,
                &[
                    key(VK_CONTROL, 0),
                    key(VK_SHIFT, 0),
                    key(v, 0),
                    key(v, KEYEVENTF_KEYUP),
                    key(VK_SHIFT, KEYEVENTF_KEYUP),
                    key(VK_CONTROL, KEYEVENTF_KEYUP),
                ],
            )?;
            let hwnd = wait_for(
                || dialog(gp, scratch),
                "Guitar Pro did not open the Special Paste dialog.",
            )?;
            let wanted = [
                filters.track_automations,
                filters.master_automations,
                filters.sections,
                filters.diagrams,
            ];
            let mut previous = [false; OPTION_GROUPS.len()];
            let mut updated = Vec::new();
            let result = (|| {
                let root = unsafe { automation.ElementFromHandle(AutomationHwnd(hwnd)) }
                    .map_err(|e| e.to_string())?;
                let toggles = wait_for(
                    || {
                        OPTION_GROUPS
                            .map(|id| option(&root, &automation, id))
                            .into_iter()
                            .collect::<Option<Vec<_>>>()
                    },
                    "Guitar Pro Special Paste did not expose all required options.",
                )?;
                for (index, toggle) in toggles.into_iter().enumerate() {
                    if dialog(gp, scratch) != Some(hwnd) {
                        return Err("Guitar Pro switched dialogs during Special Paste.".into());
                    }
                    let before =
                        unsafe { toggle.CurrentToggleState() }.map_err(|e| e.to_string())?;
                    if before != ToggleState_On && before != ToggleState_Off {
                        return Err(
                            "A Guitar Pro Special Paste option has an unknown state.".into()
                        );
                    }
                    previous[index] = before == ToggleState_On;
                    if wanted[index] != previous[index] {
                        unsafe { toggle.Toggle() }.map_err(|e| e.to_string())?;
                        updated.push((toggle.clone(), before));
                    }
                    let expected = if wanted[index] {
                        ToggleState_On
                    } else {
                        ToggleState_Off
                    };
                    wait_for(
                        || {
                            (dialog(gp, scratch) == Some(hwnd)
                                && unsafe { toggle.CurrentToggleState() }.ok() == Some(expected))
                            .then_some(())
                        },
                        "Guitar Pro did not set a Special Paste option.",
                    )?;
                }
                check_copy(sequence)?;
                if dialog(gp, scratch) != Some(hwnd) {
                    return Err("Guitar Pro switched dialogs during Special Paste.".into());
                }
                send_keys(hwnd, &[key(VK_RETURN, 0), key(VK_RETURN, KEYEVENTF_KEYUP)])?;
                wait_for(
                    || {
                        (foreground(gp) && title(gp) == scratch
                            || refusal_dialog(gp, scratch).is_some())
                        .then_some(())
                    },
                    "Guitar Pro did not apply its Special Paste options.",
                )?;
                Ok(GuitarProPasteFilters {
                    track_automations: previous[0],
                    master_automations: previous[1],
                    sections: previous[2],
                    diagrams: previous[3],
                })
            })();
            if result.is_err() && dialog(gp, scratch) == Some(hwnd) {
                for (toggle, before) in updated {
                    if unsafe { toggle.CurrentToggleState() }
                        .ok()
                        .is_some_and(|current| current != before)
                    {
                        let _ = unsafe { toggle.Toggle() };
                    }
                }
                unsafe { PostMessageW(hwnd, WM_CLOSE, 0, 0) };
            }
            result
        }
    }

    mod score_tabs {
        use super::{HWND, KEYEVENTF_KEYUP, VK_ESCAPE, VK_MENU, foreground, key, send_keys};
        use ::windows::Win32::{
            Foundation::HWND as AutomationHwnd,
            System::{
                Com::{
                    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
                    CoUninitialize,
                },
                Variant::VARIANT,
            },
            UI::Accessibility::{
                CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationInvokePattern,
                IUIAutomationTogglePattern, ToggleState_On, TreeScope_Descendants,
                UIA_ControlTypePropertyId, UIA_InvokePatternId, UIA_MenuItemControlTypeId,
                UIA_TogglePatternId,
            },
        };
        use std::{
            thread,
            time::{Duration, Instant},
        };

        struct Apartment;
        impl Drop for Apartment {
            fn drop(&mut self) {
                unsafe { CoUninitialize() };
            }
        }

        struct Tab {
            number: u32,
            name: String,
            active: bool,
            item: IUIAutomationElement,
        }

        #[derive(PartialEq, Eq)]
        pub(super) struct Position {
            ordinal: usize,
            matching: usize,
        }

        fn read_tabs(automation: &IUIAutomation, gp: HWND) -> Option<Vec<Tab>> {
            unsafe {
                let root = automation.ElementFromHandle(AutomationHwnd(gp)).ok()?;
                let condition = automation
                    .CreatePropertyCondition(
                        UIA_ControlTypePropertyId,
                        &VARIANT::from(UIA_MenuItemControlTypeId.0),
                    )
                    .ok()?;
                let items = root.FindAll(TreeScope_Descendants, &condition).ok()?;
                let mut tabs: Vec<_> = (0..items.Length().ok()?)
                    .filter_map(|index| {
                        let item = items.GetElement(index).ok()?;
                        let label = item.CurrentName().ok()?.to_string();
                        let (number, name) = label.split_once(' ')?;
                        let number = number.parse().ok()?;
                        let toggle: IUIAutomationTogglePattern =
                            item.GetCurrentPatternAs(UIA_TogglePatternId).ok()?;
                        let active = toggle.CurrentToggleState().ok()? == ToggleState_On;
                        Some(Tab {
                            number,
                            name: name.to_owned(),
                            active,
                            item,
                        })
                    })
                    .collect();
                tabs.sort_by_key(|tab| tab.number);
                (tabs.iter().filter(|tab| tab.active).count() == 1).then_some(tabs)
            }
        }

        fn window_menu<T>(
            gp: HWND,
            use_tabs: impl FnOnce(Vec<Tab>) -> (Option<T>, bool),
        ) -> Option<T> {
            unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok().ok()? };
            let _apartment = Apartment;
            let automation: IUIAutomation =
                unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }.ok()?;
            let w = u16::from(b'W');
            send_keys(
                gp,
                &[
                    key(VK_MENU, 0),
                    key(w, 0),
                    key(w, KEYEVENTF_KEYUP),
                    key(VK_MENU, KEYEVENTF_KEYUP),
                ],
            )
            .ok()?;
            let deadline = Instant::now() + Duration::from_millis(800);
            let tabs = loop {
                if !foreground(gp) {
                    return None;
                }
                if let Some(tabs) = read_tabs(&automation, gp) {
                    break tabs;
                }
                if Instant::now() >= deadline {
                    return None;
                }
                thread::sleep(Duration::from_millis(30));
            };
            let (result, invoked) = use_tabs(tabs);
            if foreground(gp) && (!invoked || read_tabs(&automation, gp).is_some()) {
                send_keys(gp, &[key(VK_ESCAPE, 0), key(VK_ESCAPE, KEYEVENTF_KEYUP)]).ok()?;
            }
            result
        }

        pub(super) fn active(gp: HWND, title: &str) -> Option<Position> {
            let name = title.strip_suffix(" - Guitar Pro 8")?;
            window_menu(gp, |tabs| {
                let matching: Vec<_> = tabs.iter().filter(|tab| tab.name == name).collect();
                let position = matching
                    .iter()
                    .position(|tab| tab.active)
                    .map(|ordinal| Position {
                        ordinal,
                        matching: matching.len(),
                    });
                (position, false)
            })
        }

        pub(super) fn restore(gp: HWND, title: &str, position: Position) -> Option<()> {
            let name = title.strip_suffix(" - Guitar Pro 8")?;
            window_menu(gp, |tabs| {
                // Guitar Pro renumbers its menu when temporary tabs come and go.
                // Use the original occurrence of this name and require all of them to still be open.
                let matching: Vec<_> = tabs.iter().filter(|tab| tab.name == name).collect();
                if matching.len() != position.matching {
                    return (None, false);
                }
                let Some(tab) = matching.get(position.ordinal) else {
                    return (None, false);
                };
                if tab.active {
                    return (Some(()), false);
                }
                let option = unsafe {
                    tab.item
                        .GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
                        .and_then(|invoke| invoke.Invoke())
                        .ok()
                };
                (option, true)
            })?;
            (active(gp, title) == Some(position)).then_some(())
        }
    }

    fn restore_score_tab(
        gp: HWND,
        original: &str,
        tab: Option<score_tabs::Position>,
    ) -> Result<(), String> {
        // GP8 can activate the rightmost score after closing our temporary tab.
        let message = "Guitar Pro did not return to the original score.";
        if let Some(position) = tab {
            return score_tabs::restore(gp, original, position).ok_or_else(|| message.into());
        }
        let mut current = title(gp);
        let mut visited = HashSet::new();
        while current != original {
            if !visited.insert(current.clone()) {
                return Err(message.into());
            }
            shortcut(gp, VK_TAB)?;
            current = wait_for(
                || {
                    let next = title(gp);
                    (foreground(gp) && next != current).then_some(next)
                },
                message,
            )?;
        }
        Ok(())
    }

    // GP8 build 18 raises this modal for incompatible All-Track Copy. Only
    // dismiss its known refusal while our uniquely named score owns the popup.
    fn refusal_dialog(gp: HWND, scratch: &str) -> Option<HWND> {
        let dialog = unsafe { GetForegroundWindow() };
        if title(gp) != scratch
            || dialog == gp
            || pid(dialog) != pid(gp)
            || unsafe { GetAncestor(dialog, GA_ROOTOWNER) } != gp
            || title(dialog) != "Impossible to paste notes - Guitar Pro 8"
        {
            return None;
        }
        Some(dialog)
    }
    fn dismiss_refused_paste(gp: HWND, scratch: &str) -> Result<bool, String> {
        let Some(dialog) = refusal_dialog(gp, scratch) else {
            return Ok(false);
        };
        unsafe { PostMessageW(dialog, WM_CLOSE, 0, 0) };
        wait_for(
            || (foreground(gp) && title(gp) == scratch).then_some(()),
            "Guitar Pro kept its refusal open.",
        )?;
        Ok(true)
    }

    fn close_refused_paste(gp: HWND, stem: &str, closed: &mut bool) -> bool {
        let scratch = format!("{stem} - Guitar Pro 8");
        matches!(dismiss_refused_paste(gp, &scratch), Ok(true))
            && close_scratch(gp, &scratch, closed).is_ok()
    }
    pub(super) fn read(
        caller: usize,
        sequence: u32,
        template: &[u8],
        special: Option<GuitarProPasteFilters>,
    ) -> Result<Vec<u8>, String> {
        check_copy(sequence)?;
        let gp = guitar_pro_window(Some(pid(unsafe { GetClipboardOwner() })))?;
        if !template.starts_with(b"PK") {
            return Err("Expected a Guitar Pro temporary score.".into());
        }
        let bytes = with_score(caller, gp, "paste", template, |path, stem, closed| {
            let special = special.filter(|f| {
                f.track_automations || f.master_automations || f.sections || f.diagrams
            });
            match transfer(gp, path, stem, sequence, template, closed, special) {
                Err(_) if close_refused_paste(gp, stem, closed) => {
                    // Empty bytes identify GP8's acknowledged refusal, after closing our temporary tab.
                    Ok(Vec::new())
                }
                Err(error) if special.is_some() && !*closed => {
                    let scratch = format!("{stem} - Guitar Pro 8");
                    // A failed capture can leave an unmodified file with an open scratch tab.
                    // Try closing only that tab. If Guitar Pro prompts to save, leave it for recovery.
                    if fs::read(path).is_ok_and(|bytes| bytes == template)
                        && foreground(gp)
                        && title(gp) == scratch
                    {
                        let _ = close_scratch(gp, &scratch, closed);
                    }
                    Err(error)
                }
                result => result,
            }
        })?;
        check_copy(sequence)?;
        Ok(bytes)
    }

    pub(super) fn copy(
        caller: usize,
        bytes: &[u8],
        beats: u32,
        all_tracks: bool,
        start_beat: u32,
    ) -> Result<u32, String> {
        if !bytes.starts_with(b"PK") {
            return Err("Expected a Guitar Pro score.".into());
        }
        let gp = guitar_pro_window(None)?;
        let sequence = with_score(caller, gp, "copy", bytes, |path, stem, closed| {
            let scratch = format!("{stem} - Guitar Pro 8");
            open_scratch(gp, path)?;
            let active = || foreground(gp) && title(gp) == scratch;
            wait_for(
                || active().then_some(()),
                "Guitar Pro did not activate the temporary score.",
            )?;
            let copied = (|| {
                // Zero denotes complete bars; a phrase must exclude GP's automatic end padding.
                if beats == 0 {
                    shortcut(gp, u16::from(b'A'))?;
                } else {
                    for _ in 0..start_beat {
                        if !active() {
                            return Err("Guitar Pro switched scores.".into());
                        }
                        send_keys(gp, &[key(VK_RIGHT, 0), key(VK_RIGHT, KEYEVENTF_KEYUP)])?;
                    }
                    for _ in 1..beats {
                        if !active() {
                            return Err("Guitar Pro switched scores.".into());
                        }
                        send_keys(
                            gp,
                            &[
                                key(VK_SHIFT, 0),
                                key(VK_RIGHT, 0),
                                key(VK_RIGHT, KEYEVENTF_KEYUP),
                                key(VK_SHIFT, KEYEVENTF_KEYUP),
                            ],
                        )?;
                    }
                }
                if !active() {
                    return Err("Guitar Pro switched scores.".into());
                }
                let before = unsafe {
                    windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber()
                };
                if all_tracks {
                    let c = u16::from(b'C');
                    send_keys(
                        gp,
                        &[
                            key(VK_CONTROL, 0),
                            key(VK_SHIFT, 0),
                            key(c, 0),
                            key(c, KEYEVENTF_KEYUP),
                            key(VK_SHIFT, KEYEVENTF_KEYUP),
                            key(VK_CONTROL, KEYEVENTF_KEYUP),
                        ],
                    )?;
                } else {
                    shortcut(gp, u16::from(b'C'))?;
                }
                wait_for(
                    || {
                        crate::midi_clipboard::guitar_pro_copy_sequence().filter(|seq| {
                            *seq != before
                                && active()
                                && pid(unsafe { GetClipboardOwner() }) == pid(gp)
                        })
                    },
                    "Guitar Pro did not copy the selected music.",
                )
            })();
            close_scratch(gp, &scratch, closed)?;
            copied
        })?;
        if crate::midi_clipboard::guitar_pro_copy_sequence() != Some(sequence) {
            return Err("The clipboard changed before Copy to Guitar Pro finished.".into());
        }
        Ok(sequence)
    }

    fn with_score<T>(
        caller: usize,
        gp: HWND,
        operation: &str,
        bytes: &[u8],
        run: impl FnOnce(&Path, &str, &mut bool) -> Result<T, String>,
    ) -> Result<T, String> {
        let _lock = TRANSFER
            .try_lock()
            .map_err(|_| "Another Guitar Pro transfer is in progress.")?;
        let caller = caller as HWND;
        if !foreground(caller) {
            return Err("Bring TabPlayer to the foreground and try again.".into());
        }
        wait_for(
            || (unsafe { GetAsyncKeyState(i32::from(VK_CONTROL)) } >= 0).then_some(()),
            "Release Ctrl to continue.",
        )?;
        let mut token = [0u8; 16];
        getrandom::fill(&mut token).map_err(|e| e.to_string())?;
        let stem = format!("TabPlayer-{operation}-{:032x}", u128::from_ne_bytes(token));
        let dir: PathBuf = std::env::temp_dir().join(&stem);
        fs::create_dir(&dir).map_err(|e| e.to_string())?;
        let path = dir.join(format!("{stem}.gp"));
        let clean_up = || {
            let _ = fs::remove_file(&path);
            let _ = fs::remove_dir(&dir);
        };
        if let Err(e) = fs::write(&path, bytes) {
            clean_up();
            return Err(e.to_string());
        }
        if !foreground(caller) {
            clean_up();
            return Err("TabPlayer lost focus.".into());
        }
        if let Err(error) = switch_to_guitar_pro(caller, gp) {
            clean_up();
            return Err(error);
        }
        let original = title(gp);
        let original_tab = score_tabs::active(gp, &original);
        let mut closed = false;
        let mut result = run(&path, &stem, &mut closed);
        if closed {
            let restored_tab = restore_score_tab(gp, &original, original_tab);
            result = result.and_then(|value| restored_tab.map(|()| value));
        }
        let mut restored = false;
        if foreground(gp) {
            unsafe { SetForegroundWindow(caller) };
            restored = wait_for(
                || foreground(caller).then_some(()),
                "TabPlayer did not regain focus.",
            )
            .is_ok();
        }
        match result {
            Ok(bytes) => {
                clean_up();
                if restored {
                    Ok(bytes)
                } else {
                    Err("TabPlayer did not regain focus. Paste again from the score.".into())
                }
            }
            Err(message) if closed || title(gp) == original || unsafe { IsWindow(gp) } == 0 => {
                clean_up();
                Err(message)
            }
            Err(message) => Err(format!(
                "{message} The temporary score is at {}.",
                path.display()
            )),
        }
    }
}
