//! The shell state machine: Widget, Pill or Hidden (tray only), and what each trigger does. Pure logic, so every
//! transition is unit tested without a window. The app runs until Quit; closing, minimizing and the Hide button
//! only ever collapse to the pill.

use serde::{Deserialize, Serialize};

/// What is on screen when the window is visible.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Visible {
    Widget,
    Pill,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ShellState {
    Widget,
    Pill,
    /// No window on screen, the WebView stays alive.
    Hidden,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trigger {
    /// The Hide (-) button in the Tasks header.
    HideButton,
    /// Alt+F4 or any close request.
    CloseRequest,
    /// Minimize, including Win+D (Show desktop).
    Minimize,
    /// A click (not a drag) on the pill.
    PillClick,
    /// Tray icon left click: hides everything, or brings back what was there.
    TrayLeftClick,
    /// A tray left click while other windows cover the widget or pill: bring it forward instead of hiding it.
    TrayRaise,
    /// Tray menu Open.
    TrayOpen,
    /// A second launch of the app.
    SecondLaunch,
    /// The window appears after the app started. `activate` is false for a login start.
    Startup { activate: bool },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Outcome {
    pub state: ShellState,
    /// Bring the window to the front and give it the keyboard focus.
    pub activate: bool,
    pub changed: bool,
}

#[derive(Clone, Copy, Debug)]
pub struct Machine {
    state: ShellState,
    last_visible: Visible,
}

impl Machine {
    /// Starts hidden (the window is created hidden); `last_visible` is what Startup shows.
    pub const fn new(last_visible: Visible) -> Self {
        Self {
            state: ShellState::Hidden,
            last_visible,
        }
    }

    pub const fn state(&self) -> ShellState {
        self.state
    }

    pub const fn last_visible(&self) -> Visible {
        self.last_visible
    }

    fn visible_state(v: Visible) -> ShellState {
        match v {
            Visible::Widget => ShellState::Widget,
            Visible::Pill => ShellState::Pill,
        }
    }

    pub fn apply(&mut self, trigger: Trigger) -> Outcome {
        use ShellState::{Hidden, Pill, Widget};
        let before = self.state;
        let (next, activate) = match (trigger, self.state) {
            // Collapse: never quits and never leaves the screen empty.
            (Trigger::HideButton | Trigger::CloseRequest | Trigger::Minimize, Widget) => {
                (Pill, true)
            }
            (Trigger::HideButton | Trigger::CloseRequest | Trigger::Minimize, Pill) => {
                (Pill, false)
            }
            (Trigger::HideButton | Trigger::CloseRequest | Trigger::Minimize, Hidden) => {
                (Hidden, false)
            }
            // The pill expands to the widget exactly as it was.
            (Trigger::PillClick, _) => (Widget, true),
            // Tray: toggle visibility, remembering what was visible.
            (Trigger::TrayLeftClick, Hidden) => (Self::visible_state(self.last_visible), true),
            (Trigger::TrayLeftClick, Widget | Pill) => (Hidden, false),
            (Trigger::TrayRaise, Hidden) => (Self::visible_state(self.last_visible), true),
            (Trigger::TrayRaise, current @ (Widget | Pill)) => (current, true),
            // Open and a second launch always show the widget, in front.
            (Trigger::TrayOpen | Trigger::SecondLaunch, _) => (Widget, true),
            (Trigger::Startup { activate }, _) => {
                (Self::visible_state(self.last_visible), activate)
            }
        };
        self.state = next;
        match next {
            Widget => self.last_visible = Visible::Widget,
            Pill => self.last_visible = Visible::Pill,
            Hidden => {}
        }
        Outcome {
            state: next,
            activate,
            changed: next != before,
        }
    }
}

/// What to do with a request that arrives while the window is in the middle of a fade: it waits for the fade to
/// end, so that a second transition is never started on top of the first.
pub fn enqueue(queue: &mut Vec<Trigger>, trigger: Trigger) {
    match trigger {
        // Two clicks cancel each other: the end state is what the last click asked for.
        Trigger::TrayLeftClick => {
            if queue.last() == Some(&Trigger::TrayLeftClick) {
                queue.pop();
            } else {
                queue.push(trigger);
            }
        }
        // These always show the widget, so whatever was waiting no longer matters.
        Trigger::TrayOpen | Trigger::SecondLaunch => {
            queue.clear();
            queue.push(trigger);
        }
        // A collapse or expand while the window is swapping is a repeat click on the view that is leaving.
        Trigger::HideButton | Trigger::PillClick | Trigger::CloseRequest | Trigger::Minimize => {}
        Trigger::TrayRaise | Trigger::Startup { .. } => queue.push(trigger),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ShellState::{Hidden, Pill, Widget};

    fn running(v: Visible) -> Machine {
        let mut m = Machine::new(v);
        m.apply(Trigger::Startup { activate: true });
        m
    }

    #[test]
    fn a_tray_click_on_a_covered_window_keeps_its_state_and_asks_for_the_front() {
        for v in [Visible::Widget, Visible::Pill] {
            let mut m = running(v);
            let before = m.state();
            let o = m.apply(Trigger::TrayRaise);
            assert_eq!((o.state, o.activate, o.changed), (before, true, false));
        }
    }

    #[test]
    fn queued_tray_clicks_keep_only_their_parity() {
        let mut queue = Vec::new();
        for clicks in 1..=201 {
            enqueue(&mut queue, Trigger::TrayLeftClick);
            assert_eq!(queue.len(), clicks % 2, "after {clicks} clicks");
        }
    }

    #[test]
    fn a_queued_open_replaces_clicks_and_repeat_clicks_on_the_view_are_dropped() {
        let mut queue = vec![Trigger::TrayLeftClick];
        enqueue(&mut queue, Trigger::SecondLaunch);
        assert_eq!(queue, [Trigger::SecondLaunch]);
        for repeat in [Trigger::HideButton, Trigger::PillClick, Trigger::Minimize] {
            enqueue(&mut queue, repeat);
        }
        assert_eq!(queue, [Trigger::SecondLaunch]);
        enqueue(&mut queue, Trigger::TrayLeftClick);
        assert_eq!(queue, [Trigger::SecondLaunch, Trigger::TrayLeftClick]);
    }

    #[test]
    fn startup_shows_the_last_visible_state() {
        let mut m = Machine::new(Visible::Pill);
        let o = m.apply(Trigger::Startup { activate: true });
        assert_eq!((o.state, o.activate), (Pill, true));
        let mut m = Machine::new(Visible::Widget);
        let o = m.apply(Trigger::Startup { activate: false });
        assert_eq!(
            (o.state, o.activate),
            (Widget, false),
            "a login start does not take the focus"
        );
    }

    #[test]
    fn hide_close_and_minimize_collapse_to_the_pill_and_never_quit() {
        for t in [
            Trigger::HideButton,
            Trigger::CloseRequest,
            Trigger::Minimize,
        ] {
            let mut m = running(Visible::Widget);
            let o = m.apply(t);
            assert_eq!(o.state, Pill, "{t:?}");
            assert!(o.changed);
            // Doing it again keeps the pill.
            assert_eq!(m.apply(t).state, Pill);
        }
    }

    #[test]
    fn pill_click_expands_and_activates() {
        let mut m = running(Visible::Pill);
        let o = m.apply(Trigger::PillClick);
        assert_eq!((o.state, o.activate), (Widget, true));
    }

    #[test]
    fn tray_left_click_hides_then_restores_what_was_there() {
        let mut m = running(Visible::Pill);
        assert_eq!(m.apply(Trigger::TrayLeftClick).state, Hidden);
        let o = m.apply(Trigger::TrayLeftClick);
        assert_eq!(
            (o.state, o.activate),
            (Pill, true),
            "comes back as the pill, in front"
        );

        let mut m = running(Visible::Widget);
        assert_eq!(m.apply(Trigger::TrayLeftClick).state, Hidden);
        assert_eq!(m.apply(Trigger::TrayLeftClick).state, Widget);
    }

    #[test]
    fn tray_open_and_second_launch_always_show_the_widget_in_front() {
        for t in [Trigger::TrayOpen, Trigger::SecondLaunch] {
            for from in [Visible::Widget, Visible::Pill] {
                let mut m = running(from);
                let o = m.apply(t);
                assert_eq!((o.state, o.activate), (Widget, true), "{t:?} from {from:?}");
            }
            let mut m = running(Visible::Pill);
            m.apply(Trigger::TrayLeftClick); // hidden
            assert_eq!(m.apply(t).state, Widget, "{t:?} from hidden");
        }
    }

    #[test]
    fn a_close_request_while_hidden_does_not_show_anything() {
        let mut m = running(Visible::Widget);
        m.apply(Trigger::TrayLeftClick);
        let o = m.apply(Trigger::CloseRequest);
        assert_eq!((o.state, o.changed), (Hidden, false));
    }

    #[test]
    fn last_visible_survives_a_hide_and_show_cycle() {
        let mut m = running(Visible::Widget);
        m.apply(Trigger::HideButton); // pill
        m.apply(Trigger::TrayLeftClick); // hidden
        assert_eq!(m.last_visible(), Visible::Pill);
        assert_eq!(m.apply(Trigger::TrayLeftClick).state, Pill);
    }
}
