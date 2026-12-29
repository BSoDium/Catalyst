import { Analytics } from "@vercel/analytics/react";
import { MotionConfig } from "motion/react";
import { useEffect } from "react";
import { isRouteErrorResponse, Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router";
import type { Route } from "./+types/root";
import { ErrorPage } from "~/components/error-page";
import { NavProgress } from "~/components/nav-progress";
import { PageNavScrim } from "~/components/nav-scrim";
import { Navbar } from "~/components/navbar";
import { NotFoundPage } from "~/components/not-found-page";
import { SkipLinks } from "~/components/skip-links";
import { noteVisit } from "~/globe";
import { armAudioUnlock } from "~/lib/audio-unlock";
import { xmasNow } from "~/lib/xmas";
import { getProjection } from "~/lib/content.server";
import { countEntries } from "~/lib/entries";
import { THEME_COLORS } from "~/lib/site";
import { getSiteUrl } from "~/lib/site.server";
import "./app.css";

// The icons: a vector favicon that follows the colour scheme, the classic .ico for what ignores it, the home-screen icon, the manifest.
// The files are in public/ (drawn by scripts/brand/build.mjs); nothing here is fetched from another origin.
export const links: Route.LinksFunction = () => [
  { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
  { rel: "icon", href: "/favicon.ico", sizes: "48x48" },
  { rel: "apple-touch-icon", href: "/apple-touch-icon.png", sizes: "180x180" },
  // (with the cookies: a preview deployment is behind Vercel's login, and a browser asks for a manifest without them, so the preview could not be installed; `?v=2`: an address no browser has in its cache, where the first manifest may stay for 8 days: docs/pwa-system-bars.md)
  { rel: "manifest", href: "/manifest.webmanifest?v=2", crossOrigin: "use-credentials" },
];

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        {/* (`viewport-fit=cover` is added by /theme-boot.js in an installed app only: edge to edge under the system bars; a tab of a browser keeps the safe area, as a notch in landscape would otherwise cover its sides) */}
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        {/* The browser's own UI (address bar, status bar) takes the page colour of the visitor's scheme. */}
        <meta name="theme-color" content={THEME_COLORS.light} media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content={THEME_COLORS.dark} media="(prefers-color-scheme: dark)" />
        {/* The visitor's chosen scheme (#507), on the root before the first paint: a file of ours (the page's CSP allows no inline script without the nonce). It blocks the parse for a few lines. */}
        <script src="/theme-boot.js" />
        <Meta />
        <Links />
      </head>
      <body>
        <SkipLinks />
        <div id="app">
          <PageNavScrim />
          <Navbar />
          <NavProgress />
          {children}
        </div>
        <ScrollRestoration />
        <Scripts />
        {/* Vercel Web Analytics: cookieless page views (no consent banner needed). The script is first-party (`/_vercel/insights/script.js`, the host serves it), so the CSP's `'self'` already allows it and the beacons. Renders nothing; injects the script on the client only. */}
        <Analytics />
      </body>
    </html>
  );
}

/** `siteUrl` is the origin every canonical and Open Graph URL is built on (`CATALYST_SITE_URL`): the routes' `meta` reads it from here, so the server and the client agree. */
export async function loader() {
  // `hasCareer`: the header, the home page's list and the search show the career page only while the projection has a career document.
  const projection = await getProjection();
  // `counts`: how many entries each section holds, for the phone header's Sections sheet.
  return { siteUrl: getSiteUrl(), hasCareer: projection.career !== undefined, counts: countEntries(projection) };
}

/** The site origin and whether there is a career never change while the app runs: no navigation (a `?view=full` toggle, a filter chip, a tag link) reloads them. */
export function shouldRevalidate() {
  return false;
}

export default function App() {
  // A one-bit note on this device that the site was visited (what lets the home screen's rare easter egg know a return; never sent anywhere).
  useEffect(noteVisit, []);
  // (the `?xmas` sleigh bells: the first gesture on the site, on whatever page, unlocks the sound for the software page's picture, which comes later; iOS needs it)
  useEffect(() => {
    if (xmasNow()) armAudioUnlock();
  }, []);
  // "user": transform/layout animations are disabled when the OS asks for reduced motion.
  return (
    <MotionConfig reducedMotion="user">
      <Outlet />
    </MotionConfig>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFoundPage />;
  return <ErrorPage error={error} />;
}
