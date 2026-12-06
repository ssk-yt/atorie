//! The window Atorie's Windows installer shows while it installs or updates the app (docs/07 §9.2).
//!
//! The installer (`desktop/windows/installer.nsi`) starts this program before it copies anything,
//! keeps its own window out of sight once this one shows, and talks to it through two small files
//! in the folder `--io` names:
//!
//! - `splash.in`, written by the installer: its progress (`0` to `100`), then `done` once the files
//!   are in, then `launched` once it started the app, or `quit` if the install failed.
//! - `splash.out`, written here: `up` once the window shows, `drawn` once the mark is drawn (the
//!   installer opens the app only then), and `bye` as this program ends.
//!
//! The window leaves once the app's own window shows. If none shows within 10 s of the launch, it
//! offers to open the app.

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
