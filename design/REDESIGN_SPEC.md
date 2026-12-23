# Replay UI/UX redesign: implementation spec (v2, after advisor review)

Visual reference: `design/redesign-mockup.html` and `design/mock-1-library.png`, `mock-2-player.png`, `mock-3-admin.png`, `mock-4-login.png`. **The mockup is illustrative. Where it shows data or features the app does not have (branch, commit, browser, "Flaky", per-step pass/fail, "Laporan PDF" in player, "Upload rekaman", Info tab, request detail pane), this spec wins: do not build them.**

## Direction (decided)
Professional developer tool. Linear-style look: neutral zinc greys, one restrained indigo accent, 13px base text, compact rows, 6–8px radii, 1px borders instead of shadows and cards-in-cards. Light theme; the video stage is dark. Library = dense table. Player = 3-pane workspace (steps | video + timeline | inspector). Admin = members table + policy side panel. Login = split layout.

## Hard rules for every agent
1. **Behaviour must not change.** Keep every feature, handler, prop, API call, route, deep link, keyboard shortcut, dialog, toast, and permission rule (owner full access, `shared` read-only, `admin` read-all but no mutation of others' resources). Visual + layout refactor only.
2. **Do not change exported component names or prop signatures** unless your task explicitly says so (other agents work in parallel against them).
3. **No new dependencies.** React 19 + plain CSS. Icons: extend `src/icons.tsx` with inline SVG.
4. **Only real data.** Run fields: title, reportTitle, status, startedAt, duration, video, eventCount, noteCount, shareVisibility, shareExpiresAt, access, ownerEmail, archivedAt. Derived values (counts, pass rate, error markers from network status ≥ 400 / console level error) are fine.
5. Indonesian copy, same tone as today.
6. Edit **only the files you own** (below). Do not touch `server/`, `workers/`, `tests/`, `scripts/`.
7. New shared primitives use the `ui-` prefix (`ui-btn`, `ui-badge`, `ui-tabs`, `ui-menu`, `ui-table`, `ui-dialog`…) so they never collide with legacy class names (`.tabs`, `.tab`, `.record-dropdown`, `.dialog-head` already exist).
8. Before finishing run `npm run typecheck` and `npm test`. If an error is in a file you do not own (another agent is mid-edit), report it rather than fixing it. Do not commit.
9. Final report: files changed, any behaviour you could not preserve, anything left for review.

## Design tokens (`src/styles/tokens.css`)
```
--bg:#fbfbfc --panel:#ffffff --sunken:#f4f4f6 --line:#e6e6ea --line-2:#efeff2
--text:#18181b --text-2:#52525b --text-3:#8b8b94
--accent:#5b5bd6 --accent-soft:#eeeefc --accent-text:#4646b8
--ok:#1f9d55 --ok-soft:#e8f6ee --bad:#d93f3f --bad-soft:#fdeeee --warn:#c27c0e --warn-soft:#fdf5e6
--stage:#0e0e11 --r:8px --r-sm:6px
--font: Inter,"SF Pro Text",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif
--mono: "JetBrains Mono","SF Mono",ui-monospace,Menlo,monospace
```
Type: 13px body, 12px secondary, 11.5px labels and table headers, 20px page title (650), 24px login title. Controls 30px high (login inputs 38px). Focus ring `0 0 0 3px rgb(91 91 214 / .18)` + accent border, always visible on keyboard focus. Status is text + colour, never colour alone: passed → "Berhasil" ok, failed → "Gagal" bad, skipped → "Dilewati" muted, unknown → muted.

---

## Phase 1: foundation, shell, CSS split (ONE agent, runs first)
Owns: `src/main.tsx`, `src/Sidebar.tsx`, `src/Library.tsx` (**only** to remove its own `<Sidebar>` + app wrapper and receive layout from `main.tsx`), `src/routes.ts`, `src/icons.tsx`, `src/Toast.tsx`, `src/style.css`, `src/library.css`, new `src/styles/*`, `src/TopBar.tsx` (new).

1. **Tokens + primitives:** create `src/styles/tokens.css` and `src/styles/ui.css` (`ui-btn` + `-primary/-ghost/-icon/-danger`, `ui-badge` + `-ok/-bad/-warn/-muted/-accent` with leading dot, `ui-input`, `ui-seg`, `ui-tabs`, `ui-table`, `ui-menu`, `ui-dialog` keeping the existing fixed header / scrolling body / footer behaviour, `ui-avatar`, `ui-kbd`, `ui-empty`, `ui-skeleton`, `ui-callout`). Import from `main.tsx`, `login.tsx` is NOT yours: instead export an `src/styles/index.css` that imports tokens + ui so 2D can import it.
2. **Split legacy CSS without changing it:** unminify and move existing rules into per-area files that later agents own: `src/styles/shell.css` (sidebar, top, layout, toast), `src/styles/library.css` (library, folder, report, recording-manage dialogs), `src/styles/player.css` (`.workspace`, `.recording`, `.steps`, `.inspector`, `.logs`, request detail dialog…), `src/styles/admin.css` (admin, settings, guide, share-users), `src/styles/auth.css` (login, share page). Remap old variables (`--primary`, `--ink`, `--muted`, `--line`, `--radius`…) to the new tokens so un-migrated screens already look coherent. Keep `src/style.css` / `src/library.css` as thin files that `@import` the split files (so existing imports in Admin/Settings/Guide/login/share keep working); the page agents will switch their own imports.
3. **App shell in `main.tsx`:** one shell for every signed-in page: 240px sunken sidebar + main column. Remove the duplicate `<Sidebar>` from `Library.tsx`; pass `selected`/`homeActive` state from `main.tsx` (Library still reports folder/tab changes through its existing callbacks).
4. **Sidebar:** workspace header with logo, search field with ⌘K hint that focuses the library search input (add a simple shared way, e.g. a DOM id; no command palette). Nav: Semua rekaman, Panduan. Sections: **FOLDER SAYA** (+ button, colour dot derived from folder id, count, existing ⋯ menu), **DIBAGIKAN KE SAYA**, **SEMUA PENGGUNA** (admin only, owner email as secondary text), **ADMIN** (Pengguna & akses). Bottom user block: avatar, email, role label, Pengaturan, logout. **Keep the mobile drawer** (`Sidebar.tsx` hamburger/overlay).
5. **`TopBar` component** (`src/TopBar.tsx`): 48px bar with `back?`, `crumbs` (array), `title`, `badge?` (ReactNode), `meta?` (ReactNode), `actions?` (ReactNode). Use it in `main.tsx` for the player header (currently `main.tsx` ~341-355: keep `headingActions` from `RecordingDropdown` exactly as wired today) and for Settings/Admin/Guide pages. Export it so Library and share pages can use it.
6. Do not restyle page internals beyond what the token remap gives for free.

## Phase 2: pages (FOUR agents in parallel, after Phase 1)
Each agent switches its components' CSS import to its own `src/styles/<area>.css` and rewrites that file. Use `ui-*` primitives; do not redefine tokens.

### 2A Library: owns `Library.tsx`, `Report.tsx`, `FolderDialog.tsx`, `RecordingManage.tsx`, `src/styles/library.css`
- Header via `TopBar`: crumb + "Semua rekaman" / folder name / "Arsip rekaman" / "Tempat sampah". Actions: Arsip and Sampah toggles (existing), "Kosongkan sampah" when in trash, Ekspor menu (`ExportMenu`) in folder Skema view.
- Folder view keeps its **Rekaman / Skema** tabs (use `ui-tabs`); Skema renders `Report` restyled as a `ui-table`.
- Stats strip (4 cells, derived from runs in the current view, hidden when empty): Rekaman, Tingkat keberhasilan (+ mini bar of the last 10 runs), Gagal, Rata-rata durasi.
- Toolbar: client-side status segmented filter **Semua / Berhasil / Gagal** (counts), search input (keeps current matching on title + project name + path; give it the id Phase 1 uses for ⌘K), client-side sort Terbaru / Terlama / Durasi.
- Table: poster thumbnail 56×34 (existing poster/video logic), Skenario (title + project path mono), Status badge (incl. Dilewati), Folder (+ "Dibagikan" badge for `access==='shared'`, + "Publik" badge with expiry tooltip as today), Event, Catatan (blank when 0), Durasi, Pemilik (avatar, only when `access!=='owner'`), Waktu (relative, absolute in title), ⋯ existing menu (hidden for read-only). Row click opens player; ⋯ does not. Rows keyboard focusable, Enter opens.
- Empty, loading skeleton and error-with-retry states. Restyle all dialogs (folder create/rename/delete/share, manage recording, empty trash) with `ui-dialog`. `RecordingDropdown` keeps its props.

### 2B Player: owns `Player.tsx`, `src/styles/player.css`
- Full-height 3 panes under the TopBar: left 300px **Langkah**, centre dark stage, right 400px inspector. Below 1200px inspector stacks under the video.
- Langkah list: number/active indicator as today, step name, time in mono, active step accent inset bar, inline notes + note editor exactly as today (add/edit, Esc, ⌘/Ctrl+Enter). Add a small red dot on a step when a network error (status ≥ 400) or console error happens between it and the next step (derived). Disabled when no video, as today. Keep the "waktu perkiraan" notice.
- Centre: video on dark stage (keep native `controls`), and **below it a custom timeline** with: step ticks, red markers for errors, amber markers for network requests, playhead synced to `now`, click to seek; current/total time in tabular numbers. Empty-video state restyled.
- Inspector tabs: **Network (count) and Console (count, errors in red)** only. Search + Error toggle as today. Rows: method/level, path mono ellipsis, status coloured, time; rows before the playhead dimmed, the row nearest the playhead highlighted. Click seeks, eye opens the **existing detail dialog** (keep copy buttons), restyled.
- Keep shortcuts (Space, ← →, [ ], k) and `#t=` / `#step=` deep links. `Player` props unchanged (`share.tsx` and `main.tsx` use it, including the `topbar` prop).

### 2C Admin & Settings: owns `Admin.tsx`, `Settings.tsx`, `Guide.tsx`, `ShareUsersBox.tsx`, `src/styles/admin.css`
- Admin page "Pengguna & akses": client-side tabs **Pengguna / Menunggu aktivasi / Diblokir** (counts from user status) and **Pendaftaran** (mode + allowlist). Keep user search.
- Members `ui-table`: avatar + email (+ "(Anda)") + joined date or block reason, Peran badge, Status badge, ⋯ `ui-menu` with all existing actions (ubah peran, aktifkan manual, reset sandi inline form, blokir with reason inline form, buka blokir, hapus). Destructive items red; existing confirmations; anti-lockout and other API errors inline.
- Add user: existing form (incl. `requireActivation` checkbox) inside `ui-dialog`, opened by "+ Tambah pengguna" in TopBar actions. If the API answers 503, show a `ui-callout` warn explaining email is not configured and suggesting direct activation (no new endpoints).
- Pendaftaran: mode as three radio cards (Hanya allowlist / Terbuka / Ditutup) + allowlist editor (pattern + note fields, Tambah, rows with Domain/Email badge, note, remove).
- Settings: profile card + role badge, change password, API keys table (incl. revoked keys), storage usage card. Guide as a docs page (max-width 760px, readable code blocks).
- ShareUsersBox: email input + recipient list, same style as allowlist rows.

### 2D Auth & public share: owns `login.tsx`, `share.tsx`, `src/styles/auth.css`
- Import `src/styles/index.css` + `auth.css`.
- Split layout: left form (logo, title, subtitle, Masuk/Daftar `ui-seg`, fields, primary button, "Lupa kata sandi?" in the password label row), right dark panel with a short value line and a static decorative preview list (no API calls). Hidden below 900px.
- Keep all modes: login, register, forgot, reset (`?mode=reset&token=`), activate (`?mode=activate&token=`), resend activation, first-admin setup, rate-limit messages. Errors/info inline.
- `share.tsx`: only restyle the page frame plus loading/error cards; the player itself comes from 2B.

## Phase 3: review (orchestrator + advisor)
Typecheck, tests, rebuild Docker app (`http://127.0.0.1:13000`), screenshot each page (owner, shared read-only, admin views; mobile width), keyboard check, compare to mockup → fix list → targeted Sonnet fix pass.
