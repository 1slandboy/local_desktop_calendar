//! The window transitions: pill <-> widget is a crossfade of the whole window through an invisible resize; hiding
//! fades out; showing again is invisible until the page has painted, then fades in.
//!
//! The window cannot grow smoothly: the page lags a resize by a few frames, and the blur Windows draws over the
//! whole window would show the gap. So the window fades out as one card (blur, tint and content together), is
//! resized while it is fully transparent, the page swaps views and reports that it has painted, and the window
//! fades back in. This module is the pure part: the easing curves and the opacity at a given time.

use std::time::Duration;

/// Fade out of the old view: accelerates (Fluent "exit" feel).
pub const FADE_OUT: Duration = Duration::from_millis(140);
/// Fade in of the new view: decelerates.
pub const FADE_IN: Duration = Duration::from_millis(220);
/// How long the core waits for the page to report that it has painted the new view.
pub const READY_TIMEOUT: Duration = Duration::from_millis(400);
/// After the page's report, one more frame so the compositor has the new pixels before the window shows.
pub const PRESENT_PAUSE: Duration = Duration::from_millis(30);
/// Showing a hidden window: a pause after the page has painted, before the glass is woken, and another after it,
/// both while the window is still invisible.
pub const APPEAR_SETTLE: Duration = Duration::from_millis(80);
pub const APPEAR_AFTER_WAKE: Duration = Duration::from_millis(150);
/// Time between opacity steps (about one 120 Hz frame).
pub const STEP: Duration = Duration::from_millis(6);

/// A CSS `cubic-bezier(x1, y1, x2, y2)` timing function.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bezier(pub f64, pub f64, pub f64, pub f64);

/// `cubic-bezier(0.7, 0, 1, 0.5)`: slow start, fast end.
pub const EASE_IN: Bezier = Bezier(0.7, 0.0, 1.0, 0.5);
/// `cubic-bezier(0.1, 0.9, 0.2, 1)`: fast start, long soft end.
pub const EASE_OUT: Bezier = Bezier(0.1, 0.9, 0.2, 1.0);

impl Bezier {
    fn coordinate(a: f64, b: f64, t: f64) -> f64 {
        // A cubic with fixed end points 0 and 1.
        let s = 1.0 - t;
        3.0 * s * s * t * a + 3.0 * s * t * t * b + t * t * t
    }

    /// The eased progress (0..=1) for a linear progress `x` (0..=1).
    pub fn at(self, x: f64) -> f64 {
        let x = x.clamp(0.0, 1.0);
        if x == 0.0 || x == 1.0 {
            return x;
        }
        // Solve X(t) = x by bisection (X is monotonic for x1, x2 in 0..=1), then read Y(t).
        let (mut lo, mut hi) = (0.0_f64, 1.0_f64);
        for _ in 0..40 {
            let mid = 0.5 * (lo + hi);
            if Self::coordinate(self.0, self.2, mid) < x {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        Self::coordinate(self.1, self.3, 0.5 * (lo + hi))
    }
}

/// Window opacity (0..=255) `elapsed` into a fade out. 255 at the start, 0 at the end.
pub fn fade_out_alpha(elapsed: Duration) -> u8 {
    let x = elapsed.as_secs_f64() / FADE_OUT.as_secs_f64();
    to_alpha(1.0 - EASE_IN.at(x))
}

/// Window opacity (0..=255) `elapsed` into a fade in. 0 at the start, 255 at the end.
pub fn fade_in_alpha(elapsed: Duration) -> u8 {
    let x = elapsed.as_secs_f64() / FADE_IN.as_secs_f64();
    to_alpha(EASE_OUT.at(x))
}

fn to_alpha(level: f64) -> u8 {
    (level.clamp(0.0, 1.0) * 255.0).round() as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn bezier_end_points() {
        for curve in [EASE_IN, EASE_OUT] {
            assert_eq!(curve.at(0.0), 0.0);
            assert_eq!(curve.at(1.0), 1.0);
            assert_eq!(curve.at(-1.0), 0.0);
            assert_eq!(curve.at(2.0), 1.0);
        }
    }

    #[test]
    fn bezier_is_monotonic() {
        for curve in [EASE_IN, EASE_OUT] {
            let mut last = 0.0;
            for i in 0..=200 {
                let y = curve.at(f64::from(i) / 200.0);
                assert!(y >= last - 1e-9, "{curve:?} fell at step {i}");
                last = y;
            }
        }
    }

    #[test]
    fn linear_bezier_is_the_identity() {
        let linear = Bezier(0.0, 0.0, 1.0, 1.0);
        for i in 0..=10 {
            let x = f64::from(i) / 10.0;
            assert!((linear.at(x) - x).abs() < 1e-6);
        }
    }

    #[test]
    fn ease_in_starts_slowly_and_ease_out_starts_fast() {
        assert!(EASE_IN.at(0.5) < 0.5);
        assert!(EASE_OUT.at(0.3) > 0.7);
    }

    #[test]
    fn matches_known_css_values() {
        // cubic-bezier(0.25, 0.1, 0.25, 1) ("ease") at x = 0.5 is about 0.8024.
        let ease = Bezier(0.25, 0.1, 0.25, 1.0);
        assert!((ease.at(0.5) - 0.8024).abs() < 0.001);
    }

    #[test]
    fn fade_out_goes_from_opaque_to_clear() {
        assert_eq!(fade_out_alpha(ms(0)), 255);
        assert_eq!(fade_out_alpha(FADE_OUT), 0);
        assert_eq!(fade_out_alpha(FADE_OUT * 3), 0);
        let mut last = 255;
        for t in 0..=140 {
            let a = fade_out_alpha(ms(t));
            assert!(a <= last, "fade out rose at {t} ms");
            last = a;
        }
    }

    #[test]
    fn fade_in_goes_from_clear_to_opaque() {
        assert_eq!(fade_in_alpha(ms(0)), 0);
        assert_eq!(fade_in_alpha(FADE_IN), 255);
        let mut last = 0;
        for t in 0..=220 {
            let a = fade_in_alpha(ms(t));
            assert!(a >= last, "fade in fell at {t} ms");
            last = a;
        }
    }

    #[test]
    fn the_step_is_shorter_than_a_frame() {
        assert!(STEP < ms(8));
    }
}
