use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

// Match the ASCII tablature and MIDI readers' limits.
const TEXT_LIMIT: usize = 256 * 1024;
const MIDI_LIMIT: usize = 8 * 1024 * 1024;

#[cfg(any(test, target_os = "linux", target_os = "macos"))]
#[cfg_attr(all(test, windows), allow(dead_code))]
mod portable;

fn midi_path(path: &Path) -> bool {
    path.is_absolute()
        && path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("mid") || ext.eq_ignore_ascii_case("midi"))
}

fn read_midi_file(path: &Path) -> Result<Vec<u8>, String> {
    let metadata = fs::metadata(path).map_err(|e| e.to_string())?;
    let valid_size = |size| size > 0 && size <= MIDI_LIMIT as u64;
    let invalid = "Expected a MIDI file between 1 byte and 8 MiB.";
    if !metadata.is_file() || !valid_size(metadata.len()) {
        return Err(invalid.into());
    }
    let mut bytes = Vec::new();
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        // A path on the pasteboard can be replaced with a pipe after the metadata check.
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    let file = options.open(path).map_err(|e| e.to_string())?;
    if !file.metadata().map_err(|e| e.to_string())?.is_file() {
        return Err(invalid.into());
    }
    file.take(MIDI_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if !valid_size(bytes.len() as u64) {
        return Err(invalid.into());
    }
    Ok(bytes)
}

fn phrase_file(dir: &Path, bytes: &[u8]) -> PathBuf {
    dir.join(format!("{:x}.mid", Sha256::digest(bytes)))
}

fn prune_phrase_files(dir: &Path, keep: &Path) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let old = entry.path();
            let is_phrase = old
                .file_stem()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()));
            if old != keep && is_phrase && old.extension().is_some_and(|ext| ext == "mid") {
                let _ = fs::remove_file(old);
            }
        }
    }
}

fn phrase_cache(window: &tauri::WebviewWindow) -> Result<PathBuf, String> {
    use tauri::Manager;
    window
        .path()
        .app_cache_dir()
        .map(|dir| dir.join("phrase-clipboard"))
        .map_err(|e| e.to_string())
}

/// Return the Windows change number only for Guitar Pro's private score format.
#[tauri::command]
pub fn guitar_pro_copy_sequence() -> Option<u32> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::DataExchange::{
            GetClipboardSequenceNumber, IsClipboardFormatAvailable, RegisterClipboardFormatW,
        };
        let name = windows_sys::core::w!("app/gp");
        unsafe {
            let format = RegisterClipboardFormatW(name);
            if format != 0 && IsClipboardFormatAvailable(format) != 0 {
                return Some(GetClipboardSequenceNumber());
            }
        }
    }
    None
}

#[tauri::command]
pub async fn copy_midi_file(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<u32, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected a MIDI file.".into());
    };
    if !bytes.starts_with(b"MThd\0\0\0\x06") {
        return Err("Expected a Standard MIDI File.".into());
    }
    let cache = phrase_cache(&window)?;
    #[cfg(windows)]
    {
        let caller = window.hwnd().map_err(|e| e.to_string())?.0 as usize;
        let bytes = bytes.clone();
        tauri::async_runtime::spawn_blocking(move || windows::publish(caller as _, &cache, &bytes))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        let bytes = bytes.clone();
        tauri::async_runtime::spawn_blocking(move || portable::publish(&cache, &bytes))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        let _ = cache;
        Err("The MIDI file clipboard is unavailable on this platform.".into())
    }
}

#[tauri::command]
pub async fn read_midi_clipboard(
    window: tauri::WebviewWindow,
    skip_own: bool,
    ignored_sequence: Option<u32>,
) -> Result<tauri::ipc::Response, String> {
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    {
        let cache = skip_own.then(|| phrase_cache(&window)).transpose()?;
        #[cfg(windows)]
        let read = windows::read;
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        let read = portable::read;
        tauri::async_runtime::spawn_blocking(move || read(cache, ignored_sequence))
            .await
            .map_err(|e| e.to_string())?
            .map(tauri::ipc::Response::new)
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        let _ = (window, skip_own, ignored_sequence);
        Ok(tauri::ipc::Response::new(Vec::<u8>::new()))
    }
}

#[derive(serde::Serialize)]
pub struct ClipboardText {
    sequence: u32,
    text: String,
}

#[tauri::command]
pub async fn clipboard_sequence() -> Option<u32> {
    #[cfg(windows)]
    {
        let sequence =
            unsafe { windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber() };
        (sequence != 0).then_some(sequence)
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        tauri::async_runtime::spawn_blocking(portable::sequence)
            .await
            .ok()
            .and_then(Result::ok)
            .flatten()
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    None
}

#[tauri::command]
pub async fn read_clipboard_text() -> Result<Option<ClipboardText>, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(windows::read_text)
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        tauri::async_runtime::spawn_blocking(portable::read_text)
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    Ok(None)
}

#[tauri::command]
pub async fn write_clipboard_text(
    window: tauri::WebviewWindow,
    text: String,
) -> Result<u32, String> {
    #[cfg(windows)]
    {
        let caller = window.hwnd().map_err(|e| e.to_string())?.0 as usize;
        tauri::async_runtime::spawn_blocking(move || windows::write_text(caller as _, &text))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        let _ = window;
        tauri::async_runtime::spawn_blocking(move || portable::write_text(&text))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        let _ = (window, text);
        Err("The ASCII tab clipboard is unavailable on this platform.".into())
    }
}

#[cfg(any(windows, test))]
fn riff_midi_data(bytes: &[u8]) -> Result<Option<&[u8]>, &'static str> {
    if !bytes.starts_with(b"RIFF") || bytes.get(8..12) != Some(b"RMID") {
        return Ok(None);
    }
    const INVALID: &str = "The clipboard contains an invalid RIFF MIDI file.";
    let size = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
    let end = 8usize.checked_add(size).ok_or(INVALID)?;
    let mut chunks = bytes.get(12..end).ok_or(INVALID)?;
    while !chunks.is_empty() {
        let header = chunks.get(..8).ok_or(INVALID)?;
        let size = u32::from_le_bytes(header[4..].try_into().unwrap()) as usize;
        let end = 8usize.checked_add(size).ok_or(INVALID)?;
        let next = end.checked_add(size % 2).ok_or(INVALID)?;
        let body = chunks.get(8..end).ok_or(INVALID)?;
        chunks = chunks.get(next..).ok_or(INVALID)?;
        if header.starts_with(b"data") {
            return Ok(Some(body));
        }
    }
    Err(INVALID)
}

#[cfg(test)]
mod tests {
    use super::{MIDI_LIMIT, midi_path, read_midi_file, riff_midi_data};
    use std::{fs, path::Path};

    #[test]
    fn clipboard_midi_paths_read_a_bounded_regular_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("phrase.MIDI");
        assert!(midi_path(&path));
        assert!(!midi_path(Path::new("relative.mid")));
        assert!(!midi_path(&dir.path().join("phrase.txt")));

        fs::write(&path, b"MThd\0\0\0\x06").unwrap();
        assert_eq!(read_midi_file(&path).unwrap(), b"MThd\0\0\0\x06");
        fs::File::create(&path).unwrap().set_len(0).unwrap();
        assert!(read_midi_file(&path).is_err());
        fs::File::create(&path)
            .unwrap()
            .set_len(MIDI_LIMIT as u64 + 1)
            .unwrap();
        assert!(read_midi_file(&path).is_err());
        assert!(read_midi_file(dir.path()).is_err());
    }

    #[test]
    fn finds_midi_data_after_an_odd_length_riff_chunk() {
        let riff = b"RIFF\x1a\0\0\0RMIDJUNK\x01\0\0\0x\0data\x04\0\0\0MThd";
        assert_eq!(riff_midi_data(riff), Ok(Some(b"MThd".as_slice())));
    }

    #[test]
    fn refuses_truncated_rmid_and_ignores_unrelated_riff() {
        assert!(riff_midi_data(b"RIFF\x20\0\0\0RMIDdata\x04\0\0\0MThd").is_err());
        assert!(riff_midi_data(b"RIFF\x0c\0\0\0RMIDdata\xff\xff\xff\xff").is_err());
        assert_eq!(riff_midi_data(b"RIFF\x04\0\0\0WAVE"), Ok(None));
    }
}

#[cfg(windows)]
mod windows {
    use super::{
        MIDI_LIMIT, TEXT_LIMIT, midi_path, phrase_file, prune_phrase_files, read_midi_file,
    };
    use std::{
        ffi::OsString,
        fs, io,
        os::windows::ffi::{OsStrExt, OsStringExt},
        path::{Path, PathBuf},
        ptr,
        sync::OnceLock,
    };
    use windows_sys::Win32::{
        Foundation::{GlobalFree, HGLOBAL, HWND},
        System::{
            DataExchange::{
                CloseClipboard, EmptyClipboard, GetClipboardData, GetClipboardOwner,
                GetClipboardSequenceNumber, IsClipboardFormatAvailable, OpenClipboard,
                RegisterClipboardFormatW, SetClipboardData,
            },
            Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock},
            Ole::{CF_HDROP, CF_RIFF, CF_UNICODETEXT},
        },
        UI::Shell::DragQueryFileW,
    };

    fn midi_formats() -> &'static [u32; 5] {
        static FORMATS: OnceLock<[u32; 5]> = OnceLock::new();
        FORMATS.get_or_init(|| unsafe {
            [
                RegisterClipboardFormatW(windows_sys::core::w!("Standard MIDI File")),
                RegisterClipboardFormatW(windows_sys::core::w!("MIDI File")),
                RegisterClipboardFormatW(windows_sys::core::w!("audio/midi")),
                RegisterClipboardFormatW(windows_sys::core::w!("audio/x-midi")),
                u32::from(CF_RIFF),
            ]
        })
    }

    pub(super) fn read_text() -> Result<Option<super::ClipboardText>, String> {
        if unsafe { IsClipboardFormatAvailable(u32::from(CF_UNICODETEXT)) } == 0 {
            return Ok(None);
        }
        let _clipboard = OpenClipboardGuard::open(ptr::null_mut()).map_err(|e| e.to_string())?;
        unsafe {
            let handle = GetClipboardData(u32::from(CF_UNICODETEXT));
            if handle.is_null() {
                return Ok(None);
            }
            let size = GlobalSize(handle) / size_of::<u16>();
            let pointer = GlobalLock(handle).cast::<u16>();
            if pointer.is_null() {
                return Ok(None);
            }
            let chars = std::slice::from_raw_parts(pointer, size.min(TEXT_LIMIT + 1));
            let text = chars
                .iter()
                .position(|&unit| unit == 0)
                .map(|end| String::from_utf16_lossy(&chars[..end]));
            GlobalUnlock(handle);
            let sequence = GetClipboardSequenceNumber();
            Ok(text.map(|text| super::ClipboardText { sequence, text }))
        }
    }

    pub(super) fn write_text(hwnd: HWND, text: &str) -> Result<u32, String> {
        let units: Vec<u16> = text.encode_utf16().take(TEXT_LIMIT + 1).collect();
        if units.is_empty() || units.len() > TEXT_LIMIT || units.contains(&0) {
            return Err("Expected ASCII tab text up to 256 KB.".into());
        }
        let data: Vec<u8> = units
            .into_iter()
            .chain([0])
            .flat_map(u16::to_le_bytes)
            .collect();
        let block = global_block(&data).map_err(|e| e.to_string())?;
        let clipboard = OpenClipboardGuard::open(hwnd).map_err(|e| e.to_string())?;
        unsafe {
            if EmptyClipboard() == 0
                || SetClipboardData(u32::from(CF_UNICODETEXT), block.0).is_null()
            {
                return Err(io::Error::last_os_error().to_string());
            }
            std::mem::forget(block);
        }
        // Windows finalizes its synthesized text formats when the clipboard closes.
        drop(clipboard);
        published_sequence(hwnd)
    }

    fn published_sequence(hwnd: HWND) -> Result<u32, String> {
        let sequence = unsafe { GetClipboardSequenceNumber() };
        if sequence == 0 || unsafe { GetClipboardOwner() } != hwnd {
            return Err("The Windows clipboard changed. Copy again.".into());
        }
        Ok(sequence)
    }

    pub(super) fn read(
        own_cache: Option<PathBuf>,
        ignored_sequence: Option<u32>,
    ) -> Result<Vec<u8>, String> {
        if unsafe { IsClipboardFormatAvailable(u32::from(CF_HDROP)) } == 0
            && !midi_formats()
                .iter()
                .any(|&format| format != 0 && unsafe { IsClipboardFormatAvailable(format) } != 0)
        {
            return Ok(Vec::new());
        }
        let (path, sequence) = {
            let _clipboard =
                OpenClipboardGuard::open(ptr::null_mut()).map_err(|e| e.to_string())?;
            if ignored_sequence == Some(unsafe { GetClipboardSequenceNumber() }) {
                return Ok(Vec::new());
            }
            let Some(path) = file_drop_path().filter(|path| midi_path(path)) else {
                return read_midi_bytes();
            };
            // The internal clip carries the full score data for copies from this session.
            if own_cache
                .as_deref()
                .is_some_and(|cache| path.parent() == Some(cache))
            {
                return Ok(Vec::new());
            }
            (path, unsafe { GetClipboardSequenceNumber() })
        };
        let bytes = read_midi_file(&path)?;
        if unsafe { GetClipboardSequenceNumber() } != sequence {
            return Err("The Windows clipboard changed. Paste again.".into());
        }
        Ok(bytes)
    }

    // Call only while the clipboard is open.
    fn file_drop_path() -> Option<PathBuf> {
        unsafe {
            let files = GetClipboardData(u32::from(CF_HDROP));
            if files.is_null() || DragQueryFileW(files, u32::MAX, ptr::null_mut(), 0) != 1 {
                return None;
            }
            let len = DragQueryFileW(files, 0, ptr::null_mut(), 0);
            if len == 0 || len > 32767 {
                return None;
            }
            let mut name = vec![0; len as usize + 1];
            (DragQueryFileW(files, 0, name.as_mut_ptr(), len + 1) == len)
                .then(|| PathBuf::from(OsString::from_wide(&name[..len as usize])))
        }
    }

    // Call only while the clipboard is open.
    fn read_midi_bytes() -> Result<Vec<u8>, String> {
        for &format in midi_formats().iter().filter(|&&format| format != 0) {
            if unsafe { IsClipboardFormatAvailable(format) } == 0 {
                continue;
            }
            let bytes = unsafe {
                let handle = GetClipboardData(format);
                if handle.is_null() {
                    continue;
                }
                let size = GlobalSize(handle).min(MIDI_LIMIT + 1);
                let buffer = GlobalLock(handle).cast::<u8>();
                if buffer.is_null() {
                    continue;
                }
                let bytes = std::slice::from_raw_parts(buffer, size);
                let midi = if format == u32::from(CF_RIFF) {
                    super::riff_midi_data(bytes)
                } else {
                    Ok(Some(bytes))
                };
                let copy = midi.and_then(|data| {
                    let Some(data) = data else { return Ok(None) };
                    if size > MIDI_LIMIT {
                        return Err("MIDI clipboard data is limited to 8 MiB.");
                    }
                    if !data.starts_with(b"MThd") {
                        return Err("Expected a Standard MIDI File on the clipboard.");
                    }
                    Ok(Some(data.to_vec()))
                });
                GlobalUnlock(handle);
                copy?
            };
            if let Some(bytes) = bytes {
                return Ok(bytes);
            }
        }
        Ok(Vec::new())
    }

    struct GlobalBlock(HGLOBAL);
    impl Drop for GlobalBlock {
        fn drop(&mut self) {
            unsafe {
                GlobalFree(self.0);
            }
        }
    }

    fn drop_list(path: &Path) -> io::Result<GlobalBlock> {
        // DROPFILES followed by a double-NUL-terminated UTF-16 path. Its five
        // 32-bit fields have the same layout on 32-bit and 64-bit Windows.
        let mut data = [20_u32, 0, 0, 0, 1].map(u32::to_le_bytes).concat();
        for unit in path.as_os_str().encode_wide().chain([0, 0]) {
            data.extend_from_slice(&unit.to_le_bytes());
        }
        global_block(&data)
    }

    fn global_block(data: &[u8]) -> io::Result<GlobalBlock> {
        unsafe {
            let handle = GlobalAlloc(GMEM_MOVEABLE, data.len());
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let block = GlobalBlock(handle);
            let buffer = GlobalLock(handle);
            if buffer.is_null() {
                return Err(io::Error::last_os_error());
            }
            ptr::copy_nonoverlapping(data.as_ptr(), buffer.cast(), data.len());
            GlobalUnlock(handle);
            Ok(block)
        }
    }

    pub(super) fn publish(hwnd: HWND, dir: &Path, bytes: &[u8]) -> Result<u32, String> {
        let path = phrase_file(dir, bytes);
        let block = drop_list(&path).map_err(|e| e.to_string())?;
        let raw_format = midi_formats()[0];
        let raw = (raw_format != 0)
            .then(|| global_block(bytes))
            .transpose()
            .map_err(|e| e.to_string())?;
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        // Acquire the clipboard before writing so a busy clipboard leaves no file
        // behind. Keep the published file after exit for pasting into another app.
        let clipboard = OpenClipboardGuard::open(hwnd).map_err(|e| e.to_string())?;
        crate::files::write_bytes(&path, bytes).map_err(|e| e.to_string())?;
        unsafe {
            if EmptyClipboard() == 0 || SetClipboardData(u32::from(CF_HDROP), block.0).is_null() {
                return Err(io::Error::last_os_error().to_string());
            }
            std::mem::forget(block); // Windows owns the HGLOBAL from this point.
            if let Some(raw) = raw {
                if SetClipboardData(raw_format, raw.0).is_null() {
                    return Err(io::Error::last_os_error().to_string());
                }
                std::mem::forget(raw);
            }
        }
        prune_phrase_files(dir, &path);
        drop(clipboard);
        published_sequence(hwnd)
    }

    struct OpenClipboardGuard;
    impl OpenClipboardGuard {
        fn open(hwnd: HWND) -> io::Result<Self> {
            for attempt in 0..=5 {
                if unsafe { OpenClipboard(hwnd) } != 0 {
                    return Ok(Self);
                }
                if attempt < 5 {
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
            }
            Err(io::Error::last_os_error())
        }
    }
    impl Drop for OpenClipboardGuard {
        fn drop(&mut self) {
            unsafe {
                CloseClipboard();
            }
        }
    }
}
