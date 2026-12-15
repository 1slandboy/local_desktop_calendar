//! Saving the Tasks note before the app ends (BUILD_V1.md 4.10): at Windows shutdown or sign-out
//! (`WM_QUERYENDSESSION`, before it is answered) and at tray Quit, the core emits `flush-note` with a request id and
//! waits about 2 s for the page's `note_flush_done(id, saved)`.
//!
//! The wait runs on the main (window) thread, and the page's reply travels through that same thread, so it never
//! simply blocks: between short waits it pumps the thread's window messages (`pump_messages`). A second request while
//! one is waiting returns at once. The gate itself has no window code, so the tests drive it with their own pump.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};

/// The longest the core waits for the page.
pub const DEADLINE: Duration = Duration::from_millis(2000);
/// The event the page listens for; its payload is the request id.
pub const EVENT: &str = "flush-note";
/// How long one wait lasts before the messages are pumped again.
const SLICE: Duration = Duration::from_millis(10);

/// How a wait ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The page answered that its save worked.
    Saved,
    /// The page answered that its save failed.
    Failed,
    TimedOut,
}

#[derive(Default)]
struct Ids {
    /// The last id handed out (ids start at 1).
    issued: u64,
    /// The highest id the page answered.
    acked: u64,
    /// Whether the page's save failed, for the first answer to the last id handed out.
    failed: bool,
}

/// Request ids and the page's confirmations (managed state).
#[derive(Default)]
pub struct FlushGate {
    ids: Mutex<Ids>,
    confirmed: Condvar,
    waiting: AtomicBool,
}

impl FlushGate {
    /// A new request id, or `None` while another request is still waiting (re-entrancy: a shutdown during the Quit
    /// wait, or a second shutdown query from the message pump).
    pub fn begin(&self) -> Option<Pending<'_>> {
        if self.waiting.swap(true, Ordering::AcqRel) {
            return None;
        }
        let mut ids = self.ids.lock().unwrap_or_else(PoisonError::into_inner);
        ids.issued += 1;
        ids.failed = false;
        Some(Pending {
            gate: self,
            id: ids.issued,
        })
    }

    /// The page answered request `id` (`note_flush_done`); `saved` says whether its save worked. Ids never handed
    /// out are ignored. `saved` counts only for the first answer to the current (last handed out) id; an older id
    /// cannot end the current wait either way. Returns whether the id was known.
    pub fn ack(&self, id: u64, saved: bool) -> bool {
        let mut ids = self.ids.lock().unwrap_or_else(PoisonError::into_inner);
        if id == 0 || id > ids.issued {
            return false;
        }
        if id == ids.issued && ids.acked < id {
            ids.failed = !saved;
        }
        ids.acked = ids.acked.max(id);
        self.confirmed.notify_all();
        true
    }
}

/// One request being waited for. Dropping it lets the next request begin.
pub struct Pending<'a> {
    gate: &'a FlushGate,
    id: u64,
}

impl Pending<'_> {
    pub fn id(&self) -> u64 {
        self.id
    }

    /// Waits until the page answers this request (an older id does not count) or `timeout` passes, calling `pump`
    /// first and then after every short wait. A failed save ends the wait at once too.
    pub fn wait(&self, timeout: Duration, mut pump: impl FnMut()) -> Outcome {
        let deadline = Instant::now() + timeout;
        let gate = self.gate;
        loop {
            pump();
            let ids = gate.ids.lock().unwrap_or_else(PoisonError::into_inner);
            if ids.acked >= self.id {
                return answer(&ids);
            }
            let now = Instant::now();
            if now >= deadline {
                return Outcome::TimedOut;
            }
            let (ids, _) = gate
                .confirmed
                .wait_timeout(ids, (deadline - now).min(SLICE))
                .unwrap_or_else(PoisonError::into_inner);
            if ids.acked >= self.id {
                return answer(&ids);
            }
        }
    }
}

fn answer(ids: &Ids) -> Outcome {
    if ids.failed {
        Outcome::Failed
    } else {
        Outcome::Saved
    }
}

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        self.gate.waiting.store(false, Ordering::Release);
    }
}

/// What `before_exit` did (test builds report it through `test_query_end_session`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Flush {
    Saved,
    /// The page answered, but its save failed.
    Failed,
    TimedOut,
    /// The page could not be asked (no gate yet, or the event could not be sent).
    NotAsked,
    /// Another flush was already waiting; this one returned at once.
    AlreadyWaiting,
}

impl Flush {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Saved => "acked",
            Self::Failed => "save failed",
            Self::TimedOut => "timed out",
            Self::NotAsked => "not asked",
            Self::AlreadyWaiting => "already waiting",
        }
    }

    /// The app.log line (times and reasons only, never the note).
    pub fn log_line(self) -> Option<&'static str> {
        match self {
            Self::Saved => Some("note: saved before exit"),
            Self::Failed => Some("note: could not be saved before exit (the save failed)"),
            Self::TimedOut => Some("note: not confirmed saved before exit (timed out)"),
            Self::NotAsked => {
                Some("note: not confirmed saved before exit (the page could not be asked)")
            }
            Self::AlreadyWaiting => None,
        }
    }
}

/// Asks the page to save the note and waits for its answer, pumping the thread's messages. Call it on the main thread
/// only. Never panics. The deadline is checked between rounds of pumping, so it normally returns within `timeout`
/// plus one round; but a message dispatched while pumping that enters a modal loop (a window drag or resize, a menu)
/// runs until that loop ends, and the wait can overrun the deadline by that long.
#[cfg(target_os = "windows")]
pub fn before_exit(app: &tauri::AppHandle, timeout: Duration) -> Flush {
    use tauri::{Emitter, Manager};
    let flush = match app.try_state::<FlushGate>() {
        None => Flush::NotAsked,
        Some(gate) => match gate.begin() {
            None => Flush::AlreadyWaiting,
            Some(pending) => {
                // On the main thread the event is handed to the page directly (nothing is queued behind this wait).
                if app.emit(EVENT, pending.id()).is_err() {
                    Flush::NotAsked
                } else {
                    match pending.wait(timeout, pump_messages) {
                        Outcome::Saved => Flush::Saved,
                        Outcome::Failed => Flush::Failed,
                        Outcome::TimedOut => Flush::TimedOut,
                    }
                }
            }
        },
    };
    if let Some(line) = flush.log_line() {
        super::app_log::line(line);
    }
    flush
}

/// The most messages handled in one round, so the deadline is checked even when messages keep coming.
#[cfg(target_os = "windows")]
const MAX_MESSAGES_PER_ROUND: usize = 500;

/// Handles the window messages waiting on this thread: the page's IPC reply (WebView2 delivers it as messages on the
/// UI thread) and the messages Tauri and WebView2 post to themselves. A `WM_QUIT` is put back for the real loop.
#[cfg(target_os = "windows")]
pub fn pump_messages() {
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, MSG, PM_REMOVE, PeekMessageW, PostQuitMessage, TranslateMessage, WM_QUIT,
    };
    let mut msg = MSG::default();
    for _ in 0..MAX_MESSAGES_PER_ROUND {
        // SAFETY: `msg` is a valid, writable MSG; no window handle means every message of this thread.
        if !unsafe { PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE) }.as_bool() {
            return;
        }
        if msg.message == WM_QUIT {
            // SAFETY: plain call on this thread; the quit request goes back to the queue for the real message loop.
            unsafe { PostQuitMessage(msg.wParam.0 as i32) };
            return;
        }
        // SAFETY: `msg` was just filled by PeekMessageW on this thread and is passed back unchanged.
        unsafe {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn a_confirmation_before_the_timeout_ends_the_wait() {
        let gate = Arc::new(FlushGate::default());
        let pending = gate.begin().unwrap();
        let id = pending.id();
        let other = Arc::clone(&gate);
        let acker = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            assert!(other.ack(id, true));
        });
        let started = Instant::now();
        let mut pumped = 0;
        let outcome = pending.wait(Duration::from_secs(5), || pumped += 1);
        assert_eq!(outcome, Outcome::Saved);
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "{:?}",
            started.elapsed()
        );
        assert!(pumped >= 2, "the pump ran {pumped} times");
        acker.join().unwrap();
    }

    #[test]
    fn an_already_confirmed_request_returns_at_once() {
        let gate = FlushGate::default();
        let pending = gate.begin().unwrap();
        assert!(gate.ack(pending.id(), true));
        let started = Instant::now();
        assert_eq!(pending.wait(Duration::from_secs(5), || {}), Outcome::Saved);
        assert!(started.elapsed() < Duration::from_millis(500));
    }

    #[test]
    fn no_confirmation_times_out_after_about_the_timeout() {
        let gate = FlushGate::default();
        let pending = gate.begin().unwrap();
        let mut pumped = 0;
        let started = Instant::now();
        let timeout = Duration::from_millis(120);
        assert_eq!(pending.wait(timeout, || pumped += 1), Outcome::TimedOut);
        let took = started.elapsed();
        assert!(took >= timeout, "{took:?}");
        assert!(took < Duration::from_secs(2), "{took:?}");
        // Pumped between short waits, not once at the start only.
        assert!(pumped >= 5, "the pump ran {pumped} times");
    }

    #[test]
    fn a_stale_or_unknown_id_is_ignored() {
        let gate = FlushGate::default();
        let first = gate.begin().unwrap();
        let old = first.id();
        drop(first);
        let second = gate.begin().unwrap();
        assert!(second.id() > old);
        // `saved` is ignored for ids that are not the current one, either way.
        assert!(gate.ack(old, false), "a known id");
        assert!(gate.ack(old, true), "a known id");
        assert!(!gate.ack(second.id() + 1, false), "never handed out");
        assert!(!gate.ack(0, true));
        assert_eq!(
            second.wait(Duration::from_millis(60), || {}),
            Outcome::TimedOut
        );
        // A confirmation that arrives while pumping counts.
        assert_eq!(
            second.wait(Duration::from_secs(5), || {
                gate.ack(second.id(), true);
            }),
            Outcome::Saved
        );
    }

    #[test]
    fn a_failed_save_ends_the_wait_at_once_as_failed() {
        let gate = Arc::new(FlushGate::default());
        let pending = gate.begin().unwrap();
        let id = pending.id();
        let other = Arc::clone(&gate);
        let answerer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            assert!(other.ack(id, false));
            // A later answer to the same id does not change the first one.
            assert!(other.ack(id, true));
        });
        let started = Instant::now();
        assert_eq!(pending.wait(Duration::from_secs(5), || {}), Outcome::Failed);
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "{:?}",
            started.elapsed()
        );
        answerer.join().unwrap();
        assert_eq!(pending.wait(Duration::from_secs(5), || {}), Outcome::Failed);
        drop(pending);

        // The next request starts clean: a stale failed answer does not count, its own answer does.
        let next = gate.begin().unwrap();
        assert!(gate.ack(id, false));
        assert_eq!(
            next.wait(Duration::from_millis(40), || {}),
            Outcome::TimedOut
        );
        assert!(gate.ack(next.id(), true));
        assert_eq!(next.wait(Duration::from_secs(5), || {}), Outcome::Saved);
    }

    #[test]
    fn a_failed_answer_to_an_old_id_during_the_wait_does_not_end_it() {
        let gate = FlushGate::default();
        let old = gate.begin().unwrap().id();
        let current = gate.begin().unwrap();
        assert_eq!(
            current.wait(Duration::from_millis(40), || {
                gate.ack(old, false);
            }),
            Outcome::TimedOut
        );
        let mut rounds = 0;
        assert_eq!(
            current.wait(Duration::from_secs(5), || {
                rounds += 1;
                gate.ack(old, false);
                if rounds == 3 {
                    gate.ack(current.id(), true);
                }
            }),
            Outcome::Saved
        );
    }

    #[test]
    fn a_forged_id_with_a_failed_save_is_refused() {
        let gate = FlushGate::default();
        let pending = gate.begin().unwrap();
        assert!(!gate.ack(pending.id() + 1, false));
        assert!(!gate.ack(u64::MAX, false));
        assert!(gate.ack(pending.id(), true));
        assert_eq!(pending.wait(Duration::from_secs(5), || {}), Outcome::Saved);
    }

    #[test]
    fn a_second_request_while_one_waits_returns_at_once() {
        let gate = FlushGate::default();
        let pending = gate.begin().unwrap();
        let mut nested = Vec::new();
        let outcome = pending.wait(Duration::from_millis(40), || {
            // What a second shutdown query from inside the pump would do.
            nested.push(gate.begin().is_none());
        });
        assert_eq!(outcome, Outcome::TimedOut);
        assert!(!nested.is_empty() && nested.iter().all(|&refused| refused));
        drop(pending);
        assert!(gate.begin().is_some(), "free again once the wait is over");
    }

    #[test]
    fn the_log_lines_hold_no_content() {
        assert_eq!(Flush::Saved.log_line(), Some("note: saved before exit"));
        assert_eq!(
            Flush::TimedOut.log_line(),
            Some("note: not confirmed saved before exit (timed out)")
        );
        assert_eq!(
            Flush::Failed.log_line(),
            Some("note: could not be saved before exit (the save failed)")
        );
        assert_eq!(
            Flush::NotAsked.log_line(),
            Some("note: not confirmed saved before exit (the page could not be asked)")
        );
        assert_eq!(Flush::AlreadyWaiting.log_line(), None);
        assert_eq!(Flush::Saved.as_str(), "acked");
        assert_eq!(Flush::Failed.as_str(), "save failed");
        assert_eq!(Flush::TimedOut.as_str(), "timed out");
        assert_eq!(Flush::NotAsked.as_str(), "not asked");
        assert_eq!(Flush::AlreadyWaiting.as_str(), "already waiting");
    }
}
