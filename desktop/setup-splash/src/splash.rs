use std::ffi::c_void;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use std::{fs, thread};

use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Theme, Window, WindowBuilder};
use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM};
use windows_sys::Win32::Graphics::Dwm::{
    DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DwmSetWindowAttribute,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows_sys::Win32::UI::Shell::ExtractIconExW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowThreadProcessId, ICON_BIG, ICON_SMALL, IsWindowVisible, SendMessageW,
    WM_SETICON,
};
use windows_sys::core::BOOL;
use wry::{WebContext, WebViewBuilder};

const HTML: &str = include_str!("splash.html");
const UNINSTALL_HTML: &str = include_str!("uninstall.html");

/// The window must show within this, or this program ends and the installer shows its own window.
/// The installer waits 4 s.
const SHOW_WITHIN: Duration = Duration::from_millis(3500);
/// After the installer started the app, how long to wait for its window before offering to open it.
const LINK_AFTER_LAUNCH: Duration = Duration::from_secs(10);
/// Once the files are in but the installer never says it started the app (run by hand, without
/// `/R`), how long before offering to open it.
const LINK_AFTER_DONE: Duration = Duration::from_secs(30);
/// This program never outlives these, whatever the installer does.
const QUIT_AFTER_DONE: Duration = Duration::from_secs(120);
const QUIT_AFTER_START: Duration = Duration::from_secs(600);
const POLL: Duration = Duration::from_millis(150);

enum Message {
    Ipc(String),
    Status(String),
    AppShown,
    ShowLink,
    Quit,
}

struct Args {
    mode: String,
    theme: String,
    from: String,
    to: String,
    io: PathBuf,
    app: Option<PathBuf>,
    data: Option<PathBuf>,
    icon: Option<PathBuf>,
    /// Atorie was open when the installer started: the page asks before going on.
    running: bool,
}

fn parse_args() -> Args {
    let mut args = Args {
        mode: "install".into(),
        theme: "dark".into(),
        from: String::new(),
        to: String::new(),
        io: std::env::temp_dir(),
        app: None,
        data: None,
        icon: None,
        running: false,
    };
    let mut items = std::env::args().skip(1);
    while let Some(flag) = items.next() {
        let Some(value) = items.next() else { break };
        match flag.as_str() {
            "--mode" => args.mode = value,
            "--theme" => args.theme = value,
            "--from" => args.from = value,
            "--to" => args.to = value,
            "--io" => args.io = PathBuf::from(value),
            "--app" => args.app = Some(PathBuf::from(value)),
            "--data" => args.data = Some(PathBuf::from(value)),
            "--icon" => args.icon = Some(PathBuf::from(value)),
            "--running" => args.running = value == "1",
            _ => {}
        }
    }
    args
}

fn write_state(io: &Path, state: &str) {
    let _ = fs::write(io.join("splash.out"), state);
}

pub fn run() {
    let args = parse_args();
    let io = args.io.clone();
    let dark = args.theme != "light";

    let event_loop = EventLoopBuilder::<Message>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let window = match WindowBuilder::new()
        .with_title("Atorie")
        .with_inner_size(LogicalSize::new(560.0, 360.0))
        .with_resizable(false)
        .with_maximizable(false)
        .with_decorations(false)
        .with_undecorated_shadow(true)
        .with_visible(false)
        .with_theme(Some(if dark { Theme::Dark } else { Theme::Light }))
        .build(&event_loop)
    {
        Ok(window) => window,
        Err(_) => return write_state(&io, "bye"),
    };
    round_corners(&window);
    if let Some(icon) = &args.icon {
        set_icon(&window, icon);
    }

    let mut context = WebContext::new(args.data.clone());
    let ipc = proxy.clone();
    let background = if dark {
        (0x16, 0x15, 0x14, 255)
    } else {
        (0xF3, 0xF1, 0xEA, 255)
    };
    let webview = match WebViewBuilder::new_with_web_context(&mut context)
        .with_html(page(&args))
        .with_background_color(background)
        .with_ipc_handler(move |request| {
            let _ = ipc.send_event(Message::Ipc(request.body().clone()));
        })
        .build(&window)
    {
        Ok(webview) => webview,
        Err(_) => return write_state(&io, "bye"),
    };

    let shown = Arc::new(AtomicBool::new(false));
    {
        let shown = shown.clone();
        let proxy = proxy.clone();
        thread::spawn(move || {
            thread::sleep(SHOW_WITHIN);
            if !shown.load(Ordering::SeqCst) {
                let _ = proxy.send_event(Message::Quit);
            }
        });
    }
    watch_installer(proxy.clone(), io.join("splash.in"), args.app.clone());

    let app = args.app.clone();
    let mut webview = Some(webview);
    let mut context = Some(context);
    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        let eval = |webview: &Option<wry::WebView>, script: &str| {
            if let Some(webview) = webview {
                let _ = webview.evaluate_script(script);
            }
        };
        match event {
            Event::UserEvent(Message::Ipc(message)) => match message.as_str() {
                "ready" => {
                    if !shown.swap(true, Ordering::SeqCst) {
                        center(&window);
                        window.set_visible(true);
                        window.set_focus();
                        write_state(&io, "up");
                    }
                }
                "drawn" => write_state(&io, "drawn"),
                "drag" => {
                    let _ = window.drag_window();
                }
                "open" => {
                    if let Some(app) = &app {
                        let _ = Command::new(app).spawn();
                    }
                }
                "close" => {
                    let _ = proxy.send_event(Message::Quit);
                }
                // The answers the installer waits for: close the open app and go on, or uninstall,
                // with or without the settings and sign-in.
                "close-app" | "uninstall" | "uninstall-data" => write_state(&io, &message),
                _ => {}
            },
            Event::UserEvent(Message::Status(status)) => {
                let value = serde_json::to_string(&status).unwrap_or_default();
                eval(&webview, &format!("window.splash.status({value})"));
            }
            Event::UserEvent(Message::ShowLink) => eval(&webview, "window.splash.link()"),
            Event::UserEvent(Message::AppShown) => {
                eval(&webview, "window.splash.leave()");
                let proxy = proxy.clone();
                thread::spawn(move || {
                    thread::sleep(Duration::from_millis(400));
                    let _ = proxy.send_event(Message::Quit);
                });
            }
            Event::UserEvent(Message::Quit)
            | Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                webview.take();
                context.take();
                write_state(&io, "bye");
                *control_flow = ControlFlow::Exit;
            }
            _ => {}
        }
    });
}

/// The page, with this window's settings ahead of its script.
fn page(args: &Args) -> String {
    let setup = serde_json::json!({
        "mode": args.mode,
        "theme": args.theme,
        "from": args.from,
        "to": args.to,
        "running": args.running,
    })
    .to_string()
    .replace('<', "\\u003c");
    let html = if args.mode == "uninstall" {
        UNINSTALL_HTML
    } else {
        HTML
    };
    html.replacen(
        "<head>",
        &format!("<head><script>window.SETUP = {setup}</script>"),
        1,
    )
}

/// Follows the installer's file: its progress to the page, then the app's window once it started it.
fn watch_installer(proxy: EventLoopProxy<Message>, input: PathBuf, app: Option<PathBuf>) {
    thread::spawn(move || {
        let started = Instant::now();
        let mut last = String::new();
        let mut done_at: Option<Instant> = None;
        let mut launched_at: Option<Instant> = None;
        let mut link_shown = false;
        loop {
            if let Ok(text) = fs::read_to_string(&input) {
                let text = text.trim();
                if !text.is_empty() && text != last {
                    last = text.to_string();
                    // The install failed or was cancelled: the installer shows its own window.
                    if text == "quit" {
                        let _ = proxy.send_event(Message::Quit);
                        return;
                    }
                    if text == "done" || text == "launched" {
                        done_at.get_or_insert_with(Instant::now);
                    }
                    if text == "launched" {
                        launched_at.get_or_insert_with(Instant::now);
                    }
                    if proxy.send_event(Message::Status(last.clone())).is_err() {
                        return;
                    }
                }
            }
            if let Some(done) = done_at {
                if app.as_deref().is_some_and(app_window_shown) {
                    let _ = proxy.send_event(Message::AppShown);
                    return;
                }
                let late = launched_at.map_or(done.elapsed() >= LINK_AFTER_DONE, |at| {
                    at.elapsed() >= LINK_AFTER_LAUNCH
                });
                if late && !link_shown {
                    link_shown = true;
                    let _ = proxy.send_event(Message::ShowLink);
                }
                if done.elapsed() >= QUIT_AFTER_DONE {
                    let _ = proxy.send_event(Message::Quit);
                    return;
                }
            } else if started.elapsed() >= QUIT_AFTER_START {
                let _ = proxy.send_event(Message::Quit);
                return;
            }
            thread::sleep(POLL);
        }
    });
}

fn hwnd(window: &Window) -> HWND {
    window.hwnd() as HWND
}

fn center(window: &Window) {
    let Some(monitor) = window
        .current_monitor()
        .or_else(|| window.primary_monitor())
    else {
        return;
    };
    let (area, origin, size) = (monitor.size(), monitor.position(), window.outer_size());
    window.set_outer_position(PhysicalPosition::new(
        origin.x + (area.width as i32 - size.width as i32) / 2,
        origin.y + (area.height as i32 - size.height as i32) / 2,
    ));
}

/// Windows 11 rounds a window without a frame only when asked; Windows 10 ignores this.
fn round_corners(window: &Window) {
    let preference = DWMWCP_ROUND;
    unsafe {
        DwmSetWindowAttribute(
            hwnd(window),
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            &preference as *const _ as *const c_void,
            size_of_val(&preference) as u32,
        );
    }
}

/// The installer's icon, which is the app's, for the title bar and the taskbar.
fn set_icon(window: &Window, file: &Path) {
    let path = wide(file);
    let mut large = std::ptr::null_mut();
    let mut small = std::ptr::null_mut();
    unsafe {
        if ExtractIconExW(path.as_ptr(), 0, &mut large, &mut small, 1) == 0 {
            return;
        }
        if !large.is_null() {
            SendMessageW(hwnd(window), WM_SETICON, ICON_BIG as usize, large as isize);
        }
        if !small.is_null() {
            SendMessageW(
                hwnd(window),
                WM_SETICON,
                ICON_SMALL as usize,
                small as isize,
            );
        }
    }
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

/// Whether a process started from `app` shows a window.
fn app_window_shown(app: &Path) -> bool {
    struct Search {
        target: String,
        name: String,
        canonical: Option<PathBuf>,
        found: bool,
    }

    unsafe extern "system" fn visit(window: HWND, lparam: LPARAM) -> BOOL {
        let search = unsafe { &mut *(lparam as *mut Search) };
        if unsafe { IsWindowVisible(window) } == 0 {
            return 1;
        }
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(window, &mut pid) };
        if pid == 0 || pid == std::process::id() {
            return 1;
        }
        let Some(path) = process_path(pid) else {
            return 1;
        };
        let path = path.to_lowercase();
        // The same file under another spelling (a short name, another case): compare where they lead.
        let same = path == search.target
            || (path.ends_with(&search.name)
                && search.canonical.is_some()
                && fs::canonicalize(&path).ok() == search.canonical);
        if same {
            search.found = true;
            return 0;
        }
        1
    }

    let target = app.to_string_lossy().to_lowercase();
    let name = app
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let mut search = Search {
        target,
        name,
        canonical: fs::canonicalize(app).ok(),
        found: false,
    };
    unsafe { EnumWindows(Some(visit), &mut search as *mut Search as LPARAM) };
    search.found
}

fn process_path(pid: u32) -> Option<String> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let mut buffer = [0u16; 1024];
        let mut length = buffer.len() as u32;
        let ok = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            buffer.as_mut_ptr(),
            &mut length,
        );
        CloseHandle(process);
        (ok != 0).then(|| String::from_utf16_lossy(&buffer[..length as usize]))
    }
}
