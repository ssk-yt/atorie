//! Atorie's Companion on this machine (fork, docs/07 §9.1): the app pairs with it as a browser does
//! through the `#atorie-companion=<port>.<token>` the Companion opens it with, by reading the token
//! the Companion keeps in its data folder. The Companion listens on a fixed port.

use std::path::{Path, PathBuf};

/// The port a Companion on a person's own machine listens on (`packages/threads/src/main.ts`).
const COMPANION_PORT: u16 = 28491;

#[derive(serde::Serialize, Debug, PartialEq, Eq)]
pub struct CompanionPairing {
    port: u16,
    token: String,
}

/// The Companion's data folder, as it chooses it: `ATORIE_THREADS_DATA`, else `atorie` under
/// `XDG_DATA_HOME` or `~/.local/share` (on Windows too, under the user's profile).
fn data_root(
    threads_data: Option<String>,
    xdg_data_home: Option<String>,
    home: Option<PathBuf>,
) -> Option<PathBuf> {
    if let Some(root) = threads_data.filter(|value| !value.is_empty()) {
        return Some(PathBuf::from(root));
    }
    let data_home = match xdg_data_home.filter(|value| !value.is_empty()) {
        Some(value) => PathBuf::from(value),
        None => home?.join(".local").join("share"),
    };
    Some(data_home.join("atorie"))
}

/// The pairing a Companion's kept token gives, if it is one: 64 lowercase hex digits.
fn read_pairing(root: &Path) -> Option<CompanionPairing> {
    let token = std::fs::read_to_string(root.join("companion-token")).ok()?;
    let token = token.trim();
    let valid = token.len() == 64
        && token
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
    valid.then(|| CompanionPairing {
        port: COMPANION_PORT,
        token: token.to_owned(),
    })
}

/// The Companion this machine has run, or none when it never has.
#[tauri::command]
pub fn companion_pairing() -> Option<CompanionPairing> {
    let root = data_root(
        std::env::var("ATORIE_THREADS_DATA").ok(),
        std::env::var("XDG_DATA_HOME").ok(),
        std::env::home_dir(),
    )?;
    read_pairing(&root)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_data_folder_follows_the_companion() {
        let home = Some(PathBuf::from("/home/a"));
        assert_eq!(
            data_root(None, None, home.clone()),
            Some(PathBuf::from("/home/a/.local/share/atorie"))
        );
        assert_eq!(
            data_root(None, Some("/data".into()), home.clone()),
            Some(PathBuf::from("/data/atorie"))
        );
        assert_eq!(
            data_root(Some("/elsewhere".into()), Some("/data".into()), home),
            Some(PathBuf::from("/elsewhere"))
        );
        assert_eq!(data_root(None, None, None), None);
    }

    #[test]
    fn only_a_kept_token_pairs() {
        let root = std::env::temp_dir().join(format!("atorie-pairing-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        assert_eq!(read_pairing(&root), None);
        std::fs::write(root.join("companion-token"), "not a token").unwrap();
        assert_eq!(read_pairing(&root), None);
        let token = "0123456789abcdef".repeat(4);
        std::fs::write(root.join("companion-token"), format!("{token}\n")).unwrap();
        assert_eq!(
            read_pairing(&root),
            Some(CompanionPairing {
                port: COMPANION_PORT,
                token
            })
        );
        std::fs::remove_dir_all(&root).unwrap();
    }
}
