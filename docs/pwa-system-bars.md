# The installed app and a phone's system bars

**Status: the bars follow the phone's scheme (owner request, 2026-12-24). This replaces the dark default of 2026-11-09, which worked around a manifest colour that no longer has to be there.**

## How Android paints them

An app installed from Chrome (a WebAPK) does not draw under the system bars (measured on the owner's phone, 2026-11-09: `innerHeight` 838 against `screen.height` 915, every `env(safe-area-inset-*)` 0), so each bar is a strip painted by Chrome:

- the **status bar** (top) follows the page's `<meta name="theme-color">`;
- the **navigation bar** (bottom) takes the **manifest's `theme_color`** when there is one, reportedly since Chrome 156. That is one fixed colour, wrong in one of the two schemes. **With no `theme_color`, Chrome leaves the bar to the platform's default**, which is light or dark with the phone.

Read in Chromium's source (main, 2026-12-24): `WebappIntentDataProvider.ColorProviderImpl.getNavigationBarColor` returns the theme colour only if the manifest set one (feature `WebAppNavigationBarThemeColor`, on by default), else null: "Without a custom theme color we leave the navigation bar to the platform default". Not established: the exact version it shipped in, and what older versions do (some reports say they painted the bar from `background_color`).

## What we do

- **The manifest has no top-level `theme_color`.** Do not add one back: it is what breaks the bar. A test and `scripts/prod/check.mjs` check it.
- **`root.tsx` has two `theme-color` metas**, one per `prefers-color-scheme`, for the status bar. `lib/theme.ts` and `public/theme-boot.js` rewrite them when the visitor forces a scheme.
- **`color_scheme_dark`** in the manifest holds the dark `theme_color` and `background_color` (w3c/manifest#1207). WebKit implements it (bug 311727); Chrome does not parse it yet (crbug 383165202) and ignores it.
- **`background_color` stays dark** (`#0a0a0a`). It is the splash screen's colour, and one colour for both schemes until Chrome reads `color_scheme_dark`. Without it Chrome's splash is always near-white, a flash at night.
- **The manifest is revalidated on every request** (`vercel.json`: `max-age=0, must-revalidate`; it was cached for a day, and served stale for a week more). A new header does not reach a copy already kept: a phone that had visited the site before 2026-12-24 still installed the app from the old manifest, `theme_color` included, even after a reload, while a preview (another origin, nothing kept) was right. Hence **`/manifest.webmanifest?v=2`** in `root.tsx`, an address no browser has kept. The app stays the same one, its identity is the manifest's `id`. With the present header the number need not change again. There is no service worker. If one is ever added, it must fetch the manifest from the network first.
- **An installed app has no default of its own**: it follows the phone, as a tab does, unless the visitor chose Light or Dark.

## What remains

A visitor who **forces** the scheme opposite to their phone's (Light on a dark phone, or the reverse) still gets a navigation bar in the phone's scheme: Chrome does not paint it from the page. Only an edge-to-edge layout would fix that (`chrome://flags/#web-app-short-edges-cutout-mode`, off by default); the page is ready for it (`viewport-fit=cover` in an installed app, the `--safe-*` tokens, `docs/design-tokens.md`, "Safe area").

## Testing on a phone

Chrome keeps the manifest's colours in the installed app and can take about a day to refresh them after a deploy. To test now: uninstall the app, reload the page once in Chrome, install again. `chrome://webapks` shows the colours Chrome saved; the theme colour should be unset. Then switch the phone between light and dark with System theme on: both bars should follow.

**Before a merge, beside the production app:** install the pull request's preview. It is another origin, so it is another app, with the same name and icon, and the production one stays as it is. Previews are behind Vercel's login, and a browser fetches a manifest without cookies unless told to, so the manifest link in `root.tsx` has `crossorigin="use-credentials"`; without it the login page answers and there is nothing to install.
