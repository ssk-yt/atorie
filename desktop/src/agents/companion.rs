//! Atorie's Companion on this machine (fork, docs/07 §9.1): the app pairs with it as a browser does
//! through the `#atorie-companion=<port>.<token>` the Companion opens it with, by reading the token
//! the Companion keeps in its data folder. The Companion listens on a fixed port.
//!
//! Atorie's builds carry a Companion of their own (`bundle.externalBin` in
//! `tauri.atorie.conf.json`) and start it with the app, unless one already listens: one a person
//! runs by itself, for the browser, serves the app as well. It stops when the app quits, and when
//! the app is gone without quitting, since the app holds its input.

use std::net::{Ipv4Addr, TcpListener};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

/// The Companion the app carries, as `bundle.externalBin` names it.
const CARRIED_COMPANION: &str = "atorie-companion";

/// The Companion this app started, which it stops when it quits.
#[derive(Default)]
pub struct CarriedCompanion(Mutex<Option<CommandChild>>);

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

/// Whether a Companion already listens on this machine: its port cannot be taken.
fn companion_listening() -> bool {
    TcpListener::bind((Ipv4Addr::LOCALHOST, COMPANION_PORT)).is_err()
}

/// Whether this build carries a Companion, which lies beside the app without the target's name.
pub fn carries_companion() -> bool {
    let name = format!("{CARRIED_COMPANION}{}", std::env::consts::EXE_SUFFIX);
    std::env::current_exe()
        .ok()
        .and_then(|app| app.parent().map(|folder| folder.join(name).is_file()))
        .unwrap_or(false)
}

/// Starts the Companion the app carries, unless one listens already or the build carries none.
pub fn start_carried<R: Runtime>(app: &AppHandle<R>) {
    if companion_listening() {
        return;
    }
    let command = match app.shell().sidecar(CARRIED_COMPANION) {
        Ok(command) => command.env("ATORIE_COMPANION_IN_DESKTOP", "1"),
        Err(error) => {
            eprintln!("[companion] none to start: {error}");
            return;
        }
    };
    let (mut events, child) = match command.spawn() {
        Ok(started) => started,
        // Upstream's builds and `tauri dev` carry none.
        Err(error) => {
            eprintln!("[companion] could not start: {error}");
            return;
        }
    };
    if let Ok(mut carried) = app.state::<CarriedCompanion>().0.lock() {
        *carried = Some(child);
    }
    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            match event {
                CommandEvent::Stderr(line) => {
                    eprintln!("[companion] {}", String::from_utf8_lossy(&line).trim_end())
                }
                CommandEvent::Terminated(status) => {
                    eprintln!("[companion] stopped: {:?}", status.code)
                }
                _ => {}
            }
        }
    });
}

/// Stops the Companion this app started before an update replaces its file (fork): on Windows the
/// installer cannot write over a running executable, and it quits the app without `RunEvent::Exit`.
#[tauri::command]
pub fn stop_carried_companion<R: Runtime>(app: AppHandle<R>) {
    stop_carried(&app);
}

/// Stops the Companion this app started, if it did.
pub fn stop_carried<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<CarriedCompanion>() else {
        return;
    };
    let child = state.0.lock().ok().and_then(|mut carried| carried.take());
    if let Some(child) = child {
        let _ = child.kill();
    }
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
