//! Window placement as pure functions: the default position, restoring a saved position and clamping to the
//! work area. Everything is in physical pixels unless a name says "logical". No Windows calls, so it is unit
//! tested for several monitors, DPI scales, unplugged monitors and taskbar positions.

use serde::{Deserialize, Serialize};

/// Default widget size in logical pixels (BUILD_V1.md 4.3).
pub const WIDGET_DEFAULT: (f64, f64) = (1200.0, 660.0);
pub const WIDGET_MIN: (f64, f64) = (980.0, 540.0);
pub const WIDGET_MAX: (f64, f64) = (1400.0, 800.0);
/// The pill is a fixed size.
pub const PILL_SIZE: (f64, f64) = (360.0, 64.0);
/// Distance from the screen edges for the first placement (logical px).
pub const FIRST_PLACEMENT_MARGIN: f64 = 24.0;
/// Margin kept to the work area when clamping a moved or restored window (logical px).
pub const CLAMP_MARGIN: f64 = 8.0;
/// The widget is never larger than the work area minus this (logical px).
pub const WORK_AREA_SLACK: f64 = 16.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }
    pub const fn right(&self) -> i32 {
        self.x + self.w
    }
    pub const fn bottom(&self) -> i32 {
        self.y + self.h
    }
    fn overlap_area(&self, other: &Rect) -> i64 {
        let w = (self.right().min(other.right()) - self.x.max(other.x)).max(0);
        let h = (self.bottom().min(other.bottom()) - self.y.max(other.y)).max(0);
        i64::from(w) * i64::from(h)
    }
}

/// One monitor: its name, its work area (screen minus the taskbar) and its DPI scale (1.5 = 150 %).
#[derive(Clone, Debug, PartialEq)]
pub struct MonitorInfo {
    pub name: String,
    pub work: Rect,
    pub scale: f64,
}

/// A placement saved on disk: which monitor, the offset from that monitor's work-area origin and the size,
/// all in logical pixels so a DPI change cannot push the window off screen.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SavedPlacement {
    pub monitor: String,
    pub dx: f64,
    pub dy: f64,
    pub w: f64,
    pub h: f64,
}

fn phys(logical: f64, scale: f64) -> i32 {
    (logical * scale).round() as i32
}

/// Widget size in physical pixels for a monitor: the wanted logical size limited to the min and max and to the
/// work area minus a slack, in that order (a small screen wins over the minimum).
pub fn widget_size(monitor: &MonitorInfo, wanted_logical: (f64, f64)) -> (i32, i32) {
    let s = monitor.scale;
    let w = wanted_logical.0.clamp(WIDGET_MIN.0, WIDGET_MAX.0);
    let h = wanted_logical.1.clamp(WIDGET_MIN.1, WIDGET_MAX.1);
    let max_w = monitor.work.w - phys(WORK_AREA_SLACK, s);
    let max_h = monitor.work.h - phys(WORK_AREA_SLACK, s);
    (phys(w, s).min(max_w).max(1), phys(h, s).min(max_h).max(1))
}

/// First placement: top-right of the work area, 24 px (logical) from the edges.
pub fn default_widget_rect(monitor: &MonitorInfo) -> Rect {
    let (w, h) = widget_size(monitor, WIDGET_DEFAULT);
    let margin = phys(FIRST_PLACEMENT_MARGIN, monitor.scale);
    clamp_into(
        Rect::new(
            monitor.work.right() - w - margin,
            monitor.work.y + margin,
            w,
            h,
        ),
        &monitor.work,
        monitor.scale,
    )
}

/// Keeps a rectangle inside a work area with the clamp margin on every side. A rectangle that is too large is
/// shrunk first. The position is shifted, never the other way round.
pub fn clamp_into(rect: Rect, work: &Rect, scale: f64) -> Rect {
    let margin = phys(CLAMP_MARGIN, scale);
    let w = rect.w.min(work.w - 2 * margin).max(1);
    let h = rect.h.min(work.h - 2 * margin).max(1);
    let x = rect.x.clamp(
        work.x + margin,
        (work.right() - margin - w).max(work.x + margin),
    );
    let y = rect.y.clamp(
        work.y + margin,
        (work.bottom() - margin - h).max(work.y + margin),
    );
    Rect::new(x, y, w, h)
}

/// The monitor a rectangle mostly lies on. Falls back to `primary` when it overlaps none.
pub fn monitor_index_for(rect: &Rect, monitors: &[MonitorInfo], primary: usize) -> usize {
    monitors
        .iter()
        .enumerate()
        .map(|(i, m)| (i, rect.overlap_area(&m.work)))
        .filter(|(_, area)| *area > 0)
        .max_by_key(|(_, area)| *area)
        .map_or(primary, |(i, _)| i)
}

/// Converts a rectangle on a monitor to its saved, DPI-independent form.
pub fn to_saved(rect: &Rect, monitor: &MonitorInfo) -> SavedPlacement {
    let s = monitor.scale;
    SavedPlacement {
        monitor: monitor.name.clone(),
        dx: f64::from(rect.x - monitor.work.x) / s,
        dy: f64::from(rect.y - monitor.work.y) / s,
        w: f64::from(rect.w) / s,
        h: f64::from(rect.h) / s,
    }
}

/// Restores a saved widget placement. The saved monitor is looked up by name. When it is gone (unplugged), or
/// nothing was saved, the primary monitor's default placement is used. The result always lies inside a work area.
pub fn restore_widget(
    saved: Option<&SavedPlacement>,
    monitors: &[MonitorInfo],
    primary: usize,
) -> (Rect, usize) {
    let fallback = |wanted: Option<(f64, f64)>| {
        let m = &monitors[primary];
        let mut r = default_widget_rect(m);
        if let Some(size) = wanted {
            let (w, h) = widget_size(m, size);
            r = clamp_into(
                Rect::new(
                    m.work.right() - w - phys(FIRST_PLACEMENT_MARGIN, m.scale),
                    r.y,
                    w,
                    h,
                ),
                &m.work,
                m.scale,
            );
        }
        (r, primary)
    };
    let Some(saved) = saved else {
        return fallback(None);
    };
    let Some((index, monitor)) = monitors
        .iter()
        .enumerate()
        .find(|(_, m)| m.name == saved.monitor)
    else {
        return fallback(Some((saved.w, saved.h)));
    };
    let (w, h) = widget_size(monitor, (saved.w, saved.h));
    let rect = Rect::new(
        monitor.work.x + phys(saved.dx, monitor.scale),
        monitor.work.y + phys(saved.dy, monitor.scale),
        w,
        h,
    );
    (clamp_into(rect, &monitor.work, monitor.scale), index)
}

/// Pill size in physical pixels.
pub fn pill_size(scale: f64) -> (i32, i32) {
    (phys(PILL_SIZE.0, scale), phys(PILL_SIZE.1, scale))
}

/// Pill placement. The first time it appears at the widget's top-right corner; afterwards at the saved spot.
pub fn restore_pill(
    saved: Option<&SavedPlacement>,
    widget: &Rect,
    monitors: &[MonitorInfo],
    primary: usize,
) -> Rect {
    let from_widget = |m: &MonitorInfo| {
        let (w, h) = pill_size(m.scale);
        clamp_into(
            Rect::new(widget.right() - w, widget.y, w, h),
            &m.work,
            m.scale,
        )
    };
    let Some(saved) = saved else {
        let m = &monitors[monitor_index_for(widget, monitors, primary)];
        return from_widget(m);
    };
    match monitors.iter().find(|m| m.name == saved.monitor) {
        Some(m) => {
            let (w, h) = pill_size(m.scale);
            let rect = Rect::new(
                m.work.x + phys(saved.dx, m.scale),
                m.work.y + phys(saved.dy, m.scale),
                w,
                h,
            );
            clamp_into(rect, &m.work, m.scale)
        }
        None => from_widget(&monitors[primary]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mon(name: &str, x: i32, y: i32, w: i32, h: i32, scale: f64) -> MonitorInfo {
        MonitorInfo {
            name: name.into(),
            work: Rect::new(x, y, w, h),
            scale,
        }
    }

    /// 1920x1080 at 100 %, taskbar (40 px) at the bottom.
    fn full_hd() -> MonitorInfo {
        mon("DISPLAY1", 0, 0, 1920, 1040, 1.0)
    }
    /// 2560x1440 at 150 %, taskbar (60 px physical) at the bottom.
    fn qhd_150() -> MonitorInfo {
        mon("DISPLAY1", 0, 0, 2560, 1380, 1.5)
    }

    fn inside(r: &Rect, work: &Rect) -> bool {
        r.x >= work.x && r.y >= work.y && r.right() <= work.right() && r.bottom() <= work.bottom()
    }

    #[test]
    fn first_placement_is_top_right_24px_from_edges_at_100_percent() {
        let r = default_widget_rect(&full_hd());
        assert_eq!(r, Rect::new(1920 - 1200 - 24, 24, 1200, 660));
    }

    #[test]
    fn first_placement_scales_with_dpi() {
        let r = default_widget_rect(&qhd_150());
        assert_eq!((r.w, r.h), (1800, 990));
        assert_eq!(r.right(), 2560 - 36); // 24 logical px = 36 physical
        assert_eq!(r.y, 36);
    }

    #[test]
    fn size_respects_min_max_and_work_area() {
        let m = full_hd();
        assert_eq!(widget_size(&m, (100.0, 100.0)), (980, 540));
        assert_eq!(widget_size(&m, (5000.0, 5000.0)), (1400, 800));
        let small = mon("S", 0, 0, 1280, 700, 1.0);
        let (w, h) = widget_size(&small, (1200.0, 660.0));
        assert!(
            w <= 1280 - 16 && h <= 700 - 16,
            "{w}x{h} must fit the work area minus 16"
        );
    }

    #[test]
    fn restore_same_monitor_same_scale() {
        let m = full_hd();
        let saved = to_saved(&Rect::new(300, 200, 1200, 660), &m);
        let (r, idx) = restore_widget(Some(&saved), std::slice::from_ref(&m), 0);
        assert_eq!((r, idx), (Rect::new(300, 200, 1200, 660), 0));
    }

    #[test]
    fn restore_after_dpi_change_keeps_logical_size_and_offset() {
        let before = full_hd(); // 100 %
        let saved = to_saved(&Rect::new(300, 200, 1200, 660), &before);
        let after = mon("DISPLAY1", 0, 0, 2560, 1380, 1.5); // now 150 %
        let (r, _) = restore_widget(Some(&saved), std::slice::from_ref(&after), 0);
        assert_eq!((r.w, r.h), (1800, 990));
        assert_eq!((r.x, r.y), (450, 300));
        assert!(inside(&r, &after.work));
    }

    #[test]
    fn restore_never_leaves_the_work_area_after_a_resolution_drop() {
        let big = mon("DISPLAY1", 0, 0, 3840, 2100, 1.0);
        let saved = to_saved(&Rect::new(2500, 1500, 1400, 800), &big);
        let small = mon("DISPLAY1", 0, 0, 1366, 728, 1.0);
        let (r, _) = restore_widget(Some(&saved), std::slice::from_ref(&small), 0);
        assert!(
            inside(&r, &small.work),
            "{r:?} must be inside {:?}",
            small.work
        );
    }

    #[test]
    fn unplugged_monitor_falls_back_to_primary_top_right() {
        let second = mon("DISPLAY2", 1920, 0, 1920, 1040, 1.0);
        let saved = to_saved(&Rect::new(2200, 100, 1200, 660), &second);
        let primary_only = [full_hd()];
        let (r, idx) = restore_widget(Some(&saved), &primary_only, 0);
        assert_eq!(idx, 0);
        assert!(inside(&r, &primary_only[0].work));
        assert_eq!(r.right(), 1920 - 24);
        assert_eq!(r.y, 24);
    }

    #[test]
    fn restores_on_the_saved_secondary_monitor_with_negative_coordinates() {
        let left = mon("DISPLAY2", -1920, 0, 1920, 1040, 1.0);
        let main = full_hd();
        let monitors = [main.clone(), left.clone()];
        let saved = to_saved(&Rect::new(-1500, 150, 1200, 660), &left);
        let (r, idx) = restore_widget(Some(&saved), &monitors, 0);
        assert_eq!(idx, 1);
        assert_eq!((r.x, r.y), (-1500, 150));
    }

    #[test]
    fn mixed_dpi_monitors_restore_with_each_monitors_own_scale() {
        let main = full_hd();
        let hi = mon("DISPLAY2", 1920, 0, 2560, 1380, 1.5);
        let monitors = [main, hi.clone()];
        let saved = to_saved(&Rect::new(2100, 100, 1800, 990), &hi);
        let (r, idx) = restore_widget(Some(&saved), &monitors, 0);
        assert_eq!(idx, 1);
        assert_eq!((r.w, r.h), (1800, 990));
        assert!(inside(&r, &hi.work));
    }

    #[test]
    fn taskbar_on_any_edge_is_respected() {
        // Work areas with the taskbar on the top, left and right.
        for work in [
            Rect::new(0, 48, 1920, 1032),
            Rect::new(60, 0, 1860, 1080),
            Rect::new(0, 0, 1860, 1080),
        ] {
            let m = MonitorInfo {
                name: "D".into(),
                work,
                scale: 1.0,
            };
            let r = default_widget_rect(&m);
            assert!(inside(&r, &work), "{r:?} not inside {work:?}");
            // A saved position far away is pulled back inside.
            let saved = to_saved(&Rect::new(5000, 5000, 1200, 660), &m);
            let (r, _) = restore_widget(Some(&saved), std::slice::from_ref(&m), 0);
            assert!(inside(&r, &work), "{r:?} not inside {work:?}");
        }
    }

    #[test]
    fn clamp_keeps_an_8px_margin_and_only_moves() {
        let work = Rect::new(0, 0, 1920, 1040);
        let r = clamp_into(Rect::new(-50, -50, 1200, 660), &work, 1.0);
        assert_eq!((r.x, r.y, r.w, r.h), (8, 8, 1200, 660));
        let r = clamp_into(Rect::new(1900, 1030, 1200, 660), &work, 1.0);
        assert_eq!((r.right(), r.bottom()), (1920 - 8, 1040 - 8));
    }

    #[test]
    fn monitor_choice_follows_the_largest_overlap() {
        let a = full_hd();
        let b = mon("DISPLAY2", 1920, 0, 1920, 1040, 1.0);
        let monitors = [a, b];
        assert_eq!(
            monitor_index_for(&Rect::new(1700, 100, 1200, 660), &monitors, 0),
            1
        );
        assert_eq!(
            monitor_index_for(&Rect::new(100, 100, 1200, 660), &monitors, 0),
            0
        );
        assert_eq!(
            monitor_index_for(&Rect::new(9000, 9000, 100, 100), &monitors, 0),
            0
        );
    }

    #[test]
    fn pill_first_time_sits_at_the_widgets_top_right() {
        let m = full_hd();
        let widget = default_widget_rect(&m);
        let pill = restore_pill(None, &widget, std::slice::from_ref(&m), 0);
        assert_eq!((pill.w, pill.h), (360, 64));
        assert_eq!(pill.right(), widget.right());
        assert_eq!(pill.y, widget.y);
    }

    #[test]
    fn pill_remembers_where_it_was_dragged() {
        let m = qhd_150();
        let widget = default_widget_rect(&m);
        let saved = to_saved(&Rect::new(400, 600, 540, 96), &m);
        let pill = restore_pill(Some(&saved), &widget, std::slice::from_ref(&m), 0);
        assert_eq!((pill.x, pill.y, pill.w, pill.h), (400, 600, 540, 96));
    }
}
