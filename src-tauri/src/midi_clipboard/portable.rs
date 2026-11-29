use super::{
    ClipboardText, MIDI_LIMIT, TEXT_LIMIT, midi_path, phrase_file, prune_phrase_files,
    read_midi_file,
};
use arboard::{Clipboard, Error};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

#[derive(PartialEq, Eq)]
enum Payload {
    Empty,
    File(PathBuf),
    Text(String),
}

impl Payload {
    fn fingerprint(&self) -> Option<[u8; 32]> {
        let (tag, bytes) = match self {
            Self::Empty => return None,
            Self::File(path) => (0, path.as_os_str().as_encoded_bytes()),
            Self::Text(text) => (1, text.as_bytes()),
        };
        let mut digest = Sha256::new();
        digest.update([tag]);
        digest.update(bytes);
        Some(digest.finalize().into())
    }
}

#[derive(Default)]
struct Observed {
    fingerprint: Option<[u8; 32]>,
    sequence: u32,
}

impl Observed {
    fn observe(&mut self, payload: &Payload) -> Option<u32> {
        let fingerprint = payload.fingerprint();
        if self.fingerprint != fingerprint {
            self.fingerprint = fingerprint;
            self.sequence = self.sequence.wrapping_add(1).max(1);
        }
        fingerprint.map(|_| self.sequence)
    }
}

struct SystemClipboard {
    clipboard: Clipboard,
    observed: Observed,
}

impl SystemClipboard {
    fn snapshot(&mut self) -> Result<(Option<u32>, Payload), String> {
        let payload = match self.clipboard.get().file_list() {
            Ok(mut paths) if paths.len() == 1 && midi_path(&paths[0]) => {
                Payload::File(paths.pop().unwrap())
            }
            Ok(_) | Err(Error::ContentNotAvailable) => match self.clipboard.get_text() {
                Ok(text) if valid_text(&text) => Payload::Text(text),
                Ok(_) | Err(Error::ContentNotAvailable) => Payload::Empty,
                Err(error) => return Err(error.to_string()),
            },
            Err(error) => return Err(error.to_string()),
        };
        Ok((self.observed.observe(&payload), payload))
    }

    fn published(&mut self, expected: Payload) -> Result<u32, String> {
        let (sequence, current) = self.snapshot()?;
        sequence
            .filter(|_| current == expected)
            .ok_or_else(|| "The system clipboard changed. Copy again.".into())
    }
}

fn valid_text(text: &str) -> bool {
    !text.is_empty()
        && !text.contains('\0')
        && text.encode_utf16().take(TEXT_LIMIT + 1).count() <= TEXT_LIMIT
}

fn with_clipboard<T>(
    action: impl FnOnce(&mut SystemClipboard) -> Result<T, String>,
) -> Result<T, String> {
    // X11 needs a live clipboard owner to answer other applications' paste requests.
    static SYSTEM_CLIPBOARD: Mutex<Option<SystemClipboard>> = Mutex::new(None);
    let mut state = SYSTEM_CLIPBOARD
        .lock()
        .map_err(|_| "The system clipboard is unavailable.")?;
    if state.is_none() {
        *state = Some(SystemClipboard {
            clipboard: Clipboard::new().map_err(|error| error.to_string())?,
            observed: Observed::default(),
        });
    }
    action(state.as_mut().unwrap())
}

pub(super) fn sequence() -> Result<Option<u32>, String> {
    with_clipboard(|state| state.snapshot().map(|(sequence, _)| sequence))
}

pub(super) fn read_text() -> Result<Option<ClipboardText>, String> {
    with_clipboard(|state| match state.snapshot()? {
        (Some(sequence), Payload::Text(text)) => Ok(Some(ClipboardText { sequence, text })),
        _ => Ok(None),
    })
}

pub(super) fn write_text(text: &str) -> Result<u32, String> {
    let text = text.replace("\r\n", "\n");
    if !valid_text(&text) {
        return Err("Expected ASCII tab text up to 256 KB.".into());
    }
    with_clipboard(|state| {
        state
            .clipboard
            .set_text(&text)
            .map_err(|error| error.to_string())?;
        state.published(Payload::Text(text))
    })
}

pub(super) fn publish(dir: &Path, bytes: &[u8]) -> Result<u32, String> {
    if bytes.len() > MIDI_LIMIT {
        return Err("Expected a MIDI file up to 8 MiB.".into());
    }
    with_clipboard(|state| {
        fs::create_dir_all(dir).map_err(|error| error.to_string())?;
        let dir = fs::canonicalize(dir).map_err(|error| error.to_string())?;
        let path = phrase_file(&dir, bytes);
        crate::files::write_bytes(&path, bytes).map_err(|error| error.to_string())?;
        state
            .clipboard
            .set()
            .file_list(&[&path])
            .map_err(|error| error.to_string())?;
        let sequence = state.published(Payload::File(path.clone()))?;
        prune_phrase_files(&dir, &path);
        Ok(sequence)
    })
}

pub(super) fn read(own_cache: Option<PathBuf>, ignored: Option<u32>) -> Result<Vec<u8>, String> {
    with_clipboard(|state| {
        let (sequence, payload) = state.snapshot()?;
        let Payload::File(path) = payload else {
            return Ok(Vec::new());
        };
        if sequence == ignored
            || own_cache.as_deref().is_some_and(|cache| {
                path.parent() == Some(cache)
                    || fs::canonicalize(cache).ok().as_deref() == path.parent()
            })
        {
            return Ok(Vec::new());
        }
        let bytes = read_midi_file(&path)?;
        if state.snapshot()?.0 != sequence {
            return Err("The system clipboard changed. Paste again.".into());
        }
        Ok(bytes)
    })
}

#[cfg(test)]
mod tests {
    use super::{Observed, Payload, TEXT_LIMIT, valid_text};

    #[test]
    fn repeated_reads_keep_the_stamp_and_new_payloads_advance_it() {
        let mut observed = Observed::default();
        let text = Payload::Text("phrase.mid".into());
        let file = Payload::File("phrase.mid".into());
        assert_eq!(observed.observe(&Payload::Empty), None);
        assert_eq!(observed.observe(&text), Some(1));
        assert_eq!(observed.observe(&text), Some(1));
        assert_eq!(observed.observe(&file), Some(2));
        assert_eq!(observed.observe(&text), Some(3));
        assert_eq!(observed.observe(&Payload::Empty), None);
        assert_eq!(observed.observe(&text), Some(5));
    }

    #[test]
    fn rejects_empty_over_limit_and_nul_terminated_tabs() {
        assert!(valid_text(&"a".repeat(TEXT_LIMIT)));
        assert!(!valid_text(&"a".repeat(TEXT_LIMIT + 1)));
        assert!(!valid_text(""));
        assert!(!valid_text("e|---\0"));
    }
}
