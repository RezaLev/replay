# Visual direction v3: "friendly" (Tango-inspired)

Reference: `design/ref-tango-1.png` (app.tango.us workflow page). The layout and behaviour from v2 stay; only the visual language changes from dense dev-tool to friendly, airy, warm.

Measured from Tango: font Apercu 16px base; text `#251f2d`, secondary `#524d59`; card radius 16px with 1px `#e8e6ea` border, no shadow; sidebar = floating light-grey rounded panel; active nav item = grey pill (radius ~12px); buttons radius 10px, 13px/500: primary `#6f26d0` white text, soft `#dec4f3` bg + `#5d1b98` text, outline `#dec4f3` border + `#5d1b98` text; shadow at most `0 1px 2px rgb(0 0 0/.05)`; step numbers in a grey circle; everything light; very generous whitespace.

## Tokens
- Font: **Plus Jakarta Sans** (OFL, humanist geometric, Indonesian foundry), self-hosted variable woff2 in `public/fonts/` with `@font-face` (weights 400–700, `font-display: swap`), fallback `ui-sans-serif, system-ui`. Keep `--mono` only for code, URLs/paths in the inspector, and timestamps.
- Base size 14.5px (body), 13px secondary, 12px labels; line-height 1.55. Titles 22px/600, section titles 16px/600. Letter-spacing 0 (no negative tracking except titles −0.01em).
- Warm greys: `--text #251f2d`, `--text-2 #524d59`, `--text-3 #7a7482`, `--line #e8e6ea`, `--line-2 #f0eef2`, `--fill #f6f5f8` (panels, inputs), `--fill-hover #efedf2`, `--pill #ebe9ee` (active nav), `--bg #ffffff`.
- Accent violet: `--accent #6f26d0`, `--accent-hover #5f1fb5`, `--accent-soft #f1e8fb`, `--accent-softer #dec4f3`, `--accent-text #5d1b98`.
- Status (pastel fills, dark text): ok `#e7f6ec`/`#1d7a45`, bad `#fdecec`/`#b42323`, warn `#fdf3e2`/`#9a5b06`, muted `--fill`/`--text-2`.
- Radii: 10px controls, 12px pills/nav items, 16px cards/tables/dialogs, 24px sidebar panel, 999px badges/avatars/number circles.
- Shadows: none by default; `--shadow-xs 0 1px 2px rgb(0 0 0/.05)` for buttons; `--shadow-pop 0 12px 32px -8px rgb(37 31 45/.18), 0 0 0 1px rgb(37 31 45/.06)` for menus/dialogs/floating controls only.

## Shell
- Page background white. **Sidebar is a floating panel**: margin 12px, radius 24px, background `--fill`, no border, padding 20px 16px; logo larger (wordmark "Replay" 18px/700 with the violet mark). Nav items 40px tall, 12px radius, 14.5px text; hover `--fill-hover`; active = `--pill` background, text `--text`, weight 600 (no shadow, no white). Section labels 12px/600 `--text-3`, normal case (e.g. "Folder saya", not uppercase). Folder colour dots → 10px rounded squares/circles, softer.
- Remove the floating white "sheet" around main (v2 polish): main is plain white, no shadow/radius/margin.
- Top bar: transparent, 64px tall, no bottom border, breadcrumb with chevron separators (›) in `--text-2`, current page `--text` 600. Actions use the button styles below.

## Components
- Buttons: primary violet; secondary = soft (`--accent-softer` bg, `--accent-text`); outline = white with `--accent-softer` 1px border + `--accent-text`; ghost/icon = transparent, hover `--fill`. Height 36px, padding 0 14px, radius 10px, 13.5px/500. Hover darken slightly, active scale .98, focus ring `0 0 0 3px rgb(111 38 208/.22)`.
- Inputs/selects/search: `--fill` background, no border, 40px tall, radius 10px; focus white bg + violet ring.
- Segmented control: `--fill` track radius 12px, active segment white with `--shadow-xs`.
- Tabs: text tabs with 2px violet underline on the active tab, 14.5px.
- Cards/stat cards: white, 1px `--line` border, radius 16px, padding 20px, no shadow. Stat numbers 26px/600.
- Tables: wrap in a 16px-radius bordered card; header 12.5px/500 `--text-3` with plenty of padding, no fill; rows 60px, dividers `--line-2`; hover `--fill`; title cell 14.5px/600 with secondary line 13px `--text-2` (sans, not mono).
- Badges: pill, pastel fill, 12.5px/500, no dot (or a tiny dot), no border.
- Number circles (steps list, report IDs): 28px circle `--fill`, 13px/600 `--text-2`; active = violet bg, white.
- Menus: white, radius 14px, `--shadow-pop`, items 36px radius 10px, hover `--fill`. Dialogs: radius 20px, `--shadow-pop`, generous 24px padding, backdrop `rgb(37 31 45/.35)` + 2px blur, fade/scale-in.
- Avatars: circles with pastel background + darker initial (derive colour from the existing logic, just softer).

## Player (light, Tango-like)
- Left Langkah pane styled like the sidebar panel (`--fill`, radius 20px, inset 12px) with Tango-style list: number circle + step text 14.5px, rows ~48px, active row `--pill` background radius 12px; red error dot kept.
- Centre stage **light**: `--bg` white/`--fill` background, video inside a white card with 1px `--line` border, radius 16px, overflow hidden (native controls kept). Timeline below in a white rounded card: track `--fill`, step ticks `--text-3`, request markers amber, error markers red, playhead violet with white ring; time labels 13px tabular.
- Inspector: white, tabs as above, rows 44px with rounded hover, method as small pastel badge, path in mono 12.5px, status coloured text.

## Login
- Left form on white; inputs as above; big friendly title 28px/700. Right panel: soft lavender gradient (`--accent-soft` → white) instead of dark, with the preview card white, rounded 20px, bordered. Text dark.

## Motion
Keep v2 transitions/animations (160ms, reduced-motion respected). No floating sheet fade transform (avoid transform on `.app-main` children; use opacity only).

## Addendum: library page like Tango "Team Library" (ref `design/ref-tango-2-library.png`)
- **Big serif page title in the content area** (not only in the top bar): e.g. "Semua rekaman" / folder name / "Arsip rekaman" / "Tempat sampah" / "Pengguna & akses" / "Pengaturan" / "Panduan", 36px, serif display font **Source Serif 4** (OFL, self-hosted woff2 in `public/fonts/`, weight 500–600), `--text`. Top bar becomes minimal (breadcrumb small, actions right). Subtitle under the title in `--text-2`.
- **Library default view = card grid** with a view toggle "Tampilan: Kartu / Daftar" (ghost button with icon, persisted in localStorage). The existing table remains as the "Daftar" view; nothing is removed.
  - Grid: `repeat(auto-fill, minmax(260px, 1fr))`, gap 20px.
  - Card: white, 1px `--line` border, radius 16px, overflow hidden, hover lifts slightly (`translateY(-2px)` + `--shadow-xs`, 160ms). Top: 16:10 thumbnail (existing poster/video-frame logic, `object-fit: cover`, `--fill` placeholder with a play glyph). Bottom padding 16px: title 15px/600 one line ellipsis; row with owner avatar (circle 24px) + date (13px `--text-2`) on the left and status badge + small badges (Dibagikan / Publik) on the right; ⋯ menu button top-right of the card overlaying the thumbnail (white circle, visible on hover/focus, always visible on touch), hidden for read-only items as today.
  - Whole card opens the player (real button/link inside, stretched); ⋯ must not open. Keyboard accessible (Enter/Space), same accessible names as the table rows ("Kelola rekaman …" for the menu button).
- **Toolbar** like Tango: left ghost buttons "Tampilan" and the status filter (keep Semua/Berhasil/Gagal segmented or a ghost "Filter" dropdown — keep the counts), search field, sort; right an outline button "Folder baru" (calls the existing add-folder action).
- Stats strip stays but lighter: 4 compact soft cards above the toolbar, or collapse into one subtle row — keep the data.
- Sidebar like Tango: workspace header row (logo + "Replay" + chevron), an outline button "Folder baru" below it (existing add-folder action), nav items with icons, thin dividers between groups, Pengaturan as a nav item. Keep all existing sections/links and accessible names (buttons named /^Semua rekaman/, "Pengguna & akses", folder buttons named /^<folder name>/).
