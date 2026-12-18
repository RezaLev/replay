# Visual direction v4: shadcn/ui styling

Supersedes the visual language in TANGO_DIRECTION.md. **Layout, routes, behaviour, components and accessible names stay exactly as they are.** This is a token and CSS restyle only.

Approach: replicate the look of shadcn/ui (new-york v4, "neutral" base with the official "violet" theme primary — user wants to keep purple) in our plain CSS (`src/styles/*.css`). No Tailwind, no Radix, no new npm dependencies. The `ui-*` primitives map 1:1 onto shadcn components.

## Tokens (src/styles/tokens.css), light theme only

```css
--background: oklch(1 0 0);
--foreground: oklch(0.145 0 0);
--card: oklch(1 0 0);            --card-foreground: oklch(0.145 0 0);
--popover: oklch(1 0 0);         --popover-foreground: oklch(0.145 0 0);
--primary: oklch(0.205 0 0);     --primary-foreground: oklch(0.985 0 0);
--secondary: oklch(0.97 0 0);    --secondary-foreground: oklch(0.205 0 0);
--muted: oklch(0.97 0 0);        --muted-foreground: oklch(0.556 0 0);
--accent: oklch(0.97 0 0);       --accent-foreground: oklch(0.205 0 0);
--destructive: oklch(0.577 0.245 27.325);
--border: oklch(0.922 0 0);      --input: oklch(0.922 0 0);   --ring: oklch(0.708 0 0);
--radius: 0.625rem;  /* lg = radius, md = radius-2px, sm = radius-4px, xl = radius+4px */
--sidebar: oklch(0.985 0 0);     --sidebar-foreground: oklch(0.145 0 0);
--sidebar-accent: oklch(0.97 0 0); --sidebar-accent-foreground: oklch(0.205 0 0);
--sidebar-border: oklch(0.922 0 0);
/* status (custom vars, shadcn-style): */
--success: oklch(0.627 0.17 149);  --warning: oklch(0.769 0.165 70);
```
Shadows: `shadow-xs` = `0 1px 2px 0 rgb(0 0 0 / .05)`, `shadow-sm` = `0 1px 3px 0 rgb(0 0 0/.1), 0 1px 2px -1px rgb(0 0 0/.1)`, `shadow-md` = `0 4px 6px -1px rgb(0 0 0/.1), 0 2px 4px -2px rgb(0 0 0/.1)`, `shadow-lg` = `0 10px 15px -3px rgb(0 0 0/.1), 0 4px 6px -4px rgb(0 0 0/.1)`.
Map the existing token names onto these. Keep the old names as aliases where the CSS already uses them, so nothing breaks. No brand colour gradients and no tinted (warm or violet) neutrals: everything is the zinc/neutral grey. Accent colour is used only for status.

## Typography
- Font: **Geist** (variable, OFL) for UI and **Geist Mono** for code, timestamps, URLs and durations. Self-host the woff2 (latin + latin-ext) from the Fontsource npm tarballs `@fontsource-variable/geist` and `@fontsource-variable/geist-mono` into `public/fonts/`, together with the OFL license, the same way Plus Jakarta Sans was added. Remove Plus Jakarta Sans and Source Serif 4 files and their @font-face rules.
- No serif. `PageTitle` h1: 24px/1.2, weight 600, tracking -0.025em. Section headings 16px/600. Body 14px. Muted descriptions 14px `--muted-foreground`. Table and meta 13–14px. Labels 14px/500.

## Components (match shadcn exactly)
- **Button** `ui-btn`: h 36px (sm 32, icon 36×36), px 16 (sm 12), radius md, 14px/500, gap 8, icon 16px.
  - default: primary bg; hover 90%.
  - outline: bg background, border, shadow-xs; hover accent.
  - secondary: secondary bg.
  - ghost: transparent; hover accent.
  - destructive: destructive bg, white text.
  - Focus: `box-shadow: 0 0 0 3px color-mix(in oklch, var(--ring) 50%, transparent)` plus border ring colour.
  - Disabled: opacity .5.
- **Input/Select/Textarea**: h 36, radius md, border `--input`, bg transparent, shadow-xs, px 12, 14px. Same focus ring. Placeholder muted-foreground.
- **Badge**: radius md (not pill), px 8, py 2, 12px/500.
  - Variants: default (primary), secondary, outline, destructive.
  - Status badges: outline variant plus a 6px coloured dot (success, destructive, warning).
- **Card** (`.card`, library cards, stat tiles, panels): bg card, border, radius xl, shadow-sm. Header padding 24, content gap 24. Stat tiles: small muted label 14px, value 24px/600 tabular-nums.
- **Tabs / segmented** (`ui-tabs`, `ui-seg`): track bg muted, radius lg, p 3px, h 36. Trigger radius md, 14px/500, muted-foreground. Active trigger: bg background, foreground text, shadow-sm.
- **Table** (`ui-table`): wrapped in a bordered radius-xl container (or plain, as in shadcn data-table). Header h 40, 14px/500, foreground colour (not uppercase). Cells p 8 / px 12. Rows border-b; hover bg `muted/50`; selected `muted`.
- **Dropdown menu** (`ui-menu`): bg popover, border, radius md, p 4, shadow-md, min-width 8rem. Item h 32, px 8, radius sm, 14px; hover/focus bg accent. Separator 1px border with -4px x margin. Destructive item uses the destructive colour.
- **Dialog** (`ui-dialog`): overlay `rgb(0 0 0/.5)`, no blur. Content bg background, border, radius lg, shadow-lg, p 24, max-w 512 (keep larger where the dialog needs it). Title 18px/600, description 14px muted. Footer buttons right-aligned, gap 8. Fixed header, scrollable body and footer stay.
- **Sidebar** (shadcn sidebar-07 look): bg `--sidebar`, border-r sidebar-border, width 256 (collapsed icon rail 48).
  - Group label 12px/500 muted, h 32.
  - Menu item h 32, px 8, radius md, 14px; hover and active bg sidebar-accent; active weight 500.
  - Header with app mark plus name; footer with the user (avatar 32 radius lg, name and email truncated).
- **Topbar**: h 56 (desktop) with a bottom border, bg background, and a sidebar toggle ghost icon button with a vertical separator (as in shadcn dashboard-01). ⌘K search trigger: outline input look with muted text and a `ui-kbd` on the right.
- **Kbd**: bg muted, h 20, px 4, radius sm, 12px/500, muted-foreground, font-sans.
- **Avatar**: rounded-full, bg muted, 12px/500 initials.
- **Skeleton**: bg accent, radius md, pulse.
- **Callout/alert**: border, radius lg, p 16, 14px. Destructive variant uses destructive text.
- **Empty state**: dashed border radius xl, centred, muted icon in a 40px muted rounded-lg box, title 16/600, description muted.
- **Tooltip** (if any): bg primary, primary-foreground text, 12px, radius md, px 12, py 6.

## Page specifics
- **App background**: `--background` white everywhere. The content area is white; it is not a grey canvas with floating cards. Cards are defined by border plus shadow-sm.
- **Player**: video frame on a black bg with radius lg. Langkah list items look like sidebar menu items (h 32+, radius md, hover accent, active accent plus 500). Timeline track h 6 bg muted radius-full, progress bar primary, markers small. Inspector tabs use the tabs track style.
- **Login / auth**: centred card max-w 384, shadcn login-01 look: title 24/600, muted description, fields with gap 24, full-width default button, links underlined with offset 4.
- **Library cards (grid view)**: thumbnail radius lg inside a card with p 0 and an overflow-hidden top.
- Transitions: 150ms on colours and box-shadow only. No transforms or lifts on hover. No gradients.

## Hard rules
- Do not change any accessible name, role, label text, route, localStorage key or keyboard shortcut. E2E (`~/playwright-mcp-test/replay-rbac/rbac.spec.ts`) must keep passing.
- Do not change TSX structure unless a class hook is missing. Prefer CSS-only.
- The public share page (share.tsx) and login/auth pages (login.tsx) must be restyled consistently too.
- Contrast: muted-foreground on white must stay ≥ 4.5:1 (oklch .556 ≈ #737373 is fine).
- Mobile (390px): drawer sidebar, same tokens.
- Run `npm run typecheck`, `npm test` and `npx vite build`; all must pass.

---

## v5 addendum: smooth, modern, friendly (overrides the values above where they conflict)

Feedback: "lebih smooth, modern, friendly". Keep the shadcn component anatomy and the violet primary, but soften the whole surface. Same hard rules (no layout/behaviour/accessible-name changes, no new dependencies, E2E must pass).

**Surfaces and colour**
- App canvas: very light violet-grey `oklch(0.985 0.004 293)` behind content. Cards, tables, the player panes and dialogs stay white on top of it, so content "floats" softly. The sidebar uses the same canvas tone with no hard border (a hairline at most `oklch(0.93 0.006 293)`).
- Neutrals get a faint violet hue (chroma 0.003–0.01, hue 293) instead of pure grey: border `oklch(0.93 0.008 293)`, muted `oklch(0.967 0.006 293)`, muted-foreground `oklch(0.52 0.02 293)` (keep ≥ 4.5:1 on white and on the canvas).
- Status colours as soft pills: tinted background (12–14%) + darker text, no outline border.

**Shape**
- `--radius: 0.875rem`. Buttons and inputs radius 10px, cards/panels/dialogs 16px, menus 12px with 8px items. Badges, segmented tabs and filter chips fully rounded (pill).
- Height: buttons/inputs 38px; sidebar items 36px.

**Depth**
- Softer, larger, low-opacity shadows: card `0 1px 2px rgb(24 16 48/.04), 0 4px 16px -4px rgb(24 16 48/.06)`; popover/menu `0 8px 24px -6px rgb(24 16 48/.12), 0 2px 6px rgb(24 16 48/.05)`; dialog `0 24px 48px -12px rgb(24 16 48/.18)`.
- Primary button: subtle violet glow `0 1px 2px rgb(91 33 182/.2), 0 4px 12px -4px rgb(124 58 237/.35)`; hover slightly darker violet. No gradients.
- Focus ring: 3px violet at 25% opacity + violet border.

**Motion** (everything wrapped in `@media (prefers-reduced-motion: no-preference)`)
- Default transition 180ms `cubic-bezier(.2,.8,.2,1)` on colour, background, border, shadow, transform.
- Cards/library grid items: hover lift `translateY(-2px)` + deeper shadow. Table rows: background fade only.
- Menus and popovers: fade + `scale(.97)→1` from their origin, 140ms. Dialogs: overlay fade, content fade + `translateY(8px)→0` + `scale(.98)→1`, 200ms. Overlay `rgb(24 16 48/.35)` with `backdrop-filter: blur(2px)`.
- Page content fades in (opacity + 4px rise, 220ms) on route change. Use a CSS animation on the main content container (no JS needed).
- Segmented/tabs: the active indicator background animates (transition on background/shadow is enough).
- Skeletons: soft shimmer gradient instead of pulse.
- Sidebar collapse already animates; keep it.

**Friendly details**
- Active sidebar item: violet-soft pill with violet-700 text and violet icon. Hover: canvas-darker pill.
- Empty states: a 48px violet-soft rounded-2xl icon tile, title 16/600, friendly one-line description, primary action if one exists already.
- Stat tiles: icon in a small violet-soft tile next to the label; values 28px/600.
- Player: active step row violet-soft with a 3px violet left accent inside the pill. Video frame radius 16 with the soft card shadow; timeline in a white card.
- Login: form sits on a white card (radius 20, soft shadow) over the canvas; the right panel uses a gentle violet-tinted surface `oklch(0.97 0.02 293)`.
- Avatars: violet-soft background, violet-700 initials.
- Scrollbars: thin, rounded, muted thumb.
