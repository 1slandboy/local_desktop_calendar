# Desktop Glass Calendar

Read `BUILD_V1.md` first. It is the single source of truth for v1. The visual reference is
`docs/design/mockup.dc.html` (read only; never reformat it).

## Key rules

- **Ask before every git action** (commit, tag, push, merge, rebase, reset, branch, force push) **and
  before any command that changes the index**: `git add`, `git rm` (also `--cached`), `git mv`,
  `git restore --staged`. Show `git diff --stat` and the exact message or command first. One "yes" =
  one action. Read-only commands (`status`, `diff`, `log`, `show`) need no approval. `ask` rules in
  `.claude/settings.json` enforce this, so it does not depend on memory.
- Work on `main` only. One approved step at a time: plan, build, run checks, show results, wait.
  After approval: one Conventional Commit, then tag `step-NN-done`. Never commit with a failing check.
- **Theme tokens only.** Use `rgba(var(--ink), A)` and `var(--fg)`; never raw `#fff` or
  `rgba(255,255,255,...)` in themed UI.
- **No native pickers or selects.** Custom themed Dropdown, DatePicker and TimeList only; menus render
  in a floating layer and never stretch the dialog.
- **RAM budget:** widget or pill <= 150 MB private working set (app + WebView2); hidden (tray only) <= 150 MB;
  idle CPU ~0 %; UI JS <= 150 KB gzipped; installer <= 10 MB.
- The Rust core owns all data and reminders; the UI calls typed commands via `src/lib/api.ts`.
- No real personal data in the repo. Bundle identifier is `app.desktopglasscalendar`.
- **Existing tests are never deleted or weakened silently (permanent rule).** A subagent that removes, shortens,
  skips or loosens an existing test must say so in its report, with the reason. After **every** subagent run the main
  session checks the test counts (unit, browser, Rust) and the diff of existing test files; a lower count or an
  unexplained change is fixed before anything else.
- Reviewer agents are read-only. Stop and ask if the guide is impossible or clearly worse than an alternative.
- **Captures of the app window (permanent rule).** No desktop screenshots without asking first. A
  screen-region capture of the app may only be saved when nothing but the test backdrop window and the
  app window are inside the rectangle. The `capture` action in `scripts/devtools/winctl.ps1` enforces this
  with a z-order check and refuses otherwise; never bypass it. If a capture ever shows anything else (a
  failed guard, a stray window), delete it straight away by its literal path, then fix the cause. Look at
  a capture yourself only after the guard has passed. Captures live in git-ignored folders, never in the repo.

## Checks to run before finishing a step

- Rust (`src-tauri/`): `cargo fmt --all --check`, `cargo clippy --all-targets -- -D warnings`,
  `cargo test`, `cargo test --features test-hooks` (the shell helper's end-to-end tests run only there), `cargo audit`,
  `cargo deny check`
- UI: `pnpm check`, `pnpm lint`, `pnpm test`, `pnpm test:e2e`, `pnpm build && pnpm check:bundle`
