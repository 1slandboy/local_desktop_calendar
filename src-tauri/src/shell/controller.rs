//! Runs the shell state machine against the real window: shows and hides it, switches between widget and pill,
//! restores and clamps its position, saves it, applies the glass and talks to the page.
//!
//! Visibility is changed with Win32 `ShowWindow`, never with Tauri's `show()` / `hide()`: the toolkit puts the
//! caption and frame style bits back whenever it shows the window, which makes Windows paint a caption bar and
//! freezes the window on an Alt tap. Stripping the bits before the first Win32 show means they stay stripped.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU8, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Position, Size,
    WebviewWindow,
};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, HWND_NOTOPMOST, HWND_TOPMOST,
    IsIconic, IsWindowVisible, SW_HIDE, SW_RESTORE, SW_SHOW, SW_SHOWNA, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, SetForegroundWindow, SetWindowPos, ShowWindow,
};

use super::app_log;
use super::geometry::{
    self, MonitorInfo, PILL_SIZE, Rect, WIDGET_MAX, WIDGET_MIN, monitor_index_for, restore_pill,
    restore_widget, to_saved,
};
use super::memory::{self, Memory, Moment};
use super::note_flush;
use super::settings::{self, WindowSettings};
use super::state::{Machine, Outcome, ShellState, Trigger, Visible, enqueue};
use super::transition;
use crate::window::frame::{self, Hook};
use crate::window::glass::{self, GlassMode};
use crate::window::{backdrop, coverage, layered, style, transparency};

pub const WINDOW_LABEL: &str = "widget";
/// Pause after the window is in front, before the backdrop is woken.
const WAKE_UP_DELAY: Duration = Duration::from_millis(600);
/// Pause after the wake-up before the window is brought to the front.
const WAKE_UP_SETTLE: Duration = Duration::from_millis(300);
/// Settling delay after a move or resize before the window is clamped and its position saved.
const SETTLE_DELAY: Duration = Duration::from_millis(400);
/// No transition takes this long; one that does is ended, so that a fault can never leave the window stuck.
const TRANSITION_LIMIT: Duration = Duration::from_secs(3);
/// After a start, how long before the memory target is set for the state the start ended in (the page loads first).
const MEMORY_START_SETTLE: Duration = Duration::from_secs(3);

/// What the page needs to draw itself.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellPayload {
    pub state: ShellState,
    /// "on" when the native glass is engaged, "off" when the opaque tint must be drawn.
    pub glass: &'static str,
    pub glass_detail: &'static str,
    /// CSS radius of the window corners in logical px (8 on Windows 11, 0 elsewhere).
    pub corner_radius: u32,
    pub theme: String,
    /// Test builds only: which build this is (commit and build time). `None` in release builds.
    pub build: Option<&'static str>,
    /// Set while the window is invisible for a pill <-> widget swap: the page draws the new view without an
    /// entry animation and answers with `transition_ready(id)` once it has painted.
    pub transition: Option<u64>,
}

struct Inner {
    machine: Machine,
    settings: WindowSettings,
    glass: GlassMode,
    last_transparency: bool,
}

pub struct Shell {
    inner: Mutex<Inner>,
    data_dir: PathBuf,
    generation: AtomicU64,
    quitting: AtomicBool,
    /// The backdrop was woken while the window was in front (see `engage_glass`).
    engaged: AtomicBool,
    /// A wake-up is under way.
    engaging: AtomicBool,
    /// The latest show asked for the keyboard focus (false for a login start).
    expect_focus: AtomicBool,
    /// Id of the latest pill <-> widget transition; a worker whose id is stale stops touching the window.
    transition_gen: AtomicU64,
    /// A transition is under way (further collapse/expand requests are ignored until it ends).
    transition_active: AtomicBool,
    /// The window change a transition applies while the window is invisible; whoever takes it runs it.
    pending_swap: Mutex<Option<(Outcome, ShellState)>>,
    /// Requests that arrived during a transition (see `state::enqueue`). Only the main thread touches it.
    queued: Mutex<Vec<Trigger>>,
    /// When the running transition started, to end one that never finishes.
    transition_started: Mutex<Instant>,
    /// The window handle, kept so that worker threads never have to ask the main thread for it.
    hwnd: AtomicIsize,
    /// The highest transition id the page has reported as painted.
    ack: (Mutex<u64>, Condvar),
    /// The last opacity set (test builds log it next to the size change).
    alpha: AtomicU8,
    /// WebView2's memory usage target (see `memory.rs`).
    memory: Memory,
}

/// Test builds only: append a line to the file named by `DGC_TEST_LOG`.
#[cfg(feature = "test-hooks")]
fn trace(message: &str) {
    use std::io::Write;
    let message = &format!(
        "{} {message}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis())
    );
    if let Some(path) = std::env::var_os("DGC_TEST_LOG")
        && let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
    {
        let _ = writeln!(file, "{message}");
    }
}

#[cfg(feature = "test-hooks")]
pub const fn build_info() -> Option<&'static str> {
    Some(env!("DGC_BUILD_INFO"))
}

#[cfg(not(feature = "test-hooks"))]
pub const fn build_info() -> Option<&'static str> {
    None
}

pub fn theme_is_dark(theme: &str) -> bool {
    matches!(theme, "glass" | "black")
}

impl Shell {
    pub fn new(data_dir: PathBuf, settings: WindowSettings) -> Self {
        let machine = Machine::new(settings.last_visible);
        Self {
            inner: Mutex::new(Inner {
                machine,
                settings,
                glass: GlassMode::Off(glass::OffReason::DwmCallFailed),
                last_transparency: true,
            }),
            data_dir,
            generation: AtomicU64::new(0),
            quitting: AtomicBool::new(false),
            engaged: AtomicBool::new(false),
            engaging: AtomicBool::new(false),
            expect_focus: AtomicBool::new(true),
            transition_gen: AtomicU64::new(0),
            transition_active: AtomicBool::new(false),
            pending_swap: Mutex::new(None),
            ack: (Mutex::new(0), Condvar::new()),
            queued: Mutex::new(Vec::new()),
            transition_started: Mutex::new(Instant::now()),
            hwnd: AtomicIsize::new(0),
            alpha: AtomicU8::new(255),
            memory: Memory::default(),
        }
    }

    pub const fn memory(&self) -> &Memory {
        &self.memory
    }

    pub fn is_quitting(&self) -> bool {
        self.quitting.load(Ordering::Relaxed)
    }

    fn settings_path(&self) -> PathBuf {
        settings::path_in(&self.data_dir)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

fn shell(app: &AppHandle) -> tauri::State<'_, Shell> {
    app.state::<Shell>()
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(WINDOW_LABEL)
}

fn hwnd_of(window: &WebviewWindow) -> Option<HWND> {
    window.hwnd().ok()
}

pub fn payload(app: &AppHandle) -> ShellPayload {
    let shell = shell(app);
    let inner = shell.lock();
    ShellPayload {
        state: inner.machine.state(),
        glass: if inner.glass.is_on() { "on" } else { "off" },
        glass_detail: inner.glass.describe(),
        corner_radius: glass::corner_radius_css(),
        theme: inner.settings.theme.clone(),
        build: build_info(),
        transition: None,
    }
}

fn emit_changed(app: &AppHandle) {
    let _ = app.emit("shell-changed", payload(app));
}

fn emit_transition(app: &AppHandle, id: u64) {
    let mut payload = payload(app);
    payload.transition = Some(id);
    let _ = app.emit("shell-changed", payload);
}

fn save(shell: &Shell, inner: &Inner) {
    let _ = settings::save(&shell.settings_path(), &inner.settings);
}

// ---- monitors and placement -------------------------------------------------------------------------------------

fn monitors(app: &AppHandle) -> (Vec<MonitorInfo>, usize) {
    let list = app.available_monitors().unwrap_or_default();
    let primary = app.primary_monitor().ok().flatten();
    let infos: Vec<MonitorInfo> = list
        .iter()
        .map(|m| {
            let work = m.work_area();
            let name = m
                .name()
                .cloned()
                .unwrap_or_else(|| format!("monitor-{}-{}", m.position().x, m.position().y));
            MonitorInfo {
                name,
                work: Rect::new(
                    work.position.x,
                    work.position.y,
                    work.size.width as i32,
                    work.size.height as i32,
                ),
                scale: m.scale_factor(),
            }
        })
        .collect();
    let primary_idx = primary
        .and_then(|p| list.iter().position(|m| m.position() == p.position()))
        .unwrap_or(0);
    if infos.is_empty() {
        // No monitor information at all: a plausible default keeps the shell working.
        return (
            vec![MonitorInfo {
                name: "default".into(),
                work: Rect::new(0, 0, 1920, 1040),
                scale: 1.0,
            }],
            0,
        );
    }
    (infos, primary_idx)
}

fn current_rect(window: &WebviewWindow) -> Option<Rect> {
    let pos = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    Some(Rect::new(
        pos.x,
        pos.y,
        size.width as i32,
        size.height as i32,
    ))
}

fn place(window: &WebviewWindow, rect: Rect) {
    let _ = window.set_position(Position::Physical(PhysicalPosition::new(rect.x, rect.y)));
    let _ = window.set_size(Size::Physical(PhysicalSize::new(
        rect.w.max(1) as u32,
        rect.h.max(1) as u32,
    )));
}

/// Widget: resizable between the minimum and maximum. Pill: a fixed size.
fn set_size_limits(window: &WebviewWindow, visible: Visible) {
    let (min, max) = match visible {
        Visible::Widget => (WIDGET_MIN, WIDGET_MAX),
        Visible::Pill => (PILL_SIZE, PILL_SIZE),
    };
    let _ = window.set_min_size(Some(Size::Logical(LogicalSize::new(min.0, min.1))));
    let _ = window.set_max_size(Some(Size::Logical(LogicalSize::new(max.0, max.1))));
}

fn record_current(app: &AppHandle, inner: &mut Inner) {
    let Some(window) = window(app) else { return };
    let Some(rect) = current_rect(&window) else {
        return;
    };
    let (monitors, primary) = monitors(app);
    let saved = to_saved(
        &rect,
        &monitors[monitor_index_for(&rect, &monitors, primary)],
    );
    match inner.machine.state() {
        ShellState::Widget => inner.settings.widget = Some(saved),
        ShellState::Pill => inner.settings.pill = Some(saved),
        ShellState::Hidden => {}
    }
}

// ---- showing, hiding, bringing to the front --------------------------------------------------------------------

/// Shows the window without taking the keyboard focus (a login start).
fn show_no_activate(hwnd: HWND) {
    // SAFETY: plain window-management calls on a window owned by this process.
    unsafe {
        let _ = ShowWindow(hwnd, SW_SHOWNA);
    }
}

fn hide(hwnd: HWND) {
    // SAFETY: plain window-management call on a window owned by this process.
    unsafe {
        let _ = ShowWindow(hwnd, SW_HIDE);
    }
}

/// Puts the window above the normal windows without touching the focus. It is not left always-on-top: the next
/// window that is clicked covers it like any other.
fn raise_without_focus(hwnd: HWND) {
    // SAFETY: plain window-management calls on a window owned by this process.
    unsafe {
        let keep = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
        let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, keep);
        let _ = SetWindowPos(hwnd, Some(HWND_NOTOPMOST), 0, 0, 0, 0, keep);
    }
}

/// Brings the window to the front, restoring it if it was minimized. A topmost-then-normal step puts it above
/// every other window even when Windows refuses the keyboard focus to this process (a second launch).
fn bring_to_front(hwnd: HWND) {
    // SAFETY: plain window-management calls on a window owned by this process.
    unsafe {
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        } else if !IsWindowVisible(hwnd).as_bool() {
            // Only when hidden: showing an already visible window again would undo the backdrop wake-up.
            let _ = ShowWindow(hwnd, SW_SHOW);
        }
        let keep = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
        let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, keep);
        let _ = SetWindowPos(hwnd, Some(HWND_NOTOPMOST), 0, 0, 0, 0, keep);
        // Windows only lets the foreground process hand out the foreground. Sharing the input queue of whoever
        // has it for this one call is the usual way to get in front (no synthetic key presses).
        let foreground = GetForegroundWindow();
        let other = GetWindowThreadProcessId(foreground, None);
        let ours = GetCurrentThreadId();
        let attach = other != 0 && other != ours;
        if attach {
            let _ = AttachThreadInput(ours, other, true);
        }
        let _ = BringWindowToTop(hwnd);
        let _ = SetForegroundWindow(hwnd);
        if attach {
            let _ = AttachThreadInput(ours, other, false);
        }
    }
}

// ---- the main entry: apply a trigger -----------------------------------------------------------------------------

/// Applies a trigger to the state machine and brings the window to the matching state.
pub fn trigger(app: &AppHandle, trigger: Trigger) {
    let Some(window) = window(app) else { return };
    let Some(hwnd) = hwnd_of(&window) else { return };
    if shell(app).transition_active.load(Ordering::Relaxed) {
        let stuck = shell(app)
            .transition_started
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .elapsed()
            > TRANSITION_LIMIT;
        if !stuck {
            enqueue(
                &mut shell(app)
                    .queued
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner),
                trigger,
            );
            return;
        }
        app_log::line("a window transition did not finish; ended it");
        finish_transition_now(app, hwnd);
    }
    // A tray click on a widget that other windows cover brings it forward; on one that is on top it hides it.
    let trigger = if trigger == Trigger::TrayLeftClick
        && shell(app).lock().machine.state() != ShellState::Hidden
        && coverage::is_covered(hwnd)
    {
        Trigger::TrayRaise
    } else {
        trigger
    };
    let (outcome, before) = {
        let shell = shell(app);
        let mut inner = shell.lock();
        let before = inner.machine.state();
        record_current(app, &mut inner);
        let outcome = inner.machine.apply(trigger);
        inner.settings.last_visible = inner.machine.last_visible();
        save(&shell, &inner);
        (outcome, before)
    };
    if outcome.state != ShellState::Hidden {
        shell(app)
            .expect_focus
            .store(outcome.activate, Ordering::Relaxed);
    }
    // Going to the widget: NORMAL now, before any fade, so the page is ready as the window appears.
    memory::apply(app, shell(app).memory(), Moment::Requested, outcome.state);
    #[cfg(feature = "test-hooks")]
    trace(&format!(
        "rust: arrange start {before:?} -> {:?}",
        outcome.state
    ));
    #[allow(unused_mut)]
    let mut swap = matches!(
        (before, outcome.state),
        (ShellState::Widget, ShellState::Pill) | (ShellState::Pill, ShellState::Widget)
    );
    // Test builds only: `DGC_TEST_NO_TRANSITION=1` resizes at once, as before the crossfade (to compare memory).
    #[cfg(feature = "test-hooks")]
    if std::env::var_os("DGC_TEST_NO_TRANSITION").is_some() {
        swap = false;
    }
    // Hiding, and showing again (tray, second launch, the delayed login start), go the same way: the window is
    // never seen before the page has painted what it should show. A start by hand is left as it is: its page has
    // not loaded yet.
    let vanish = before != ShellState::Hidden && outcome.state == ShellState::Hidden;
    let appear = before == ShellState::Hidden
        && outcome.state != ShellState::Hidden
        && !matches!(trigger, Trigger::Startup { activate: true });
    if swap {
        start_transition(
            app,
            Kind::Swap,
            outcome,
            before,
            trigger == Trigger::Minimize,
        );
        return;
    }
    if vanish || appear {
        let kind = if vanish { Kind::Vanish } else { Kind::Appear };
        start_transition(app, kind, outcome, before, false);
        return;
    }
    arrange(app, &window, hwnd, outcome, before);
    #[cfg(feature = "test-hooks")]
    trace("rust: arrange done (window already resized)");
    engage_glass(app);
    #[cfg(feature = "test-hooks")]
    trace("rust: emit shell-changed");
    emit_changed(app);
    // Nothing to fade: settled at once. A start waits for its page instead (`settle_memory_later`).
    if !matches!(trigger, Trigger::Startup { .. }) {
        settle_memory(app);
    }
}

/// Sets the memory target for the state the shell has settled in, unless a transition is still running (its end
/// does it). Main thread only.
fn settle_memory(app: &AppHandle) {
    let shell = shell(app);
    if shell.transition_active.load(Ordering::Relaxed) {
        return;
    }
    let state = shell.lock().machine.state();
    memory::apply(app, shell.memory(), Moment::Settled, state);
}

/// After a start (by hand, or a login start that waits hidden), sets the memory target once the page has had time to
/// load. The worker only sleeps; the call is posted to the main thread.
pub fn settle_memory_later(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(MEMORY_START_SETTLE);
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || settle_memory(&handle));
    });
}

// ---- the crossfades: pill <-> widget, hiding and showing (see transition.rs) ------------------------------------

/// What a transition does to the window while it is invisible.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    /// Pill <-> widget: fade out, resize, fade in.
    Swap,
    /// Hide: fade out, then hide.
    Vanish,
    /// Show a hidden window: show it invisible, let the page paint, wake the glass, fade in.
    Appear,
}

/// Whether the fades play: Windows' "Animation effects" setting (test builds: `DGC_TEST_ANIMATIONS=off`).
fn animations_on() -> bool {
    #[cfg(feature = "test-hooks")]
    if std::env::var("DGC_TEST_ANIMATIONS").is_ok_and(|v| v == "off") {
        return false;
    }
    layered::animations_enabled()
}

/// The window handle as remembered at startup. Safe to call from any thread, unlike asking the window for it,
/// which waits for the main thread.
fn cached_hwnd(app: &AppHandle) -> Option<HWND> {
    let raw = shell(app).hwnd.load(Ordering::Relaxed);
    (raw != 0).then_some(HWND(raw as *mut core::ffi::c_void))
}

/// The widget's window handle as a number (0 before the window exists), for a dialog it should own. Never waits.
pub fn widget_hwnd(app: &AppHandle) -> isize {
    shell(app).hwnd.load(Ordering::Relaxed)
}

/// Asks the main thread to set the window opacity, unless the transition `id` has been replaced. Returns false when
/// it has. It never waits.
///
/// Threading rule for this file: a worker thread never calls a window method (they all wait for the main thread)
/// and never holds a lock while it waits for anything, so the main thread can never be stuck waiting for a worker.
fn set_alpha_for(app: &AppHandle, id: u64, alpha: u8) -> bool {
    if shell(app).transition_gen.load(Ordering::Relaxed) != id {
        return false;
    }
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let shell = shell(&handle);
        if shell.transition_gen.load(Ordering::Relaxed) != id {
            return;
        }
        let Some(hwnd) = cached_hwnd(&handle) else {
            return;
        };
        layered::set_alpha(hwnd, alpha);
        shell.alpha.store(alpha, Ordering::Relaxed);
        #[cfg(feature = "test-hooks")]
        {
            let size = window(&handle)
                .and_then(|w| w.outer_size().ok())
                .map_or((0, 0), |s| (s.width, s.height));
            trace(&format!("fade: alpha {alpha} size {}x{}", size.0, size.1));
        }
    })
    .is_ok()
}

fn start_transition(
    app: &AppHandle,
    kind: Kind,
    outcome: Outcome,
    before: ShellState,
    immediate: bool,
) {
    let shell = shell(app);
    let id = shell.transition_gen.fetch_add(1, Ordering::Relaxed) + 1;
    shell.transition_active.store(true, Ordering::Relaxed);
    *shell
        .transition_started
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Instant::now();
    *shell
        .pending_swap
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some((outcome, before));
    let app = app.clone();
    std::thread::spawn(move || match kind {
        Kind::Swap => transition_worker(&app, id, immediate),
        Kind::Vanish => vanish_worker(&app, id),
        Kind::Appear => appear_worker(&app, id),
    });
}

/// Runs the window change of the transition (resize, show, bring to the front) and tells the page to draw the new
/// view. Called with the window invisible. Whoever takes the pending swap runs it; nobody runs it twice.
fn apply_pending_swap(app: &AppHandle, id: Option<u64>) {
    let Some((outcome, before)) = shell(app)
        .pending_swap
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take()
    else {
        return;
    };
    let Some(window) = window(app) else { return };
    let Some(hwnd) = hwnd_of(&window) else { return };
    #[cfg(feature = "test-hooks")]
    trace(&format!(
        "swap: window change at alpha {}",
        shell(app).alpha.load(Ordering::Relaxed)
    ));
    arrange(app, &window, hwnd, outcome, before);
    if outcome.state == ShellState::Hidden || before == ShellState::Hidden {
        // Hiding loses the backdrop wake-up; a show wakes it again while the window is still invisible.
        shell(app).engaged.store(false, Ordering::Relaxed);
    } else {
        engage_glass(app);
    }
    match id {
        Some(id) => emit_transition(app, id),
        None => emit_changed(app),
    }
    #[cfg(feature = "test-hooks")]
    trace(&format!(
        "swap: window changed, view emitted, size {}x{}",
        window.outer_size().map_or(0, |s| s.width),
        window.outer_size().map_or(0, |s| s.height)
    ));
}

/// Ends a running transition immediately: the pending window change is applied and the window is opaque again.
/// Main thread only, and only as a safety net.
fn finish_transition_now(app: &AppHandle, hwnd: HWND) {
    let shell = shell(app);
    shell.transition_gen.fetch_add(1, Ordering::Relaxed);
    apply_pending_swap(app, None);
    layered::set_alpha(hwnd, 255);
    shell.alpha.store(255, Ordering::Relaxed);
    shell.transition_active.store(false, Ordering::Relaxed);
}

/// Test builds only: `DGC_TEST_FADE_SLOW=20` stretches the fades 20 times so a frame can be captured mid-fade.
fn fade_scale() -> f64 {
    #[cfg(feature = "test-hooks")]
    if let Some(n) = std::env::var("DGC_TEST_FADE_SLOW")
        .ok()
        .and_then(|v| v.parse::<f64>().ok())
    {
        return n.max(1.0);
    }
    1.0
}

/// Fades with `alpha_at(elapsed)` over `total`. Returns false when the transition was replaced.
fn run_fade(app: &AppHandle, id: u64, total: Duration, alpha_at: fn(Duration) -> u8) -> bool {
    let scale = fade_scale();
    let start = Instant::now();
    loop {
        let elapsed = start.elapsed().div_f64(scale);
        if !set_alpha_for(app, id, alpha_at(elapsed.min(total))) {
            return false;
        }
        if elapsed >= total {
            return true;
        }
        std::thread::sleep(transition::STEP);
    }
}

/// Runs the pending window change on the main thread and waits for it. False: the main thread did not answer.
fn apply_on_main(app: &AppHandle, id: u64) -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    let queued = app.run_on_main_thread(move || {
        if shell(&handle).transition_gen.load(Ordering::Relaxed) == id {
            apply_pending_swap(&handle, Some(id));
        }
        let _ = tx.send(());
    });
    queued.is_ok() && rx.recv_timeout(Duration::from_secs(2)).is_ok()
}

/// Waits until the page reports that it painted the view of transition `id` at the window's size, then one more
/// frame.
fn wait_for_paint(app: &AppHandle, id: u64) {
    {
        let (lock, cvar) = &shell(app).ack;
        let acked = lock
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let missed = cvar
            .wait_timeout_while(acked, transition::READY_TIMEOUT, |acked| *acked < id)
            .is_ok_and(|(_, result)| result.timed_out());
        if missed {
            app_log::line("the page did not report painting in time; shown anyway");
        }
    }
    #[cfg(feature = "test-hooks")]
    trace("swap: page ready (or timed out)");
    std::thread::sleep(transition::PRESENT_PAUSE);
}

/// Marks the transition `id` as over, unless another one has replaced it, and then applies what was asked for in
/// the meantime. Runs on the main thread.
fn end_transition(app: &AppHandle, id: u64) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let shell = shell(&handle);
        if shell.transition_gen.load(Ordering::Relaxed) != id {
            return;
        }
        shell.transition_active.store(false, Ordering::Relaxed);
        #[cfg(feature = "test-hooks")]
        trace("transition: done");
        // One at a time: a request that starts a new fade leaves the rest waiting for that one.
        while !shell.transition_active.load(Ordering::Relaxed) {
            let next = {
                let mut queued = shell
                    .queued
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                (!queued.is_empty()).then(|| queued.remove(0))
            };
            let Some(next) = next else { break };
            trigger(&handle, next);
        }
        // Settled (after the fade out and the window change, and after whatever was queued): LOW for the pill and
        // hidden. A queued request that started another transition leaves it to that one's end.
        settle_memory(&handle);
    });
}

/// The last step of showing a view: the fade in (or, with animations off, full opacity at once).
fn fade_in(app: &AppHandle, id: u64, fade: bool) {
    let ok = !fade || run_fade(app, id, transition::FADE_IN, transition::fade_in_alpha);
    if ok && set_alpha_for(app, id, 255) {
        end_transition(app, id);
    }
}

fn vanish_worker(app: &AppHandle, id: u64) {
    if animations_on()
        && !(set_alpha_for(app, id, 255)
            && run_fade(app, id, transition::FADE_OUT, transition::fade_out_alpha))
    {
        return;
    }
    if apply_on_main(app, id) {
        end_transition(app, id);
    } else {
        finish_transition_now_off_thread(app, id);
    }
}

/// Holds the "a wake-up is under way" flag while a window is being shown, so that nothing else wakes the glass in
/// the middle of it. Dropped early (the transition was replaced), it hands the wake-up back to the normal path.
struct HoldWakeUp<'a>(&'a AppHandle);

impl<'a> HoldWakeUp<'a> {
    fn take(app: &'a AppHandle) -> Self {
        for _ in 0..50 {
            if !shell(app).engaging.swap(true, Ordering::Relaxed) {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        Self(app)
    }
}

impl Drop for HoldWakeUp<'_> {
    fn drop(&mut self) {
        shell(self.0).engaging.store(false, Ordering::Relaxed);
        engage_glass(self.0); // a no-op when the glass has been woken
    }
}

fn appear_worker(app: &AppHandle, id: u64) {
    let fade = animations_on();
    // Invisible before it is shown: whatever the page last drew is never seen.
    if !set_alpha_for(app, id, 0) {
        return;
    }
    let held = HoldWakeUp::take(app);
    if !apply_on_main(app, id) {
        finish_transition_now_off_thread(app, id);
        return;
    }
    wait_for_paint(app, id);
    // The wake-up hides and re-shows the window: it happens now, while that cannot be seen.
    if shell(app).transition_gen.load(Ordering::Relaxed) == id && shell(app).lock().glass.is_on() {
        std::thread::sleep(transition::APPEAR_SETTLE);
        wake_glass(app, transition::APPEAR_AFTER_WAKE);
    }
    drop(held);
    fade_in(app, id, fade);
}

fn transition_worker(app: &AppHandle, id: u64, immediate: bool) {
    let fade = animations_on();
    // 1. The old view fades out as one card (not for a minimize: that window is already leaving).
    let ok = if fade && !immediate {
        set_alpha_for(app, id, 255)
            && run_fade(app, id, transition::FADE_OUT, transition::fade_out_alpha)
    } else {
        set_alpha_for(app, id, 0)
    };
    if !ok {
        return;
    }
    // 2. Fully invisible: change the window on the main thread and let the page draw the new view.
    if !apply_on_main(app, id) {
        finish_transition_now_off_thread(app, id);
        return;
    }
    // 3. Wait until the page has painted it.
    wait_for_paint(app, id);
    // 4. The new view fades in as one card.
    fade_in(app, id, fade);
}

/// The main thread did not answer in time: give up on the animation, make the window opaque and end the transition
/// (both happen whenever the main thread gets to them).
fn finish_transition_now_off_thread(app: &AppHandle, id: u64) {
    let _ = set_alpha_for(app, id, 255);
    end_transition(app, id);
}

/// The page reports that it has painted the view of transition `id`.
pub fn transition_ready(app: &AppHandle, id: u64) {
    let (lock, cvar) = &shell(app).ack;
    let mut acked = lock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if *acked < id {
        *acked = id;
    }
    cvar.notify_all();
    #[cfg(feature = "test-hooks")]
    trace(&format!("page: ready {id}"));
}

fn arrange(
    app: &AppHandle,
    window: &WebviewWindow,
    hwnd: HWND,
    outcome: Outcome,
    before: ShellState,
) {
    match outcome.state {
        ShellState::Hidden => hide(hwnd),
        ShellState::Widget | ShellState::Pill => {
            let visible = if outcome.state == ShellState::Widget {
                Visible::Widget
            } else {
                Visible::Pill
            };
            if before != outcome.state || before == ShellState::Hidden {
                let (monitors, primary) = monitors(app);
                let shell = shell(app);
                let inner = shell.lock();
                let widget_rect =
                    restore_widget(inner.settings.widget.as_ref(), &monitors, primary).0;
                let rect = match visible {
                    Visible::Widget => widget_rect,
                    Visible::Pill => restore_pill(
                        inner.settings.pill.as_ref(),
                        &widget_rect,
                        &monitors,
                        primary,
                    ),
                };
                drop(inner);
                // Relax the limits first so the new size is accepted, then set the limits for this state.
                let _ = window.set_min_size(None::<Size>);
                let _ = window.set_max_size(None::<Size>);
                place(window, rect);
                set_size_limits(window, visible);
            }
            if outcome.activate {
                bring_to_front(hwnd);
            } else {
                // A login start: on top of the other windows so that it is seen, without taking the focus.
                show_no_activate(hwnd);
                raise_without_focus(hwnd);
            }
        }
    }
}

/// Makes DWM engage the backdrop. What was measured on Windows 11 (build 26300):
///   - a hide-then-show engages it while the window is the foreground window, or, without the focus, once the window
///     has been told to look active (`glass::look_active`);
///   - once engaged it stays engaged when the window loses focus;
///   - hiding the window (tray) and showing it again loses it, so this runs after every such show;
///   - the hide-then-show must come from another thread (or process), not from inside the event loop.
///
/// So this waits (on a worker thread) for the window to be in front when it was asked to take the focus, then wakes
/// it once, with or without the focus. It never takes the focus itself. A no-op once engaged.
pub fn engage_glass(app: &AppHandle) {
    let state = shell(app);
    if state.engaged.load(Ordering::Relaxed) || state.engaging.swap(true, Ordering::Relaxed) {
        return;
    }
    if !state.lock().glass.is_on() {
        state.engaging.store(false, Ordering::Relaxed);
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        engage_worker(&app);
        shell(&app).engaging.store(false, Ordering::Relaxed);
    });
}

fn engage_worker(app: &AppHandle) {
    #[allow(unused_mut)]
    let mut settle = WAKE_UP_DELAY;
    #[cfg(feature = "test-hooks")]
    if let Some(ms) = std::env::var("DGC_TEST_WAKE_DELAY_MS")
        .ok()
        .and_then(|v| v.parse().ok())
    {
        settle = Duration::from_millis(ms);
    }
    // A window that was asked to come to the front is given up to 2 s to get there. A login start never takes the
    // focus, so there is nothing to wait for.
    if shell(app).expect_focus.load(Ordering::Relaxed) {
        for _ in 0..40 {
            let Some(hwnd) = visible_hwnd(app) else {
                return;
            };
            // SAFETY: plain query.
            if unsafe { GetForegroundWindow() } == hwnd {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    // Let the first frame settle before waking the backdrop.
    std::thread::sleep(settle);
    wake_glass(app, WAKE_UP_SETTLE);
}

/// One wake-up of the backdrop, from a worker thread, with or without the keyboard focus. Returns once the core has
/// checked the result and told the page.
fn wake_glass(app: &AppHandle, after: Duration) {
    let Some(hwnd) = visible_hwnd(app) else {
        return;
    };
    // SAFETY: plain query.
    let in_front = unsafe { GetForegroundWindow() } == hwnd;
    if !in_front {
        glass::look_active(hwnd);
    }
    #[cfg(feature = "test-hooks")]
    trace(&format!(
        "engage: wake_up from the worker thread (in front: {in_front})"
    ));
    glass::wake_up(hwnd);
    shell(app).engaged.store(true, Ordering::Relaxed);
    std::thread::sleep(after);
    let (tx, rx) = std::sync::mpsc::channel();
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(hwnd) = visible_hwnd(&app2) else {
            return;
        };
        style::strip_frame_bits(hwnd);
        // The hide takes the focus away from a window that had it, so put it back (the backdrop stays engaged). A
        // window that did not have the focus is left alone.
        if in_front {
            bring_to_front(hwnd);
        }
        {
            let shell = shell(&app2);
            let mut inner = shell.lock();
            if inner.glass.is_on() {
                inner.glass = glass::verify(hwnd);
            }
        }
        emit_changed(&app2);
        let _ = tx.send(());
    });
    let _ = rx.recv_timeout(Duration::from_secs(1));
}

/// The window handle, unless the window is hidden right now.
fn visible_hwnd(app: &AppHandle) -> Option<HWND> {
    if shell(app).lock().machine.state() == ShellState::Hidden {
        return None;
    }
    cached_hwnd(app)
}

// ---- events from the window and the system ----------------------------------------------------------------------

pub fn on_close_requested(app: &AppHandle) {
    trigger(app, Trigger::CloseRequest);
}

pub fn on_second_launch(app: &AppHandle) {
    trigger(app, Trigger::SecondLaunch);
}

pub fn quit(app: &AppHandle) {
    app_log::line("tray Quit chosen");
    // The tray handler runs on the main thread: the same wait as at shutdown, pumping messages (BUILD_V1.md 4.10).
    note_flush::before_exit(app, note_flush::DEADLINE);
    shell(app).quitting.store(true, Ordering::Relaxed);
    app.exit(0);
}

/// `WM_QUERYENDSESSION`: the page saves the note before Windows gets its answer. Runs on the window thread, inside the
/// window procedure, and returns within `timeout` (test builds call it with a shorter one).
pub fn on_query_end_session(app: &AppHandle, timeout: Duration) -> note_flush::Flush {
    note_flush::before_exit(app, timeout)
}

/// A move or resize happened. Once it has settled, keep the window inside the work area and save its place.
pub fn on_geometry_changed(app: &AppHandle) {
    let generation = shell(app).generation.fetch_add(1, Ordering::Relaxed) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(SETTLE_DELAY);
        let app2 = app.clone();
        let _ = app.run_on_main_thread(move || settle(&app2, generation));
    });
}

fn settle(app: &AppHandle, generation: u64) {
    if shell(app).generation.load(Ordering::Relaxed) != generation {
        return;
    }
    if shell(app).transition_active.load(Ordering::Relaxed) {
        // The state machine already says what the window will be, but the window is still (or only just) being
        // swapped: recording or clamping its rectangle now would store the old size under the new state.
        on_geometry_changed(app);
        return;
    }
    let Some(window) = window(app) else { return };
    let shell = shell(app);
    let mut inner = shell.lock();
    let state = inner.machine.state();
    if state == ShellState::Hidden {
        return;
    }
    let Some(rect) = current_rect(&window) else {
        return;
    };
    let (monitors, primary) = monitors(app);
    let index = monitor_index_for(&rect, &monitors, primary);
    let monitor = &monitors[index];
    let clamped = geometry::clamp_into(rect, &monitor.work, monitor.scale);
    if clamped != rect {
        // The lock is not held across the move: its messages can come straight back into this file.
        drop(inner);
        place(&window, clamped);
        inner = shell.lock();
    }
    let saved = to_saved(&clamped, monitor);
    match state {
        ShellState::Widget => inner.settings.widget = Some(saved),
        ShellState::Pill => inner.settings.pill = Some(saved),
        ShellState::Hidden => {}
    }
    save(&shell, &inner);
}

/// System events seen by the window procedure.
pub fn on_hook(app: &AppHandle, hook: Hook) {
    if hook == Hook::SessionEnding {
        // Written at once: Windows may end the process as soon as this message has been answered.
        app_log::line("exit: Windows is shutting down or signing out");
        return;
    }
    if hook == Hook::QueryEndSession {
        // Synchronously, before the query is answered (not posted: by then Windows may have ended the process).
        on_query_end_session(app, note_flush::DEADLINE);
        return;
    }
    let app = app.clone();
    // Never act inside the window procedure itself.
    let _ = app.clone().run_on_main_thread(move || match hook {
        Hook::Minimize => {
            if let Some(window) = window(&app) {
                let _ = window.unminimize();
            }
            trigger(&app, Trigger::Minimize);
        }
        Hook::DisplayChanged => on_geometry_changed(&app),
        Hook::SettingsChanged | Hook::CompositionChanged => reevaluate_glass(&app),
        Hook::Activated => engage_glass(&app),
        Hook::SessionEnding | Hook::QueryEndSession => {}
    });
}

/// The transparency setting or DWM composition changed: switch between the glass and the opaque tint.
fn reevaluate_glass(app: &AppHandle) {
    let Some(window) = window(app) else { return };
    let Some(hwnd) = hwnd_of(&window) else { return };
    let transparency_now = transparency::enabled();
    let changed = {
        let shell = shell(app);
        let mut inner = shell.lock();
        if inner.last_transparency == transparency_now {
            false
        } else {
            inner.last_transparency = transparency_now;
            let dark = theme_is_dark(&inner.settings.theme);
            inner.glass = glass::apply(hwnd, dark);
            true
        }
    };
    if changed {
        style::strip_frame_bits(hwnd);
        // The setting changed: wake the backdrop again (it is skipped while the window is hidden).
        shell(app).engaged.store(false, Ordering::Relaxed);
        engage_glass(app);
        emit_changed(app);
    }
}

/// The theme changed (theme picker, step 7): dark or light backdrop recipe, saved for the next start.
pub fn set_theme(app: &AppHandle, theme: &str) -> Result<(), String> {
    if !matches!(theme, "glass" | "white" | "black" | "washi") {
        return Err(format!("unknown theme: {theme}"));
    }
    let window = window(app).ok_or("no window")?;
    let hwnd = hwnd_of(&window).ok_or("no window handle")?;
    {
        let shell = shell(app);
        let mut inner = shell.lock();
        inner.settings.theme = theme.to_owned();
        let _ = backdrop::set_dark(hwnd, theme_is_dark(theme));
        save(&shell, &inner);
    }
    emit_changed(app);
    Ok(())
}

// ---- startup ---------------------------------------------------------------------------------------------------

/// Prepares the (hidden) window: frame handling, style bits, native corner and glass.
pub fn prepare_window(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let window = window(app).ok_or("the widget window is missing")?;
    let hwnd = hwnd_of(&window).ok_or("no window handle")?;
    let handle = app.clone();
    shell(app).hwnd.store(hwnd.0 as isize, Ordering::Relaxed);
    frame::install(hwnd, move |hook| on_hook(&handle, hook));
    style::strip_frame_bits(hwnd);
    let shell = shell(app);
    let mut inner = shell.lock();
    let dark = theme_is_dark(&inner.settings.theme);
    inner.last_transparency = transparency::enabled();
    inner.glass = glass::apply(hwnd, dark);
    #[cfg(feature = "test-hooks")]
    if std::env::var_os("DGC_TEST_FORCE_GLASS_OFF").is_some() {
        // Test builds only: pretend the backdrop failed, to see the opaque fallback.
        let _ = backdrop::clear_backdrop(hwnd);
        inner.glass = GlassMode::Off(glass::OffReason::ReadbackMismatch);
    }
    Ok(())
}
