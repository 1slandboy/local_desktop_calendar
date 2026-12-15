//! WebView2's memory usage target: LOW while the shell is the pill or hidden (tray only), NORMAL while it is the
//! widget (BUILD_V1.md 4.16).
//!
//! When it changes:
//!   - a request that ends in the widget sets NORMAL before anything else happens, so the page is ready as the window
//!     appears;
//!   - LOW is set only once the shell has settled in the pill or hidden: after the fade out and the window change,
//!     and after any request queued during the fade has run, so the transition itself is never affected;
//!   - pill -> hidden and hidden -> pill stay LOW; a start into the widget keeps WebView2's own default (NORMAL), so
//!     the first paint is never delayed.
//!
//! The pure part (`level_for`, `change`) decides; `apply` (Windows) makes the call on the main thread, which never
//! waits for it. A failed call is logged with its code only and never stops a transition.

use serde::Serialize;

use super::state::ShellState;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Normal,
    Low,
}

/// WebView2 starts at NORMAL.
pub const INITIAL: Level = Level::Normal;

/// When the core asks which level it wants.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Moment {
    /// A request was accepted and the window is about to change (before any fade).
    Requested,
    /// No transition is running (none started, or the last one ended and nothing queued started another).
    Settled,
}

/// The level wanted for the shell's (new) `state` at `moment`; `None`: leave it as it is for now.
pub const fn level_for(moment: Moment, state: ShellState) -> Option<Level> {
    match (moment, state) {
        (_, ShellState::Widget) => Some(Level::Normal),
        (Moment::Requested, ShellState::Pill | ShellState::Hidden) => None,
        (Moment::Settled, ShellState::Pill | ShellState::Hidden) => Some(Level::Low),
    }
}

/// The call to make, given the level last set: `None` when nothing needs to change.
pub fn change(current: Level, moment: Moment, state: ShellState) -> Option<Level> {
    level_for(moment, state).filter(|wanted| *wanted != current)
}

#[cfg(target_os = "windows")]
pub use imp::*;

#[cfg(target_os = "windows")]
mod imp {
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicBool, Ordering};

    use tauri::{AppHandle, Manager};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, ICoreWebView2_19,
    };
    use windows::core::Interface;

    use super::{INITIAL, Level, Moment, change};
    use crate::shell::app_log;
    use crate::shell::state::ShellState;

    /// One change the core made (test builds report them through `test_memory_level`).
    #[cfg(feature = "test-hooks")]
    #[derive(Clone, Copy, Debug, serde::Serialize)]
    pub struct Change {
        pub state: ShellState,
        pub level: Level,
        pub ok: bool,
    }

    /// What the core last set, and whether the "not supported" line has been logged. Main thread only in practice;
    /// the locks are never held across a call.
    pub struct Memory {
        applied: Mutex<Level>,
        unsupported_logged: AtomicBool,
        #[cfg(feature = "test-hooks")]
        changes: Mutex<Vec<Change>>,
    }

    impl Default for Memory {
        fn default() -> Self {
            Self {
                applied: Mutex::new(INITIAL),
                unsupported_logged: AtomicBool::new(false),
                #[cfg(feature = "test-hooks")]
                changes: Mutex::new(Vec::new()),
            }
        }
    }

    impl Memory {
        fn applied(&self) -> Level {
            *self
                .applied
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
        }

        fn set_applied(&self, level: Level) {
            *self
                .applied
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = level;
        }

        #[cfg(feature = "test-hooks")]
        pub fn changes(&self) -> Vec<Change> {
            self.changes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clone()
        }
    }

    const fn native(level: Level) -> COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL {
        match level {
            Level::Normal => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
            Level::Low => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        }
    }

    /// The `ICoreWebView2_19` of the page, or the error code (`E_NOINTERFACE` on a runtime older than the API).
    fn core19(
        webview: &tauri::webview::PlatformWebview,
    ) -> Result<ICoreWebView2_19, windows::core::Error> {
        // SAFETY: COM calls on the WebView2 objects, on the thread that owns them (inside `with_webview`).
        unsafe {
            webview
                .controller()
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_19>())
        }
    }

    /// Sets the level the shell wants for `state` at `moment`, unless it is set already. Main thread only: there
    /// `with_webview` runs the call at once, and nothing ever waits for it.
    pub fn apply(app: &AppHandle, memory: &Memory, moment: Moment, state: ShellState) {
        let Some(level) = change(memory.applied(), moment, state) else {
            return;
        };
        let Some(window) = app.get_webview_window(crate::shell::controller::WINDOW_LABEL) else {
            return;
        };
        let handle = app.clone();
        let posted = window.with_webview(move |webview| {
            let shell = handle.state::<crate::shell::controller::Shell>();
            let memory = shell.memory();
            let result = core19(&webview).and_then(|core| {
                // SAFETY: as in `core19`.
                unsafe { core.SetMemoryUsageTargetLevel(native(level)) }
            });
            let ok = match result {
                Ok(()) => {
                    memory.set_applied(level);
                    true
                }
                Err(e) if e.code() == windows::Win32::Foundation::E_NOINTERFACE => {
                    if !memory.unsupported_logged.swap(true, Ordering::Relaxed) {
                        app_log::line("memory target: not supported by this WebView2 runtime");
                    }
                    false
                }
                Err(e) => {
                    app_log::line(&format!("memory target: call failed {:#x}", e.code().0));
                    false
                }
            };
            #[cfg(feature = "test-hooks")]
            memory
                .changes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .push(Change { state, level, ok });
            #[cfg(not(feature = "test-hooks"))]
            let _ = (ok, state);
        });
        if let Err(e) = posted {
            app_log::line(&format!("memory target: could not reach the page ({e:?})"));
        }
    }

    /// Test builds only: the level WebView2 reports right now (`None` when it cannot be read). Main thread only.
    #[cfg(feature = "test-hooks")]
    pub fn read_back(
        app: &AppHandle,
        reply: impl FnOnce(Result<Level, String>) + Send + 'static,
    ) -> bool {
        let Some(window) = app.get_webview_window(crate::shell::controller::WINDOW_LABEL) else {
            return false;
        };
        window
            .with_webview(move |webview| {
                let result = core19(&webview).and_then(|core| {
                    let mut level = COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL::default();
                    // SAFETY: as in `core19`; `level` outlives the call.
                    unsafe { core.MemoryUsageTargetLevel(&raw mut level) }.map(|()| level)
                });
                reply(match result {
                    Ok(l) if l == COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW => Ok(Level::Low),
                    Ok(l) if l == COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL => {
                        Ok(Level::Normal)
                    }
                    Ok(l) => Err(format!("unknown level {}", l.0)),
                    Err(e) => Err(format!("{:#x}", e.code().0)),
                });
            })
            .is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell::state::{Machine, Trigger, Visible, enqueue};
    use Level::{Low, Normal};
    use ShellState::{Hidden, Pill, Widget};

    #[test]
    fn the_table_of_levels() {
        let table = [
            (Moment::Requested, Widget, Some(Normal)),
            (Moment::Requested, Pill, None),
            (Moment::Requested, Hidden, None),
            (Moment::Settled, Widget, Some(Normal)),
            (Moment::Settled, Pill, Some(Low)),
            (Moment::Settled, Hidden, Some(Low)),
        ];
        for (moment, state, want) in table {
            assert_eq!(level_for(moment, state), want, "{moment:?} {state:?}");
        }
    }

    #[test]
    fn a_call_is_made_only_when_the_level_changes() {
        for current in [Normal, Low] {
            for moment in [Moment::Requested, Moment::Settled] {
                for state in [Widget, Pill, Hidden] {
                    let got = change(current, moment, state);
                    let want = level_for(moment, state).filter(|l| *l != current);
                    assert_eq!(got, want, "{current:?} {moment:?} {state:?}");
                    assert_ne!(got, Some(current), "never sets the level it has");
                }
            }
        }
        assert_eq!(change(INITIAL, Moment::Requested, Widget), None);
        assert_eq!(
            change(INITIAL, Moment::Settled, Widget),
            None,
            "a start into the widget makes no call"
        );
    }

    /// The controller's handling of requests (`controller::trigger` and `end_transition`), reduced to what decides
    /// the memory level: a request during a transition is queued; a change of state is a transition (except a start
    /// by hand, which is not animated); NORMAL is asked for when a request is accepted, the settled level once no
    /// transition is left running.
    struct Sim {
        machine: Machine,
        queue: Vec<Trigger>,
        transition: bool,
        level: Level,
        calls: Vec<(ShellState, Level)>,
    }

    impl Sim {
        fn new(last: Visible) -> Self {
            Self {
                machine: Machine::new(last),
                queue: Vec::new(),
                transition: false,
                level: INITIAL,
                calls: Vec::new(),
            }
        }

        fn ask(&mut self, moment: Moment) {
            let state = self.machine.state();
            if let Some(level) = change(self.level, moment, state) {
                self.level = level;
                self.calls.push((state, level));
            }
        }

        fn trigger(&mut self, trigger: Trigger) {
            if self.transition {
                enqueue(&mut self.queue, trigger);
                return;
            }
            let before = self.machine.state();
            let outcome = self.machine.apply(trigger);
            self.ask(Moment::Requested);
            let by_hand = before == Hidden && trigger == Trigger::Startup { activate: true };
            if outcome.state != before && !by_hand {
                self.transition = true;
            } else if !matches!(trigger, Trigger::Startup { .. }) {
                self.ask(Moment::Settled);
            }
        }

        /// The settle that follows a start (`controller::settle_memory_later`).
        fn start_settled(&mut self) {
            if !self.transition {
                self.ask(Moment::Settled);
            }
        }

        /// The running transition ends; queued requests run one at a time.
        fn end(&mut self) {
            assert!(self.transition, "no transition to end");
            self.transition = false;
            while !self.transition && !self.queue.is_empty() {
                let next = self.queue.remove(0);
                self.trigger(next);
            }
            if !self.transition {
                self.ask(Moment::Settled);
            }
        }

        fn running(last: Visible) -> Self {
            let mut sim = Self::new(last);
            sim.trigger(Trigger::Startup { activate: true });
            sim.start_settled();
            sim
        }
    }

    #[test]
    fn a_start_into_the_widget_stays_normal_without_a_call() {
        let sim = Sim::running(Visible::Widget);
        assert_eq!((sim.level, sim.calls.as_slice()), (Normal, &[][..]));
    }

    #[test]
    fn a_start_into_the_pill_ends_low_once_settled() {
        let mut sim = Sim::new(Visible::Pill);
        sim.trigger(Trigger::Startup { activate: true });
        assert_eq!(sim.level, Normal, "not before the start has settled");
        sim.start_settled();
        assert_eq!(sim.calls, [(Pill, Low)]);
    }

    #[test]
    fn a_login_start_is_low_while_hidden_and_normal_before_the_widget_appears() {
        let mut sim = Sim::new(Visible::Widget);
        sim.start_settled(); // during the login delay
        assert_eq!(sim.level, Low);
        sim.trigger(Trigger::Startup { activate: false });
        assert_eq!(sim.level, Normal, "set before the window appears");
        sim.end();
        assert_eq!(sim.calls, [(Hidden, Low), (Widget, Normal)]);

        let mut sim = Sim::new(Visible::Pill);
        sim.start_settled();
        sim.trigger(Trigger::Startup { activate: false });
        sim.end();
        assert_eq!(
            sim.calls,
            [(Hidden, Low)],
            "a login start into the pill stays low"
        );
    }

    #[test]
    fn collapse_is_low_only_after_the_fade_and_expand_is_normal_before_it() {
        let mut sim = Sim::running(Visible::Widget);
        sim.trigger(Trigger::HideButton);
        assert_eq!(sim.level, Normal, "the fade out runs at the old level");
        sim.end();
        assert_eq!(sim.level, Low);
        sim.trigger(Trigger::PillClick);
        assert_eq!(sim.level, Normal, "before the widget is shown");
        sim.end();
        assert_eq!(sim.calls, [(Pill, Low), (Widget, Normal)]);
    }

    #[test]
    fn pill_and_hidden_stay_low_between_each_other() {
        let mut sim = Sim::running(Visible::Pill);
        let calls = sim.calls.len();
        for _ in 0..3 {
            sim.trigger(Trigger::TrayLeftClick); // pill -> hidden
            sim.end();
            assert_eq!(sim.level, Low);
            sim.trigger(Trigger::TrayLeftClick); // hidden -> pill
            assert_eq!(sim.level, Low, "showing the pill stays low");
            sim.end();
        }
        assert_eq!(sim.calls.len(), calls, "no calls at all");
    }

    #[test]
    fn hiding_the_widget_and_showing_it_again() {
        let mut sim = Sim::running(Visible::Widget);
        sim.trigger(Trigger::TrayLeftClick);
        assert_eq!(sim.level, Normal);
        sim.end();
        assert_eq!(sim.level, Low);
        sim.trigger(Trigger::TrayLeftClick);
        assert_eq!(sim.level, Normal, "before the window is shown");
        sim.end();
        assert_eq!(sim.calls, [(Hidden, Low), (Widget, Normal)]);
    }

    #[test]
    fn a_queued_show_after_a_hide_never_drops_to_low_in_between() {
        let mut sim = Sim::running(Visible::Widget);
        sim.trigger(Trigger::TrayLeftClick); // hiding
        sim.trigger(Trigger::TrayLeftClick); // queued: show again
        sim.end(); // hidden, then at once the show starts
        assert_eq!(sim.level, Normal);
        sim.end();
        assert_eq!(sim.machine.state(), Widget);
        assert!(sim.calls.is_empty(), "{:?}", sim.calls);
    }

    #[test]
    fn rapid_tray_clicks_end_at_the_level_of_the_last_state() {
        for clicks in 1..=12 {
            for last in [Visible::Widget, Visible::Pill] {
                let mut sim = Sim::running(last);
                // All clicks arrive during the first fade; cancelled pairs never run.
                for _ in 0..clicks {
                    sim.trigger(Trigger::TrayLeftClick);
                }
                while sim.transition {
                    sim.end();
                }
                let state = sim.machine.state();
                let want = if state == Widget { Normal } else { Low };
                assert_eq!(
                    sim.level, want,
                    "{clicks} clicks from {last:?}, ended {state:?}"
                );
                let expected = match (clicks % 2, last) {
                    (1, _) => Hidden,
                    (_, Visible::Widget) => Widget,
                    (_, Visible::Pill) => Pill,
                };
                assert_eq!(state, expected, "{clicks} clicks from {last:?}");
                assert!(sim.calls.len() <= 1, "at most one call: {:?}", sim.calls);
            }
        }
    }

    #[test]
    fn pill_then_hidden_then_show_returns_to_the_previous_level() {
        let mut sim = Sim::running(Visible::Widget);
        sim.trigger(Trigger::HideButton);
        sim.end();
        sim.trigger(Trigger::TrayLeftClick);
        sim.end();
        assert_eq!((sim.machine.state(), sim.level), (Hidden, Low));
        sim.trigger(Trigger::TrayLeftClick);
        sim.end();
        assert_eq!((sim.machine.state(), sim.level), (Pill, Low));
        sim.trigger(Trigger::TrayOpen);
        assert_eq!(sim.level, Normal);
        sim.end();
        assert_eq!(sim.calls, [(Pill, Low), (Widget, Normal)]);
    }

    #[test]
    fn requests_queued_during_a_collapse() {
        // A repeat click on the leaving view is dropped: the pill settles low.
        let mut sim = Sim::running(Visible::Widget);
        sim.trigger(Trigger::HideButton);
        sim.trigger(Trigger::PillClick);
        sim.end();
        assert_eq!((sim.machine.state(), sim.level), (Pill, Low));

        // Open during the collapse: the widget follows at once and the level never drops.
        let mut sim = Sim::running(Visible::Widget);
        sim.trigger(Trigger::HideButton);
        sim.trigger(Trigger::TrayOpen);
        sim.end();
        assert_eq!(sim.level, Normal);
        sim.end();
        assert_eq!((sim.machine.state(), sim.level), (Widget, Normal));
        assert!(sim.calls.is_empty(), "{:?}", sim.calls);
    }

    #[test]
    fn a_tray_raise_keeps_the_level() {
        for (last, level) in [(Visible::Widget, Normal), (Visible::Pill, Low)] {
            let mut sim = Sim::running(last);
            let calls = sim.calls.len();
            sim.trigger(Trigger::TrayRaise);
            assert!(!sim.transition);
            assert_eq!((sim.level, sim.calls.len()), (level, calls));
        }
    }

    #[test]
    fn a_second_launch_from_the_pill_or_hidden_is_normal_before_it_shows() {
        let mut sim = Sim::running(Visible::Pill);
        sim.trigger(Trigger::SecondLaunch);
        assert_eq!(sim.level, Normal);
        sim.end();
        let mut sim = Sim::running(Visible::Pill);
        sim.trigger(Trigger::TrayLeftClick);
        sim.end();
        sim.trigger(Trigger::SecondLaunch);
        assert_eq!(sim.level, Normal);
        sim.end();
        assert_eq!(sim.calls, [(Pill, Low), (Widget, Normal)]);
    }
}
