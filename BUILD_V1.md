# Desktop Glass Calendar v1: build guide for Claude Code

Read this whole file before doing anything. It is the single source of truth for v1.
The visual reference is `docs/design/mockup.dc.html` (the approved design mockup). Its markup and
inline styles hold the exact sizes, colours, radii and animations. Where this file and the mockup
disagree, this file wins; where this file is silent on a visual detail, copy the mockup exactly.
The mockup is a throwaway prototype: copy its look and behaviour, never its code structure
(it is one giant file with string-built styles; v1 must be clean, typed, tested components).

---

## 0. How we work (rules for every step)

1. **One step at a time, with my approval.** For each step in section 6:
   - First show me a short plan (files, components, commands, risks). Wait for "approved".
   - Build it. Run every check in section 7.
   - Show me the result: what changed, check results, screenshots of the UI in all four themes
     when the step touches UI, and measured RAM when the step touches the window or data.
   - Wait for my approval before starting the next step. If I ask for changes, redo the step.
2. **Git: ask before every** `git commit`, `git tag`, `git push`, `git merge`, `git rebase`,
   `git reset`, branch creation or deletion, or force push. Show `git diff --stat` and the exact
   message or command first. One "yes" = one action. Enforce it with `ask` rules in `.claude/settings.json`
   (check the current Claude Code docs for the exact format).
3. **Work on `main` only** (I'm the only developer). No step branches and no pull requests.
   After each approved step: run every check in section 7, then ask me before **one** commit with a
   clear Conventional Commit message, then tag it `step-NN-done` (for example `step-04-done`).
   Never commit while a check is failing. To undo a bad step, propose
   `git reset --hard step-NN-done` and wait for my yes (it discards changes). A short throwaway
   branch is fine for a risky experiment, but ask first and merge or delete it the same day.
4. Never put real personal data in the repo: no sample events from my calendar, no email
   addresses, no usernames in the bundle identifier (use `app.desktopglasscalendar`).
5. The project lives in `C:\Github\local_desktop_calendar` (not OneDrive). Do not move it.
6. Use the subagents in section 8 for the work they own. Plan in the main session.
7. If something in this guide is impossible or clearly worse than an alternative, stop and ask me.
   Do not silently change the design or the scope.

---

## 1. Product summary

A free, open-source (MIT) Windows desktop calendar widget. It opens at login as a translucent,
Apple-style glass panel in the top-right of the screen and **stays visible like a desktop widget**
until the user hides it. Everything is local: no accounts, no sign-in, no cloud, no telemetry.
Users add events by hand. It must be fast, beautiful and light on RAM so it runs on low-spec PCs.

**In v1:** Day / Week / Month views, quick add, full event editor, repeating events, time zones,
multi-day and all-day events, attachments, multiple pop-up notifications per event, per-calendar
default notifications, four calendars with show/hide, event summary card, free-form rich-text
Tasks note, four themes (Glass, White, Black, Japanese), minimized pill, tray, launch at login.

**Not in v1 (do not build):** Year / Schedule / custom-days views, view options (weekends, week
numbers), search, keyboard-shortcut system, drag-and-drop events, import/export, calendar URLs,
email notifications, working hours, out-of-office, focus time, side-by-side calendars, visibility
and busy/free fields, Google/Outlook sync, any network feature except a later update check.

---

## 2. Tech stack

| Layer | Choice | Notes |
| --- | --- | --- |
| Shell | **Tauri 2** (Rust), Windows-first | System WebView2, never bundled Chromium |
| UI | **Svelte 5 + TypeScript + Vite**, plain SPA | Not SvelteKit (smaller bundle, no router needed) |
| Styling | Plain CSS + design tokens (CSS custom properties) | No UI kit, no Tailwind, no icon packs (inline SVG icons) |
| Window glass | DWM system acrylic through `DwmSetWindowAttribute` (Windows 11), Windows' native rounded corner, automatic fallback to an opaque theme tint | Tint per theme. `window-vibrancy` is not used (spike: its blur only works while the window is active) |
| Data | SQLite via `rusqlite` (bundled), numbered migrations | WAL mode, transactional writes |
| Recurrence | Our own expansion of the RFC 5545 subset the editor offers (4.14) | Store the rule; expand only the visible range |
| Time | `jiff` (bundled IANA database) | Store local time + IANA zone, UTC as a derived copy; display in the **system** time zone. `chrono`, `chrono-tz` and `rrule` are banned in `deny.toml` (unmaintained) |
| Notifications | Rust scheduler in the core + Windows toasts (see step 9) | Fire even when the widget is hidden |
| Plugins | tray, single-instance, notification. Launch at login is our own code that writes only the `HKCU` `Run` value (no autostart plugin: its library tries the machine-wide `HKLM` key first) | Add others only with my approval |
| Tests | `cargo test`, Vitest + Svelte Testing Library, Playwright (UI in browser) | |
| Lint | `cargo fmt`, `cargo clippy -D warnings`, `svelte-check`, ESLint, Prettier | |

---

## 3. Architecture rules

- **The Rust core owns all data and all reminders.** The UI never touches the database. It calls
  typed Tauri commands through `src/lib/api.ts` and listens for core events (`events-changed`,
  `settings-changed`, `reminder-fired`).
- **Capabilities:** grant only the permissions each window needs. Strict CSP in `tauri.conf.json`
  (no remote scripts, no `unsafe-eval`). No `opener` plugin unless a feature needs it.
- **Windows:** one main window (`widget`), frameless, transparent, `skipTaskbar`, not
  always-on-top, created at start. It never hides when it loses focus.
- **Persisted UI state:** window placement (widget rect, pill position), the last shown state and the theme stay in
  `window.json` (the window needs them before the database opens, and a damaged database then cannot stop it
  appearing). Everything else is in SQLite: current view, accent (`settings`), hidden calendars and
  per-calendar defaults (calendar tables), Tasks note HTML (`note`). (Decided at step 3.) The selected date is **not**
  restored after a restart (4.14).
- **Times:** store the local start and end with `tz_start`, `tz_end` (IANA) as the truth, plus `start_utc` and
  `end_utc` as derived copies, plus `all_day`. A change in a country's time rules then keeps the clock time.
  All-day events store dates only and ignore time zones. Display everything in the PC's system
  time zone (the mockup's fixed "Seoul" was a prototype shortcut; do not hard-code a zone).
- **"Today"** is the real clock. The greeting line is dynamic ("Good morning / afternoon / evening ·
  Today is Mon, Nov 30").
- Windows-only code behind `#[cfg(target_os = "windows")]`.

---

## 4. Exact design specification

Copy these values. When in doubt, open `docs/design/mockup.dc.html` and copy the inline style.

### 4.1 Themes (design tokens)

All colours come from tokens. **Never hard-code** `#fff` or `rgba(255,255,255,…)` in themed UI.
Use `rgba(var(--ink), A)` for lines, tints and muted text, and `var(--fg)` for text. SVG icons use
`stroke="currentColor"`. The theme class sits on the app root.

```css
.th-glass{--ink:255,255,255;--fg:#fff;--glass:rgba(30,34,66,.46);--panel:rgba(32,36,72,.86);--menu:rgba(40,44,86,.97);--scrim:rgba(8,10,30,.5);--scrim2:rgba(8,10,30,.3);--bar:rgba(18,20,44,.55);--thumb:#fff;--thumb-fg:#15183a;--hl:rgba(255,255,255,.25);--scheme:dark;--font:'Inter','Segoe UI Variable Text','Segoe UI','Malgun Gothic','Yu Gothic UI',system-ui,sans-serif}
.th-white{--ink:22,24,40;--fg:#16182b;--glass:rgba(255,255,255,.74);--panel:rgba(255,255,255,.92);--menu:rgba(255,255,255,.98);--scrim:rgba(20,22,40,.28);--scrim2:rgba(20,22,40,.14);--bar:rgba(246,247,251,.78);--thumb:#fff;--thumb-fg:#16182b;--hl:rgba(255,255,255,.95);--scheme:light;--font:'Inter','Segoe UI Variable Text','Segoe UI','Malgun Gothic','Yu Gothic UI',system-ui,sans-serif}
.th-black{--ink:255,255,255;--fg:#f5f5f7;--glass:rgba(14,14,17,.76);--panel:rgba(26,26,30,.94);--menu:rgba(34,34,38,.98);--scrim:rgba(0,0,0,.5);--scrim2:rgba(0,0,0,.3);--bar:rgba(10,10,12,.72);--thumb:#f5f5f7;--thumb-fg:#111114;--hl:rgba(255,255,255,.1);--scheme:dark;--font:'Inter','Segoe UI Variable Text','Segoe UI','Malgun Gothic','Yu Gothic UI',system-ui,sans-serif}
.th-washi{--ink:43,35,28;--fg:#2b231c;--glass:radial-gradient(120% 90% at 8% 0%,rgba(255,252,244,.6),transparent 55%),rgba(242,234,219,.9);--panel:rgba(248,242,231,.97);--menu:rgba(252,248,240,.99);--scrim:rgba(43,35,28,.26);--scrim2:rgba(43,35,28,.14);--bar:rgba(242,234,219,.82);--thumb:#b23a2b;--thumb-fg:#fff;--hl:rgba(255,255,255,.75);--scheme:light;--font:'Noto Serif JP','Yu Mincho','Batang',serif}
```

- **Accent:** user setting, default `#0b6fe8` (options `#0b6fe8`, `#7a4dff`, `#e0457b`, `#17a673`).
  The Japanese theme forces vermilion `#b23a2b`.
- **Anything on an accent or red background has white text** (`color:#fff`): Save, New event,
  Dismiss, today's date circle, selected date in the date picker, pill date circle, selected weekday
  buttons. Delete buttons are red `#d63a40` with white text, same pill shape as Save.
- **Calendars:** Work `#6ec1ff`, Personal `#6fe3a0`, Family `#c79bff`, Errand `#ffb86b`.
  Event colour swatches: calendar colour + `#ff7a7a #ffb86b #ffe066 #6fe3a0 #5ce1e6 #6ec1ff #c79bff #ff8fc8`.
- **Fonts:** only two **Latin-only** subsets are bundled in `public/fonts/` (never loaded from the
  internet): Inter (variable, 400-700, with arrows U+2190-2193) for Glass/White/Black and Noto Serif JP
  (variable, Latin + U+2190 and U+2192) for the Japanese theme; both SIL OFL 1.1, licence texts ship
  next to the files. Korean and Japanese text uses fonts that already ship with Windows (Malgun Gothic,
  Yu Gothic UI, Yu Mincho, Batang) through the `--font` fallback stacks, so no CJK font is bundled.
  Any character the UI itself shows must be in the subset (add it, do not rely on a fallback).
- **`--bar`:** a translucent bar background (from the mockup) for bars and strips that sit on the glass.
- **Window glass:** the window uses native Acrylic with a tint matching the theme's `--glass`.
  Inside the page, popovers and cards may use `backdrop-filter: blur(40px) saturate(170%)`.
  **No border on the widget or the pill** (decided at step 2, in all four themes; the mockup's 1 px line is not
  used): no CSS border, and Windows 11's own outline around rounded windows is turned off (`DWMWA_BORDER_COLOR` =
  none). **No outer CSS shadow** (a transparent margin would be filled with acrylic; Windows draws its own soft
  shadow) and **no inner top highlight** (the mockup's `inset 0 1px 0 var(--hl)`).
- **Window shape (decided at step 2):** the outer corner is **Windows 11's native round corner**
  (`DWMWCP_ROUND`, 8 px at 100 % scaling, 12 physical px at 150 %). The panel's CSS radius is the same value
  (`--window-radius`, set by the core: 8 px on Windows 11, 0 where the corner is not rounded). Inner elements keep
  their mockup radii. The minimized pill uses the same native corner. v1 officially targets **Windows 11**;
  on Windows 10 the corners are square and the opaque tint is used, and that path is **unverified** (no Windows 10
  machine was available).
- **Opaque tints** (`[data-glass='off']`, used whenever the glass is not engaged): glass `rgba(30,34,66,.96)`,
  white `rgba(255,255,255,.96)`, black `rgba(14,14,17,.97)`, Japanese `rgba(242,234,219,.98)` plus its paper highlight.
- **Blur safety (risk).** The backdrop only engages after a *hide-then-show* wake-up (`ShowWindow` hide, then show
  without activating). That behaviour is **undocumented**, so it can change with a Windows update. Measured on
  Windows 11 build 26300: it works only while the window is the foreground window at that moment; once engaged it
  stays engaged when focus moves away; hiding and showing the window again (tray) loses it, so the shell wakes it
  again after every show; the call must come from another thread, not from inside the window's own event loop.
  Whether the blur really engaged cannot be proven from inside the app for every wallpaper, so the core checks what
  can be checked (Windows build ≥ 22621, the *transparency effects* setting, DWM composition, every DWM call
  succeeding, the backdrop type reading back as acrylic) and the page switches to the opaque tint on any failure
  and again when the setting changes. A silent flat backdrop still looks like a tinted solid card, because the
  page tint is drawn on top. Re-check this on every new Windows release.
- Theme preview cards (theme picker) as in the mockup: 2×2 grid, 64 px preview, name below,
  selected card has an accent border.

### 4.2 Shared controls (all themed)

- **Icon button:** 36×36, radius 18, background `rgba(var(--ink),.12)`, hover `.26`.
- **Inputs:** height 40 (quick add 46), radius 10 (quick add 23), border `1px solid rgba(var(--ink),.25)`,
  background `rgba(var(--ink),.1)`; focus brightens border to `.6` and background to `.14`.
  Number inputs have no spinners. Textareas have no resize grip.
- **Focus:** no browser outline; keyboard focus shows `2px solid rgba(var(--ink),.75)`, offset 2.
- **Checkbox:** 18×18, radius 5, border `1.6px solid rgba(var(--ink),.55)`; checked fills with
  accent (or the calendar colour) and shows a white tick.
- **Drop-down (never a native `<select>`):** trigger looks like an input with a chevron (and a
  colour dot for calendars). The menu is drawn in a **floating layer above the dialog** (a portal),
  positioned under the trigger, `min-width: max(trigger, 170px)`, `max-height: 260px`, radius 12,
  padding 6, background `var(--menu)`, option rows 34 px, radius 8, selected row `rgba(var(--ink),.18)`
  bold, hover `.12`. Menus may spill past the dialog; they must **never** stretch or scroll the dialog.
  Close on pick, outside click, Esc, or when the dialog scrolls. Keyboard: arrows, Enter, Esc.
- **Date picker (never native):** floating 280 px themed calendar: month title, prev/next arrows,
  weekday row, 34 px round day buttons (selected = accent + white text, today bold, other-month days
  at 40% opacity), footer with Today (and Clear where the field is optional).
- **Time picker (never native):** floating list in 15-minute steps that scrolls to the selected time;
  the end-time list shows the duration, e.g. `11:00 AM (1 hr)`. Include the current value if it is
  not on the 15-minute grid.
- **Scrollbars:** 10 px wide, transparent track inset 16 px from both ends (so bars never run past
  rounded corners), thumb `rgba(var(--ink),.24)` (hover `.38`) with a 3 px transparent border,
  radius 6, **no arrow buttons**.

### 4.3 Widget layout (default 1200×660)

- Starts **top-right** of the primary monitor's work area, 24 px from the edges.
  It must **open visible, in front of other windows and not minimized** (in step 0 the window came
  up minimized behind other apps). Verify this on every launch path: first run, login start, tray
  Open, second launch (single instance) and pill reopen.
- **Min 980×540, max 1400×800**, never larger than the work area minus 16 px.
- Padding 22, outer radius = the window's native corner (8 px, see 4.1; the mockup's 30 px is dropped), two columns with a 22 px gap: **Calendar** (flex) | 1 px divider
  `rgba(var(--ink),.18)` | **Tasks** (310 px). Both columns are the full height.
- **Move:** drag any non-interactive part of the calendar header row or the Tasks header row.
  Clamp to the screen (8 px margin, above the taskbar).
- **Resize:** from **all four edges and all four corners**, with invisible handles (corners 22×22,
  edges 10 px). No visible resize mark. Use Tauri `startResizeDragging` (or equivalent) and enforce
  min/max in Rust.
- It **never hides on blur.** The Hide (–) button, Alt+F4 / ✕ and minimizing (including *Show desktop*) never quit
  the app and never leave the screen empty: they collapse the widget to the pill (4.11). The pill disappears
  only with a tray left click, which hides everything to the tray.
- Calendar column, top to bottom (gap 18):
  1. **Header row** (gap 12): greeting line 13 px `rgba(var(--ink),.8)` above the title 26 px / 700 /
     letter-spacing -0.6 (ellipsis); Prev (chevron) · Today · Next pills; the **segmented control**
     Day | Week | Month (track padding 4, radius 22, `rgba(var(--ink),.12)`; each button 72×36;
     the thumb `var(--thumb)` with `var(--thumb-fg)` text slides with
     `transform .55s cubic-bezier(.34,1.45,.5,1)`); Theme button (palette icon); Calendars button.
  2. **Body** (the current view, below).
  3. **Footer** (gap 10): quick-add input (placeholder `Quick add…  e.g. Dinner Friday 7pm`),
     Add button (`rgba(var(--ink),.16)`), **New event** button (accent, white, plus icon).
- Tasks column: header "Tasks" (20 px / 700) + Hide (–) button at the top-right; note area
  (radius 18, background `rgba(var(--ink),.07)`, border `rgba(var(--ink),.14)`, **no coloured strip**);
  toolbar at the bottom: **B**, *I*, U, ~~ab~~, bullet list (44×36 buttons, radius 10).

### 4.4 Views

- **Month:** weekday header row (Sun…Sat, 11 px uppercase), grid 7 columns, gap 6, rows fill the height.
  Cell: radius 14, padding 6, background `rgba(var(--ink),.07)`; selected cell `.17` with border `.55`;
  days outside the month at 45% opacity. Day number in a 24 px circle (today = accent, white).
  Up to **3 event chips**, then `+N more` (opens that day). Chip 19 px high, radius 6, 11.5 px:
  all-day and multi-day events are **solid bars** in the event colour with dark text `#15183a`;
  timed events are a colour dot + title. A **+** button (24 px) appears top-right on hover/focus to
  create an event on that day. Clicking the day number opens Day view.
- **Week:** 7 columns, gap 8, each column radius 18, padding 8, scrolls on its own; header: weekday
  (11 px uppercase) + date in a 34 px circle (today = accent). Today's column `rgba(var(--ink),.16)`
  with border `.35`. Event cards: radius 12, padding 8/10, time line 11.5 px + title 13 px / 600
  (2-line clamp); all-day/multi-day cards use the event colour. Hover **+** per column.
- **Day:** left column 262 px: weekday 44 px / 700, date 20 px, then a **mini month** (34 px round
  day buttons, dot under days with events, today = accent). Divider. Right: heading
  `TODAY · N EVENTS`, event rows (radius 18, padding 13/16: colour dot, time range 118 px, title +
  optional location, repeat icon, calendar name), empty state (dashed box
  "Nothing scheduled. Add something below."), then **Coming up** (next 4 events).
- **Small window (decided at step 4).** Near the minimum size the mockup's layout does not fit, so: the header title
  uses short month names (`Nov 2026`) when the full one would be cut off; the greeting becomes
  `Good morning · Mon, Nov 30`; the Day view narrows its time and calendar-name columns.
- **Month cells, every size (decided at step 4):** only whole chips are drawn (at most 3), and the count of the rest,
  `+N`, sits beside the day number, not under the chips as in the mockup. That gives 3 chips at the default size and 1
  at the minimum (a six-week month at the default size fits 2). Rows under 95 px also use a 20 px day number, 1 px
  gaps and 3 px top padding.
- A week column or Day list draws at most 200 items, then `+N more`.
- Time labels: `9:00 AM – 10:00 AM`; first day of a multi-day timed event `9:00 AM →`, last day
  `→ 5:00 PM`, middle days `All day`; multi-day all-day events `Day 2 of 3`.
- View changes animate with `viewIn .45s`; list rows stagger with `rowIn .5s` (60 ms apart).

### 4.5 Quick add parser (keep these rules, add unit tests)

`Dinner Friday 7pm` → next Friday 7:00 PM, 1 hour, calendar Personal.
Understands `today`, `tomorrow`, weekday names and 3-letter forms, `7pm`, `7:30 am`, trailing
`at`/`on` removed. No time → all-day. Empty title → "New event". Toast confirms:
`Added "Dinner" · Fri, Dec 4 at 7:00 PM`.
With no date word the event goes on the selected day; today's own weekday name means next week. A timed event lasts a
real hour, also past midnight. Quick-added events get the **Personal calendar's default notifications**, like every
other new event (decided at step 4). One exception: in the repeated hour of the autumn clock change the two
local times cannot name the second occurrence, so such an event can last 2 real hours.

### 4.6 Event editor (dialog)

Scrim `var(--scrim)` over the widget; panel `min(620px,100%)`, radius 22, padding 22, scrolls inside;
heading "New event" / "Edit event" + close (×). Fields in this order:

1. **Title** (46 px, 17 px / 600, placeholder "Add a title").
2. **Calendar** drop-down (with colour dots) and **Colour** swatches (calendar colour + 8 colours,
   28 px circles, selected has a 3 px `var(--fg)` ring).
3. **All day** checkbox.
4. **Starts:** date picker · time picker · time-zone drop-down. **Ends:** the same.
   Changing the start date moves the end date by the same amount; changing the start time keeps
   the duration on same-day events. If either zone differs from the system zone, show a line:
   `In your time: Mon, Nov 30 6:00 AM – 7:00 AM`.
   Time zones offered: system zone first, then Seoul, Tokyo, Shanghai, Singapore, Sydney, Fiji,
   London, Paris, New York, Chicago, Los Angeles, UTC.
5. **Repeat:** Does not repeat / Daily / Weekly / Monthly / Yearly / Custom…. Custom: every N
   day(s)/week(s)/month(s)/year(s); for weeks, 7 round weekday toggles; **Ends:** Never / On date /
   After N times.
6. **Location**, **Description** (3 rows).
7. **Attachments:** "Attach files" button + chips with remove. Copy attached files into the app's
   data folder (`attachments/<event-id>/`), so events keep working if the original moves.
   Open with the default app from the summary card.
8. **Notifications (pop-up):** rows of `[number] [minutes|hours|days|weeks] before [×]`,
   "+ Add notification", "No notifications." when empty. New events start with **their calendar's
   defaults**; switching calendar before touching notifications swaps to that calendar's defaults.
9. **No Visibility and no Show-me-as fields.**
10. Error box (red tint) for invalid input, e.g. end before start (compare in UTC across zones).
11. Buttons: **Delete** (red) for single events; **Delete this one** + **Delete series** (red) for
    repeating ones; **Duplicate** (opens a copy titled "… (copy)"); spacer; **Cancel**; **Save** (accent).
    Esc closes (or closes an open menu first). Ctrl+Enter saves.

Decided at step 5:

- **Solid panel:** the editor panel is the theme's panel colour **without transparency and without a backdrop blur**.
  In the transparent window the blur had no effect and the calendar could be read through the panel.
- **Opening:** New event and the day `+` buttons open a new event (9:00–10:00 AM on that day, calendar Personal). Until
  the summary card exists (step 6), clicking an event opens it in the editor (from step 6 the card comes first, 4.7). An
  empty title saves as "(No title)".
- **Unsaved changes:** Cancel, × and Esc close at once when nothing was changed, and otherwise ask "Discard changes?"
  first. A half-filled form survives collapsing to the pill.
- **Repeating events:** the editor shows the **series'** start and end (not the clicked date) with a note that changes
  apply to the whole series.
- **Deleting:** "Delete" and "Delete series" ask for confirmation in an inline bar; "Delete this one" does not. There is
  no undo.
- **Duplicate** gives the copy its own copies of the attachments, not the series' deleted occurrences.
- **Time zones:** the page does no zone arithmetic. The core's `check_event` command gives the "In your time" line, the
  validation errors and how many deleted occurrences a save would bring back.

### 4.7 Event summary card (click an event)

**Solid panel (decided at step 5):** like the editor (4.6), the card uses the theme's panel colour without transparency
or backdrop blur, not `var(--panel)` + blur as written below.

- Opens **beside the clicked event**, not in the centre: to the right if it fits, else to the left,
  else below/above. Events in the upper half align the card's top with the event's top; events in
  the lower half align the card's bottom with the event's bottom. Width `min(440, widget-32)`,
  always inside the widget (16 px margin). Opened from a notification (no anchor): centred at the top.
- **Clicking anywhere outside the card closes it** (pointer-down outside). Esc closes it.
  Clicking another event closes it and opens that event's card.
- Card: radius 24, `var(--panel)` + blur, padding 16/18/20. Top-right icons: Edit (pencil),
  Duplicate, Delete (trash), Close. Then a colour square + title (22 px / 700) + date/time line +
  (if needed) time-zone line + repeat line ("Weekly on Mon, until Dec 31"), then rows with icons:
  location, description, attachments (click to open), notifications ("Pop-up: 10 minutes before"),
  calendar name. Rows without data are hidden.
- Delete on a repeating event shows an inline red-tinted bar: "Delete repeating event"
  [This event] [All events] [Cancel].

Decided at step 6:

- **Flow:** clicking an event (month chip, week card, Day or Coming up row) opens the card; New event and `+` still open
  the editor. Edit and Duplicate close the card and open the editor; closing the editor returns to the calendar. The
  card closes on Esc, on a view or date change and on a click outside; clicking another event switches to it. An open
  card survives collapsing to the pill. Description and location are plain text (no clickable links).
- **Delete:** a single event is confirmed in an inline bar, like the editor; for a repeating event the bar above is the
  confirmation.
- **A click outside** closes the card **and still does what was clicked** (no blocking layer).
- **A long card** that does not fit from the event's edge slides up or down to use the widget's height before it
  scrolls.
- **Attachments:** the page sends only the attachment's id; the core finds the file, checks it is an ordinary file in
  that event's folder and asks Windows to open it (no plugin). Only common document, picture, audio, video and zip types
  open directly. Everything else, including programs, scripts and **Office files that can contain macros**
  (`.docm`, `.xlsm`, `.pptm` and similar, **including the old `.doc`, `.xls` and `.ppt` formats**), gets
  "Show in folder"; so do `.odt`, `.ods` and `.odp` (they can carry macros) and `.rtf` (embedded-object exploits).
  A missing file is named in a message. Test builds
  record the request and launch nothing.
- **"From the internet" mark:** attaching keeps Windows' mark (`Zone.Identifier`) on the copy, so SmartScreen and
  Office's Protected View still apply. **Files attached before step 6 do not have it** (it was lost when they were
  copied and cannot be recovered).

### 4.8 Calendars popover

**Solid panel (decided at step 5):** like the editor (4.6), this popover, its default-notifications view and the theme
picker use the theme's panel colour without transparency or backdrop blur.

Below the header, aligned to the calendar column's right edge; 290 px, radius 18, `var(--panel)`.
"My calendars" + close. One row per calendar: checkbox (calendar colour) + name, its default
notifications as short text (`10 min`, `1 d`, `Off`), and a **bell** button. Footer:
green dot "Saved on this PC". The bell opens that calendar's **Default notifications** view
(back arrow, colour dot, name, explanation line, rows like the editor's, "+ Add notification",
"Send a test"). Defaults apply to new events only.

Decided at step 7:

- **Popovers are solid panels** (`--panel-solid`, no backdrop blur): the Calendars popover, its default-notifications
  view and the theme picker. The theme picker is 300 px wide, as in the mockup. One popover is open at a time; Esc, a
  click outside (which still does what was clicked), a view or date change, and opening the card or editor close it. An
  open popover survives collapsing to the pill.
- **The default-notifications view reuses the editor's notification rows** (`ReminderRows`). Changes are saved as they
  are made (debounced) and the core's stored answer is shown. Defaults apply to new events only.
- **"Send a test" is drawn disabled** ("Available with notifications", step 9) and is enabled in step 9.
- **No accent control.** The theme picker has the four theme cards only, as in the mockup. The accent stays `#0b6fe8`
  (vermilion in the Japanese theme).
- **Hidden calendars and New event:** the default calendar for a new event is Personal; if it is hidden, the first
  visible calendar is used. If every calendar is hidden, Personal is kept. After saving an event whose calendar is
  hidden (including one picked by hand), a short message says it went to a hidden calendar.
- **Low-memory target on the idle visible widget (4.16 option B)** stays deferred to the pre-release memory decision.

### 4.9 Notifications

- The Rust core schedules every reminder (all events, repeats and multiple reminders per event)
  and fires them even when the widget is hidden or minimized. Handle sleep/resume and clock changes.
  Never fire the same reminder twice; skip reminders whose time passed while the app was off
  (except show one "Missed: …" summary if any were in the last hour).
- All-day events remind relative to 9:00 AM on their day.
- **Look:** step 9 decides between (A) native Windows toasts with Open / Snooze 5 min / Dismiss
  buttons (lowest RAM) and (B) the mockup's glass card in a small on-demand window at the bottom-right
  above the taskbar (exact look, more RAM, destroyed after dismiss). Show me both options with RAM
  numbers before building.
- "Open" brings the widget back (if minimized) and opens the event's summary card.

### 4.10 Tasks note

Free-form rich text, like Windows Sticky Notes: type freely, headings by making a line bold +
underlined, bullets, italics, strikethrough. Toolbar buttons and shortcuts: Ctrl+B / Ctrl+I /
Ctrl+U, Ctrl+Shift+X (strike), Ctrl+Shift+L (bullets). Autosave to SQLite 500 ms after typing stops.
Use a tiny, dependency-light editor (contenteditable with a strict sanitiser that allows only
`p, b, strong, i, em, u, s, strike, ul, ol, li, br`). Starts empty with a placeholder.

**Design (decided at step 8; step 3 had deferred "note saving and its sanitiser" to here).**

- **Storage:** the one-row `note` table (`html`, `updated_at` in Unix seconds); no migration. Commands `get_note` and
  `set_note`; `set_note` sanitises, stores and returns the cleaned HTML, so the page can compare. The cleaned HTML is
  at most 200,000 bytes; a longer note is refused with a message and nothing is stored. Content with no visible text
  (only empty paragraphs, `<br>`, empty tags, spaces) is stored as `''`, so the placeholder comes back.
- **Autosave:** 500 ms after typing stops; one save in flight at a time, the latest content wins; an unchanged note is
  never written. It also saves at once on blur, on Hide (before the pill transition) and on `pagehide`. A failed save
  keeps the note marked unsaved, shows a toast and retries on the next edit.
- **Windows shutdown, sign-out and tray Quit:** the core emits `flush-note` (with a request id) and waits at most 2 s
  for the page's `note_flush_done(id)`. On shutdown it does this at `WM_QUERYENDSESSION`, before it answers; while it
  waits it keeps pumping window messages (the page's reply travels through the same thread), and never blocks. It logs
  whether the note was saved, the wait timed out, or the page could not be asked (a second request while one waits returns
  at once). The test build's `test_query_end_session` runs the same code on the main thread without waiting inside the
  command itself, because WebView2 does not deliver the page's reply while one of its own callbacks is still running. If the shutdown is then cancelled the app just carries on.
  **Accepted limits (cannot be covered):** a forced shutdown that sends no `WM_QUERYENDSESSION`; a killed process, a
  crash or a power loss; a page that is frozen or a WebView2 that crashed; a database write that fails; a save that
  takes longer than 2 s. In those cases up to the last 500 ms of typing (or the last failed save) can be lost.
- **Sanitiser: the core is the authority, the page has a matching copy.** Both rebuild the HTML from tokens; nothing
  of the input is passed through. It runs on every write and again on every read, so a bad value placed straight into
  the database is cleaned before it reaches the page. Output is idempotent. One shared test corpus
  (`src-tauri/tests/note-corpus.json`) is run by the Rust and the TypeScript implementation.
  - **Limits:** input over 800,000 bytes is refused before it is read; the cleaned HTML may be at most 200,000 bytes.
    The scanner never panics on any UTF-8 and runs in linear time.
  - **Allowed:** `p, b, strong, i, em, u, s, strike, ul, ol, li, br`, written lowercase with **no attributes**. Text is
    re-escaped (`& < >` only). Decoded entities: `&amp; &lt; &gt; &quot; &apos; &nbsp;` and valid numeric references
    (not NUL, controls or surrogates); anything else stays literal text (`&copy;` becomes `&amp;copy;`). `div` becomes `p`.
  - **Dropped, text kept:** every other tag (`span`, `a`, `h1`, `img`, ...), every attribute (so no `style`, `href`, `src`,
    `class`, `on*`, `javascript:`).
  - **Dropped with their content (to the matching close tag, or to the end):** `script, style, iframe, object, embed,
applet, svg, math, template, noscript, textarea, title, select, option, head, frameset, noframes, noembed, xmp,
plaintext`.
  - **Dropped entirely:** comments, CDATA, doctype, processing instructions, NUL and other control characters
    (tab and newline stay; `\r\n` becomes `\n`).
  - **Structure repaired:** unclosed tags are closed at the end; a closing tag closes down to its nearest open match and a
    stray one is ignored; `p` cannot contain `p`, `ul`, `ol` or `li` (opening one closes the `p`); an `li` outside a list
    gets an implicit `ul`; text directly inside `ul` or `ol` gets an implicit `li`; nesting deeper than 20 is not opened.
  - **Page side:** the editor's HTML is run through the sanitiser before saving; loading builds DOM nodes from the cleaned
    HTML (no `innerHTML` on a raw string); paste and drop insert plain text only.

- **Result (step 8).** Tests: Vitest 183 to 366, Playwright 380 to 445, Rust 214 to 244 (with `test-hooks` 215 to 245, plus
  the 18 helper tests). UI JS 57.6 KB gzipped. The two sanitisers were compared over 40,209 generated inputs (only the
  depth-19 `li` case differed; fixed, now in the shared corpus of 108 cases). The flush path was checked end to end on the
  test build with `scripts/devtools/note-flush-check.mjs` (`test_query_end_session`: `acked` in about 110 ms with the
  note stored and still there after a restart; a page that does not answer: `timed out` after 2.0 s; a frozen page: `timed
  out`, then it recovers). **Not tested:** a real Windows shutdown or sign-out (WebView2 calls made while Windows waits for
  the answer to `WM_QUERYENDSESSION`) and a real tray Quit.
  - **RAM, release exe (`.test.dev` identifier), real mouse clicks, app plus WebView2, MB, median (worst):**
    idle control, 5 runs: at start 149.3 (154.6), 3 minutes later 146.1 (158.3), idle CPU 0 % (worst 0.46 %);
    empty note, clicked into and out of, 3 runs (two were refused because another window covered the click point; nothing
    was clicked wrongly): 152.3 (152.8) then 148.8 (149.0); a **50 KB note** just opened, 5 runs: 161.7 (168) then 157.7
    (163.1), so about 12 MB above the idle control. Nothing in the note keeps a timer or listener while idle.
  - **Not measured:** typing in the note, and collapsing to the pill with an edited note (the 4.16 low-memory check). On
    the measuring PC Windows would not give the widget the foreground (a hidden window of another program held it), so
    scripted keyboard input was refused, and a scripted mouse click on Hide did not collapse it; Hide through the page's
    debug port works in the real app. `scripts/devtools/memory-step8.ps1` has the actions (`note-typed`, `note-pill`,
    `note-big-pill`, `note-empty-pill`) for a run at the PC.
  - **Optional follow-ups from the performance audit (not built):** a save serialises the note twice and `set_note` sends the
    whole note back; the 500 ms wait has no maximum, so unbroken typing saves only at the next pause.

### 4.11 Minimized pill

- The Hide (–) button collapses the widget to a **360×64 pill** (the native window corner, 8 px; glass): accent circle
  with month (9 px, `NOV`) and day (16 px) in white, today's first event title (14 px / 600) and
  `Today · N events` (12 px), a chevron.
- The first time it appears at the widget's top-right corner; after that it stays **where the user
  last dragged it**. The pill is draggable; a click (not a drag) reopens the calendar **exactly as it
  was** (position, size, view, selected date, scroll, note).
- Implement the pill by resizing the same window (no second WebView).

### 4.12 Tray and startup

- Tray icon: a left click on a widget or pill that other windows cover, fully or partly, brings it to the front; on one
  that is on top it hides it; when hidden it shows what was visible before, in front. Always-on-top windows (taskbar,
  overlays) do not count as covering, since the widget cannot be raised above them. Menu: Open, Launch at login
  (checkbox), Quit.
- The app records its starts and exits (tray Quit, shutdown or sign-out, internal error) in `app.log` in its data
  folder: times and reasons only. A killed process leaves no exit line.
- The app runs until **Quit** from the tray; shutdown or sign-out still ends it. Closing the window never quits.
- Launch at login on by default, **only for the installed release build** (never from dev or test runs), switched on once at
  first run; the user's "off" is remembered. The checkbox reflects both the `Run` value and Windows' own
  `StartupApproved` flag (Settings → Apps → Startup). Only the current user's `Run` value is ever written (`HKCU`,
  never `HKLM`), by the app's own code.
- At login, show the widget ~6 s after start, restored to its last position, size and view.
- At login it appears on top of the other windows **without taking the keyboard focus**, and is not always-on-top:
  any window clicked afterwards covers it. One limit, accepted at step 2: a click in the window
  that already had the focus does not bring it above the widget (Windows reorders windows when the focus moves). No
  mouse hook or polling is used to work around it.
- A window shown without the keyboard focus still gets the blur: the core tells it to look active (`WM_NCACTIVATE`)
  before the hide-and-show wake-up. It never takes the focus.
- Single instance: a second launch shows the running widget.

### 4.13 Motion

**Pill ↔ widget (decided in step 2).** The window cannot grow smoothly: the page lags a resize by a few frames and
the blur Windows draws over the whole window would show the gap. So it is a crossfade of the whole window through an
invisible resize, driven by the Rust core (`shell/transition.rs`): the old view fades out as one card (blur, tint and
content together, 140 ms, `cubic-bezier(.7,0,1,.5)`), the window is resized while fully transparent, the page draws
the new view without an entry animation and reports that it has painted, and the new view fades in (220 ms,
`cubic-bezier(.1,.9,.2,1)`). About 300 ms to open and 440 ms to close. With Windows "Animation effects" off there are
no fades: the same invisible swap with a blank of about 60 to 80 ms. The window stays layered (`WS_EX_LAYERED`) and
the blur stays engaged.

**Hide and show** use the same approach. Hide (tray): fade out, then hide. Show (tray, second launch, the delayed
login start): the window is shown fully transparent, the page draws the view and reports that it has painted, the
glass is woken while it still cannot be seen, and it fades in. With animations off it simply hides, and appears when
painted. A start by hand and dragging are not part of it.

**Threading rule.** The main thread never waits for the page or for a worker. Worker threads never call window
methods (each of those waits for the main thread) and never hold a lock while waiting; opacity changes are posted to
the main thread. A request that arrives during a transition is queued (two tray clicks cancel each other) and applied
when it ends; a transition is never started on top of another. A page that does not report "painted" within 400 ms is
shown anyway and logged. (A lock held across a window call froze the app on rapid tray clicks, found in step 2.)


`popIn .9s cubic-bezier(.2,.9,.25,1)` for the widget/pill appearing; `viewIn .45s` between views;
`rowIn .5s` staggered; toasts slide in. Animate only `transform` and `opacity` (the mockup's
`filter: blur()` in popIn is allowed only if it stays 60 fps on integrated graphics; otherwise drop
the blur). Respect Windows "reduce animations": no motion.

### 4.14 Data layer (decided at step 3)

- **The `chrono` line in `Cargo.lock`** is expected and `chrono` is never built. Tauri's `tauri-utils` uses
  `serde_with`, which names `chrono` as an optional feature, and Cargo lists such a crate in the lock file even when
  the feature is off (every `serde_with` 3.x does this). `deny.toml` bans `chrono`, `chrono-tz` and `rrule`, so
  `cargo deny` fails if one is ever built. `cargo audit` reads the lock file, so it keeps warning that `chrono` is
  unmaintained; that is a warning, not a failure.

- **Files** (in `%LOCALAPPDATA%\app.desktopglasscalendar\`): `calendar.db`, `backups\`, `attachments\<event-id>\`.
  Tests and measurements use only temporary folders or builds with the `.test` / `.test.dev` identifiers.
- **Durability:** WAL, `synchronous=FULL`, foreign keys on, one transaction per change, all database work off the main
  thread.
- **Selected date (decided at step 4):** the app always starts on **today**. The selection is kept while the app runs
  (through the pill and the tray) in the page's memory and is not written to the database; the `selectedDate` setting
  stays in the schema and the commands but the UI neither writes nor restores it.
- **20,000 occurrences per query (decided at step 4):** the cut drops **whole events**, never part of one, the most
  recently created first.
- **Damaged or missing database:** `quick_check` at start. A damaged file is renamed and kept (never deleted), the
  newest good backup is restored, and `app.log` says so. A missing or empty `calendar.db` with backups present is
  treated the same way. If a good backup exists but cannot be restored (for example a full disk), no empty database is
  created; the next start tries again. Nothing is pruned on a start that recovered. A visible message comes with the
  calendar UI (step 4). It shows the restored backup's date and time (the backup file's write time) and says that changes
  made after it may be missing.
- **Database from a newer version:** the app refuses to open it. It only reads the version number, straight from the
  database header and the WAL file without SQLite (even a read-only SQLite connection can create a `-shm` file), and
  closes them. Nothing is created or written, backed up, restored or renamed; data commands return an error; the
  window and tray still work; `app.log` records both version numbers. Step 4 shows a message.
- **Migrations:** numbered SQL files built into the app, tracked with `user_version`, each in one transaction, forward
  only, always after a backup.
- **Backups:** SQLite's backup function, checked after writing; before every migration, and one a day at start (written
  after the database is ready, so it never delays it), keeping the last 7 daily ones and 3 per version from before
  migrations. Backups from a newer app version are never removed. They cover the database only (not attachments) and do not protect against a failed disk.
- **Uninstaller:** "Delete app data" is unticked by default (ticking it also deletes the backups).
- **Attachments (decided at step 5):**
  - The **core** opens the Windows file dialog itself (no dialog plugin, no web file input) and keeps the chosen paths;
    the page gets only a token, name and size, so it can never make the core read a path of its own choosing.
  - Files are copied when the event is saved: into a staging folder first, then into `attachments\<event-id>\` as the
    event is saved. A failed copy saves nothing; Cancel copies nothing. Stored names are cleaned and get a random prefix.
  - At most 100 MB per file and 20 files per event.
  - **Files on network drives and cloud folders are allowed** (decided at step 5). Reading such a file may make Windows
    download it; that is the user's choice of file, not a network feature of the app.
  - A stored or chosen file that is missing at save time is named in the error, and nothing is saved.
  - Files of removed attachments and deleted events are moved to the app's own trash folder and cleared after 30 days,
    so a restored backup can still be repaired. **The cleanup may only ever delete inside that trash folder** (with
    tests for that).
  - A file that could not be moved to the trash at once (locked, or the app stopped) is noted in
    `attachments-pending.txt` before the change is committed and moved at a later start, only if no event refers to it.
    Files nobody noted (for example after a database restore) are left alone.
- **Repeats** (RFC 5545 rules): daily, weekly, monthly, yearly; every N; weekdays for weekly (weeks start on Sunday,
  as in the mockup); ends never, on a date (inclusive) or after N times. The start is always the first occurrence.
  Deleted occurrences still count towards "after N times".
  - **Monthly on the 29th, 30th or 31st skips the months that do not have that date** (as dateutil, Google and Apple
    do); it is never moved to the last day. Yearly on 29 February likewise happens only in leap years.
  - A time that does not exist on a day (clocks jump forward) moves forward by the gap; a time that happens twice
    takes the earlier one. Each occurrence keeps the first one's exact duration.
- **Editing a series:** Save changes the whole series; "Delete this one" removes one occurrence. **Changing the start
  (date, time, time zone or All day) or the repeat rule clears the series' deleted occurrences.** The UI must warn
  before such a save when the series has any (the core reports how many); build the warning with the event editor.

---

### 4.15 Shell helper process (decided after step 6)

The Windows file dialog, opening an attachment and "Show in folder" load Windows shell code that stays in the process.
They run in a short-lived **helper process** so that the memory goes away when it exits.

- The helper is **the same exe** started with `--shell-helper`. It branches off before Tauri, WebView2, single instance,
  autostart, the app log and the database: it never registers autostart, never opens or changes the database, and is
  never blocked by, or forwarded to, the running app (tested).
- **One helper per action**, which does one job and exits.
- **Talking:** only the helper's standard input and output (private pipes): one request, one reply. No sockets, ports,
  named pipes or network use.
- **Open and Show:** the request has the event's id and the stored file name, never a path. The helper finds the data
  folder itself, repeats every check of 4.7 and holds the file while Windows takes it.
- **File dialog:** returns the chosen paths (they can be anywhere) without reading the files; the app turns them into
  tokens as before, so the page still never sees a path.
- If the helper cannot start or crashes, an **error message** is shown (no fallback inside the app) and the widget is
  left usable. If the app quits, an open dialog's helper exits; opened files stay open.
- **RAM measurement** on the release exe, step 6 build against the helper build: five runs per action (dialog, open,
  show), each from a fresh start, read before, 30 s after and 3 min after; median and worst. Report both all child
  processes (as in earlier steps) and the app plus WebView2 only, with the helper and opened programs listed
  separately. Success: 3 min after each action within about 10 MB of the start.
- Scripted runs never log or capture anything from the user's real folders, recent files or Quick Access in the dialog.
- One commit of its own, with no step tag.

**Result (release exe, scripted, five runs per action, all 50 runs succeeded).** Memory added 3 min after the action,
app plus WebView2, MB, median (worst). Runs started at 142 to 145 MB; WebView2 accessibility was forced on so the script
could drive the page, and the dialog browsed a folder of made-up pictures.

| Action | Step 6 build | Helper build |
| --- | --- | --- |
| File dialog | 43.2 (45.8) | 37.3 (39.9) |
| Editor only (control) | 34.9 (37.6) | 35.5 (37.7) |
| Open a file | 21.2 (24.5) | 23.2 (25.4) |
| Show in folder | 21.9 (24.3) | 21.2 (22.3) |
| Summary card only (control) | 22.7 (25.5) | 20.1 (26.4) |

Counting all child processes (the earlier method) gives the same figures except "Open a file" on the step 6 build, 99.0
(101.2), where the opened Notepad was still the app's child.

- **The 10 MB goal was not met.** The controls show that the editor and the card cost that much by themselves.
- What the helper gains: about 6 MB less after the file dialog (step 6 kept about 8 MB beyond the editor's cost and 60
  extra GDI objects; the helper build about 2 MB and none). Open and Show: no measurable difference.
- Kept anyway (decided): third-party shell extensions in the file dialog now run outside the widget.

**Known limits (accepted):**

- A **frozen file dialog** ends only on Quit: its helper has no deadline, because a person may leave the dialog open as
  long as they like. Until then the widget stays disabled and "Attach files" reports that the dialog is already open.
- **A stuck launch slot (very unlikely):** if another part of the app started a process at the exact moment a helper was
  started, that process could keep the helper's output pipe open; the slot would then stay taken until restart, also
  after the 5-minute deadline. After 4 such cases, opening files would report busy.

### 4.16 Memory in the pill and the tray (decided after step 6)

WebView2's **memory usage target** is set to LOW while the shell is the pill or hidden, and back to NORMAL before the
widget is shown again. It is applied after the shell has settled in the pill or hidden (so the fades are not affected)
and before the window comes back. A failed call is logged and never breaks a transition.

- **Measured** (experiment build, real mouse clicks, app plus WebView2, MB, median of 5, 3 minutes after; each case
  started after opening and closing the editor): pill without it 158.0, with it **24.9**; tray 162.0 against **31.7**.
  After reopening and using the editor once more: pill 190.9 against 124.5, tray 189.1 against 119.2. Opening the
  editor stayed at 33 to 37 ms and the card at 50 ms; reopening from the pill took about 30 ms longer (758 against 788
  ms, measured until fully drawn, fade included).
- **What it does and does not do:** it trims the memory out of RAM (the figure the budget counts); **committed memory
  does not fall** (about 219 to 247 MB either way), so it frees RAM for other programs but does not give the memory
  back. Pages that are used again come back.
- **Hand check by the user:** no flicker when collapsing, reopening or hiding, the glass unchanged, reopening feels the
  same, also after about an hour in the pill.
- **Not tested:** reopening after hours in the pill on a slow disk. Not done on the visible widget (see the pre-release
  memory item, option B).

---

## 5. Problems we already hit (do not repeat them)

| Problem in the prototype | Rule for v1 |
| --- | --- |
| Native `<select>`, date and time pickers showed white OS popups with invisible options | Custom themed drop-downs and pickers only (4.2) |
| Drop-down menus stretched or scrolled their container | Menus render in a floating layer/portal (4.2) |
| Scrollbars had arrows and ran past rounded corners | Thin inset scrollbars, no buttons (4.2) |
| Hard-coded white colours broke the White and Japanese themes | Tokens only; lint rule or test that fails on raw `#fff`/`rgba(255,255,255` in themed components |
| A pasted block corrupted the markup and broke every drop-down and the summary's theme | Typed Svelte components, `svelte-check` + tests + visual checks every step; never paste UI as strings |
| Summary card always appeared in the middle | Anchor beside the clicked event; outside click closes (4.7) |
| Widget hid when clicking elsewhere | Never hide on blur |
| Visible resize mark; only one corner resized | Invisible handles on all edges and corners (4.3) |
| Yellow strip on the Tasks note | No strip |
| Delete button was outlined | Red `#d63a40` with white text |
| Visibility / busy fields were confusing | Removed |
| Prototype used a fixed date and Seoul time zone | Real clock, system time zone |
| Claude Code auto-committed and pushed | Ask before every git action (section 0) |
| Project in OneDrive slowed builds and broke `target/` | Keep the repo outside OneDrive; exclude `target/` from Defender |
| Personal email and username leaked via commits and bundle id | GitHub no-reply email; neutral identifier |

---

## 6. Build steps (each needs my approval before and after)

| # | Step | Owner agent | Done when |
| --- | --- | --- | --- |
| 0 | **Setup:** `git init -b main`; scaffold Tauri 2 + Svelte 5 + TS + Vite (no SvelteKit) in this folder; neutral identifier; `.gitattributes` (`* text=auto eol=lf`); `.claude/agents` (section 8); `.claude/settings.json` (git `ask` rules + a post-edit hook running `cargo fmt` / `prettier`); CI workflow (section 7); MIT LICENSE; short README; copy `docs/design/mockup.dc.html` | main + chore-helper | `pnpm tauri dev` opens a blank window; CI green |
| 1 | **Design system:** tokens for 4 themes, fonts (local subsets), base components (IconButton, Button, Input, Checkbox, Dropdown + floating layer, DatePicker, TimeList, Popover, Dialog, Scrollbar CSS, Toast) and a **gallery page** showing every component in every theme | ui-builder | I approve the gallery screenshots in all 4 themes |
| 2 | **Window shell:** frameless transparent widget, system acrylic with Windows' native rounded corner and an opaque fallback, top-right default, drag, 8 resize handles, min/max, never hide on blur, pill mode in the same window, remembered rects, tray, autostart, single instance, login delay | core-engineer | Works on my PC; RAM measured (section 9) |
| 3 | **Data layer:** schema + migrations (calendars, events, exceptions, reminders, attachments, settings, note), typed commands, recurrence expansion (visible range only), time zones, validation, backups before migrations | core-engineer + test-engineer | Rust tests for recurrence, DST, all-day, multi-day, exceptions pass |
| 4 | **Calendar UI:** header, segmented control, Month, Week, Day, footer, quick add | ui-builder + test-engineer | Pixel-checked against the mockup in 4 themes |
| 5 | **Event editor** (4.6) | ui-builder + core-engineer | Create / edit / delete (one / series) / duplicate work; tests pass |
| 6 | **Summary card** (4.7) | ui-builder | Placement and outside-click verified at all positions |
| 7 | **Calendars popover + per-calendar defaults + theme picker** (4.8, 4.1) | ui-builder | Defaults apply to new events; themes switch everything |
| 8 | **Tasks note** (4.10) | ui-builder + security-auditor | Sanitiser tests pass; autosave works |
| 9 | **Notifications** (4.9): present option A vs B with RAM numbers, then build the chosen one | core-engineer | Reminders fire while hidden, after sleep, no duplicates |
| 10 | **Polish:** motion, reduced motion, accessibility, DPI 100/125/150 %, multi-monitor, keyboard (Esc, Ctrl+Enter, formatting keys) | ui-builder + design-qa | Accessibility checks pass |
| 11 | **Release check:** full test run, security audit, performance/RAM audit, design QA, NSIS installer | all reviewers | Section 7 and 9 all green; installer ≤ 10 MB |

Carried over from earlier steps (part of "Done when" for that step):

- **Step 4:**
  - Controls whose features come in later steps (New event, the day `+` buttons, event clicks: steps 5 and 6; Theme and
    Calendars: step 7) are drawn as designed; a click shows the toast "Coming in a later step". Each step replaces its
    own.
  - [x] Show a message when the database was recovered (which backup was restored, or that it started empty) and when
    it is from a newer app version and was not opened (`data_status`, 4.14).
  - [x] Show a notice when a date range is cut off at 20,000 occurrences (`truncated` from `list_occurrences`). The cut
    drops whole events, the most recently created first.
  - [x] Re-measure view switching with drawing included, against the 100 ms target (section 9). The core alone took up
    to 164 ms on unrealistically heavy data at step 3 (about 6 ms with 2,000 events). Step 4 result, release profile,
    worst of 10 rounds: 20 ms with 2,000 events; 115 ms with 2,000 events plus 400 daily series (not realistic).
- **Step 5:**
  - [x] Measure RAM before and after the file dialog was open. If it adds more than about 10 MB, propose running the
    dialog in a short-lived helper process: show the plan and get approval before building it.
    Result (test build): opened and cancelled three times, +1.5 MB; used by hand once (browse, pick a file), 11 MB lower
    70 s after it closed. No helper process.
    **Correction (step 6, release build):** after real use of the dialog the app read 212.6 MB, against 156 to 159 MB
    fresh. The step 5 test-build result does not hold; see the pre-release memory item.
    Later measured with control runs (4.15): most of that was the editor itself; the dialog kept about 8 MB.
  - [x] Before saving a series whose start or repeat rule changed, warn that its deleted occurrences come back
    (`deletedOccurrences` from `get_event`, 4.14).
- **Step 7:**
  - [x] Measure RAM of the Calendars popover, its default-notifications view and the theme picker (release exe, real
    clicks, 5 runs each, 3 min after) and report the idle RAM of the release exe.
    Result (release profile, `.test.dev` identifier, real mouse clicks, app plus WebView2, MB, median (worst) of 4
    successful runs each; one run of each action was refused because another window covered the click point, nothing
    was clicked wrongly; `scripts/devtools/memory-step7.ps1`). Open, wait, close, read 3 min later:
    idle control 142.1 (184.2; one fresh start read 189, the known one-off); **Calendars popover +17.3 (27.4)**;
    **theme picker +12.8 (26.0)**; **defaults view, opened and left again, +25.1 (42.1)**. The growth is in WebView2's
    graphics process, as for the editor and card (4.16). Solid panels without blur did not remove it. A widget used this
    way reads about 160 to 175 MB, over the 150 MB budget, until the low-memory target is applied to the idle visible
    widget (4.16 option B, deferred to the pre-release memory decision).
- **Step 9:**
  - [ ] Enable "Send a test" in the default-notifications view (drawn disabled at step 7).
  - [ ] "Today" stays stale after sleep past midnight until the window gets the focus (the page only has a timer and
    focus / visibility events; not yet tested on a real sleep). Refresh the date and greeting from the core's wake-from-sleep
    and clock-change handling.

At the end of every step run **code-reviewer** on the diff; run **security-auditor** on anything
touching storage, file paths, attachments, the note sanitiser, IPC commands or capabilities; run
**perf-auditor** on anything touching the window, rendering or data loading; run **design-qa** on
anything visible.

---

## 7. Checks (must pass before I'm asked to approve a step)

- Rust (`src-tauri/`): `cargo fmt --all --check`, `cargo clippy --all-targets -- -D warnings`,
  `cargo test`, `cargo audit`, `cargo deny check` (licences + advisories).
- `cargo test --features test-hooks` too: the shell helper's end-to-end tests (4.15) only run in the test build.
- UI: `pnpm check` (svelte-check), `pnpm lint`, `pnpm test` (Vitest), `pnpm test:e2e`
  (Playwright against the Vite dev server with a mocked `api.ts`, screenshots in 4 themes).
- Token rule: a test fails if a themed component contains raw white colours (section 5).
- Bundle: UI JS ≤ 150 KB gzipped; installer ≤ 10 MB (CI fails above).
- CI (GitHub Actions, `windows-latest`) runs all of the above on every push to `main`, plus
  Dependabot for npm, cargo and actions. Because there are no pull requests, CI runs after the push:
  the same checks must already pass locally before I'm asked to commit. If CI fails after a push,
  fixing it is the next task.

---

## 8. Subagents (`.claude/agents/`)

Create these in step 0 (check the current Claude Code docs for the frontmatter format; reviewers
must be read-only: give them only read/search/run-tests tools, never edit tools).

| Agent | Model | Job |
| --- | --- | --- |
| **core-engineer** | opus | Rust: window lifecycle, resize/drag, pill, tray, autostart, SQLite, migrations, recurrence, time zones, reminders scheduler, attachments, IPC commands. Writes Rust tests. |
| **ui-builder** | sonnet | Svelte components, tokens, themes, layout, animations, accessibility. Must match `docs/design/mockup.dc.html` and section 4 exactly. Never edits Rust. |
| **test-engineer** | sonnet | Writes and maintains tests: Rust unit tests, Vitest component tests, Playwright e2e + screenshot tests; adds a failing test first for every bug. |
| **code-reviewer** | sonnet, read-only | Reviews each step's diff: bugs, edge cases (DST, month/year ends, multi-day, repeats with exceptions, empty states), error handling, CLAUDE.md rules. Findings ranked by severity with file:line. |
| **security-auditor** | opus, read-only | Tauri capabilities and CSP, IPC input validation, parameterised SQL only, attachment path handling (no path traversal, copy into app data only), note HTML sanitiser, dependency audits, no network calls. |
| **perf-auditor** | sonnet, read-only | RAM/CPU/startup/bundle budgets (section 9): measures, finds re-render storms, large dependencies, timers that never sleep, leaked listeners, unbounded queries. |
| **design-qa** | sonnet, read-only | Compares screenshots of each view and dialog in all 4 themes against the mockup and section 4: sizes, spacing, colours, radii, fonts, states (hover, focus, selected, empty, error). |
| **chore-helper** | haiku | Renames, formatting, small doc edits, boilerplate. Never touches logic. |

Use `/model opusplan` (Opus plans, Sonnet builds). Use plan mode for every step.

---

## 9. RAM and performance budget

| Metric | Target |
| --- | --- |
| Widget visible (app + WebView2 processes, private working set) | ≤ 150 MB |
| Pill visible | ≤ 150 MB (same window, nothing extra) |
| Hidden (tray only) | WebView2 kept alive; ≤ 150 MB, CPU ~0 % |
| CPU while idle | ~0 % (no polling loops; reminder timer sleeps until the next reminder) |
| Cold start to widget visible | ≤ 1.5 s on a 4 GB laptop |
| Open/close dialogs, switch views | ≤ 100 ms, 60 fps |
| UI JS | ≤ 150 KB gzipped; installer ≤ 10 MB |

How:
- Load only the visible range (month ± 1) from SQLite; expand repeats only for that range.
- Svelte stores scoped per view; no global re-render on every keystroke; debounce autosave.
- Animate only `transform`/`opacity`; limit `backdrop-filter` to small popovers.
- WebView2 stays alive while hidden (measured first; `TrySuspend` or the memory target are added only if hidden CPU or
  RAM misses the target). Destroying the WebView after N minutes hidden is planned for a later version.
- Fonts as local woff2 subsets; no icon libraries; no moment/lodash-style dependencies.
- The reminder scheduler is a single Rust task that sleeps until the next due reminder
  (recomputed on data change, wake from sleep and time-zone/clock change).
- Measure in Task Manager → Details (private working set) including `msedgewebview2.exe` children,
  and report numbers at steps 2, 4, 9 and 11.
- Report the idle RAM of the **release exe** at every step.

---

## 10. Definition of done for v1

Every feature in sections 4.1–4.13 works and matches the mockup in all four themes; nothing from
the "Not in v1" list was built; all checks in section 7 pass; the budget in section 9 is met on a
4 GB Windows 10 laptop and on my PC; the installer installs, upgrades (keeping data) and
uninstalls cleanly; I approved every step.

Required checks before release:

- [ ] **Memory:** the widget measured 146–165 MB on this PC (2560×1600 at 150 %) and grew over 50 open/close round
  trips. Step 4 release build: 152 MB fresh, 174 MB after 50 round trips (pill 137 and 167 MB), idle CPU about 0 %;
  the page's DOM, listeners and JavaScript heap stay flat over 100 round trips. Step 5 release build: 156 MB fresh, 166 MB after 50 round trips
  (pill 139 and 167 MB);
  Step 6 release build: 159 MB fresh, 170 MB after 50 round trips (pill 142 and 172 MB). By hand, one run each:
  **opening an attachment and Show in folder** took a fresh 156 MB to 196 MB, settling at 178 MB; after using the **file
  dialog** the app read 213 MB (237 MB after also opening, 202 MB a few minutes later). Both load Windows shell code
  into the app. To decide: run the dialog and the launches in a short-lived helper process (plan and approval first).
  **Correction (helper measurement, 4.15):** those step 6 figures had no control run. Opening the summary card alone adds
  about 20 to 23 MB and the editor alone about 35 MB, so the growth was mostly the card and editor, not opening a file or
  the dialog (the dialog itself kept about 8 MB). The helper is built.
  **Editor and card memory (investigated; see 4.16):** opening the editor once takes the app from about 142 to 186 MB
  (real mouse clicks, no accessibility; the card to about 160 MB), over budget, and it stays there. Findings:
  - It is **not a leak**: opening the editor 1, 10 and 50 times levels off (two runs: 187 / 205 / 176 and 189 / 212 /
    216 MB); waiting 5 minutes does not bring it down. The level it settles at varies by up to about 28 MB.
  - It is in **WebView2's graphics process** (about 42 MB for the editor, 17 MB for the card; the page process and the
    browser process do not grow), and the cost is in the **panels' drawing layers**: Chromium's own tracing shows the
    drawing images and resources given back after closing and only about 6.5 MB of heap staying, so most of what stays is
    probably held below Chromium (the graphics driver; a guess).
  - **Style changes cannot fix it.** Removing one effect at a time (editor, MB added, median of 5): none 42.8; no
    shadow 43.2; no entry animation 35.1; no dimmed backdrop 48.0; panel not scrollable 31.1; form contents hidden 33.4;
    all four effects removed 24.8. Card: none 14.4; no shadow 5.5; no animation 16.3. Even with everything removed the
    editor adds about 25 MB to an idle widget that already reads about 142 MB.
  - WebView2's low-memory target does release it from RAM (not from committed memory): see 4.16, built for the pill and
    hidden.
  - **Next idea to test, option B:** the same low-memory target on the **idle visible widget**: set it a few seconds
    after the last input and back to normal at the next pointer or key input. Not tried on a visible widget: it needs
    its own measurement and a hand check (flicker, glass, how the first click feels after idle). Expected from the
    measurements: about 30 MB idle, then 110 to 125 MB after using the app again; the widget in use still reads about
    190 MB.
  **Step 7 (popovers):** the Calendars popover, the theme picker and the default-notifications view each add about 13 to
  25 MB (medians; worst runs 26 to 42 MB) 3 minutes after they were opened and closed, again in WebView2's graphics
  process; solid panels without blur did not prevent it. Option B is the likely fix for all panels (editor, card and
  popovers), so it should be tested on the visible widget before release.
  **Step 8 (Tasks note):** release exe, real mouse clicks, 5 runs each, 3 minutes after, app plus WebView2: idle control
  146.1 MB (worst 158.3; idle CPU 0 %), empty note clicked into and out of 148.8, a 50 KB note just opened 157.7 (163.1),
  so a large note costs about 12 MB. **Still to measure before release (not measured at step 8):** typing in the note, and
  the pill with an edited note (to confirm the 4.16 low-memory target still applies and the note flush does not disturb
  the transition). **Why not:** on the measuring PC the widget never became the foreground window, because a hidden
  window of another program (`AsHotplugCtrl`, a vendor hotplug helper) held it and Windows refused our request, so the
  scripted keyboard input was (correctly) refused; and a scripted mouse click on Hide did not collapse the widget,
  although Hide works in the real app (checked through the page's debug port). **How to run them later**, at the PC with
  no other copy of the app open, after `pnpm build:measure`:
  `powershell -File scripts/devtools/memory-step8.ps1 -Exe src-tauri\target-test-measure\release\desktop-glass-calendar.exe
  -Runs 5 -Actions note-typed,note-pill` (the script also has `note-big-pill` and `note-empty-pill`); each run takes about
  4.5 minutes and refuses to start while a copy of the app is running.
  **One fresh start read 189 MB** (an idle control run of the step 7 measurement, against 142 to 146 MB for the other
  idle starts), like the 274 MB one-off below; it settled at 184 MB and was not repeated.
  **One-off reading to keep an eye on:** the first run after building read 274 MB fresh (CPU 1.2 %); the rerun of the
  same exe read 156 MB. Cause unknown. Before release, check whether it levels off, try WebView2's low-memory target for the pill and hidden, and
  decide the final budget.
- [ ] **The 8-hour soak test.**
- [ ] **Reinstall:** uninstall removes the startup value but keeps the settings, so after a reinstall "Launch at
  login" stays off. Decide whether a reinstall should turn it on again, and check what an upgrade install does.
