//! The window Atorie's Windows installer shows while it installs or updates the app, and its
//! uninstaller shows while it removes it (docs/07 §9.2).
//!
//! The installer (`desktop/windows/installer.nsi`) starts this program before it copies anything,
//! keeps its own window out of sight once this one shows, and talks to it through two small files
//! in the folder `--io` names:
//!
//! - `splash.in`, written by the installer: its progress (`0` to `100`), then `done` once the files
//!   are in (or out), then `launched` once it started the app, or `quit` if it failed.
//! - `splash.out`, written here: `up` once the window shows, `drawn` once the mark is drawn (the
//!   installer opens the app only then), the user's answer when the page asked (`close-app`, or
//!   `uninstall` / `uninstall-data`), and `bye` as this program ends, which is also the answer
//!   "cancel".
//!
//! Installing, the window leaves once the app's own window shows. If none shows within 10 s of the
//! launch, it offers to open the app. Uninstalling (`--mode uninstall`), it asks first and leaves
//! once its animation ends.

#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
mod splash;

#[cfg(windows)]
fn main() {
    splash::run();
}

#[cfg(not(windows))]
fn main() {
    eprintln!("atorie-setup-splash runs on Windows only");
}
