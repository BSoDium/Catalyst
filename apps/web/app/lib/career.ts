/**
 * The career page's pure part (docs/career-page.md): dates as the page shows them, the languages line, the share/structured-data
 * facts. Everything is derived from the projection's `career` (nothing is invented) and the site's own name. No clock, with ONE
 * exception: the page shows authored months only ("as of September 2026"), never "x years ago", so server and client agree and nothing
 * goes stale in a static file; the exception is `roleState` (a position that begins on a given day), which takes the day as an argument,
 * and `localDay`, its only source, which the page calls in the browser after hydration (docs/career-page.md, "The one use of the clock").
 */
import type { PublishedCareer, PublishedCareerLanguage, PublishedCareerProject, PublishedCareerRole } from "@catalyst/schemas";
import type { IconName } from "~/components/ui/icon";
import { safeExternalUrl, safeMediaSrc } from "./entry-blocks";
import { absoluteUrl } from "./meta";
import { SITE } from "./site";

/** The page's address and its name in the navigation (a career is not a content kind: it has no row of `lib/sections.ts`). */
export const CAREER_PATH = "/career";
export const CAREER_LABEL = "Career";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** `2026-09` -> `September 2026`; `2021` -> `2021`; anything else gives null. Fixed English names: no locale, no time zone. */
export function formatCareerMonth(date: string, style: "long" | "short" = "long"): string | null {
  const m = /^((?:19|20)\d{2})(?:-(0[1-9]|1[0-2]))?$/.exec(date);
  if (!m) return null;
  if (!m[2]) return m[1]!;
  const name = MONTHS[Number(m[2]) - 1]!;
  return `${style === "short" ? name.slice(0, 3) : name} ${m[1]}`;
}

/** `as of Sep 2026`: the availability's date, as the page words it (the short month, so the line stays beside the button on a phone, 2026-12). */
export function asOfText(asOf: string): string {
  const month = formatCareerMonth(asOf, "short");
  return month ? `as of ${month}` : "";
}

export interface CareerPeriod {
  /** The visible text, `Sep 2025 – Present`; `Joining Dec 2026` for a role that has not begun. */
  text: string;
  /** Only for a role that has not begun: the status word, drawn apart from the date (`Joining`). */
  status?: string;
  /** Machine-readable parts for `<time>`: the start, and the end when it is a date (`present` and no end have none). */
  start: { text: string; dateTime: string };
  end?: { text: string; dateTime?: string };
  /** A screen reader's sentence: `September 2025 to present`. */
  spoken: string;
}

/**
 * The period of a role or a programme. A missing end (the document says nothing about it) shows the start alone; `present` shows
 * "Present" (no `<time>`: it has no date). The end of a same-year or same-text range is not repeated.
 */
export function careerPeriod(start: string, end: string | undefined, upcoming = false): CareerPeriod {
  const from = formatCareerMonth(start, "short") ?? start;
  const fromLong = formatCareerMonth(start) ?? start;
  const startPart = { text: from, dateTime: start };
  // Not begun: "Joining Dec 2026", never "– Present" (a role that has not started is not ongoing). A dated end, if any, still closes the range.
  if (upcoming) {
    const to = end && end !== "present" ? formatCareerMonth(end, "short") ?? end : undefined;
    const range = to && to !== from ? { end: { text: to, dateTime: end! } } : {};
    return { text: `Joining ${from}${range.end ? ` – ${to}` : ""}`, status: "Joining", start: startPart, ...range, spoken: `joining in ${fromLong}${range.end ? `, until ${formatCareerMonth(end!) ?? end}` : ""}, not started yet` };
  }
  if (end === undefined) return { text: from, start: startPart, spoken: `from ${fromLong}` };
  if (end === "present") return { text: `${from} – Present`, start: startPart, end: { text: "Present" }, spoken: `${fromLong} to present` };
  const to = formatCareerMonth(end, "short") ?? end;
  if (to === from) return { text: from, start: startPart, spoken: fromLong };
  return { text: `${from} – ${to}`, start: startPart, end: { text: to, dateTime: end }, spoken: `${fromLong} to ${formatCareerMonth(end) ?? end}` };
}

/**
 * The icon of a timeline item, chosen from the words of its title (a role) or programme (an education): what the person did there, at
 * a glance. The first match wins; the last resort is the briefcase (a role) or the cap (a programme). Pure.
 */
export function careerIcon(text: string, kind: "role" | "education"): IconName {
  const t = text.toLowerCase();
  if (kind === "education") {
    if (/\b(graphics|vision|3d|rendering)\b/.test(t)) return "cuboid";
    if (/\b(math|mathematics|physics|statistics)\b/.test(t)) return "sigma";
    return "graduation-cap";
  }
  if (/\b(found(?:ing|er)|co-?found(?:er)?|ceo|cto)\b/.test(t)) return "rocket";
  if (/full[- ]?stack/.test(t)) return "layers";
  if (/\b(back[- ]?end|devops|infrastructure|platform)\b/.test(t)) return "server";
  if (/\b(design(?:er)?|ux|brand)\b/.test(t)) return "palette";
  if (/\b(front[- ]?end|ui|web|software|engineer|developer)\b/.test(t)) return "code";
  return "career";
}

/**
 * The fallback of `careerLogoSrc`: a square file of the site's own, `public/career-logos/` (NOT `public/media/`, which belongs to the
 * content export and refuses a foreign file), found from the name the owner wrote by these patterns. It serves while the document
 * carries no `logo` for an item (the contract has had the field since this change: the private repo feeds it like the portrait, and
 * a published `logo` wins). Null when there is none: the marker then falls back to the role's icon (`careerIcon`).
 */
const LOGOS: readonly (readonly [RegExp, string])[] = [
  [/\bmacrodata\b/i, "macrodata"],
  [/\bkanop\b/i, "kanop"],
  [/\btauniqo\b/i, "tauniqo"],
  [/\bescape\b/i, "escape"],
  [/\benseeiht\b/i, "enseeiht"],
  [/\bd[ée]odat\b/i, "deodat"],
  [/\balpen-adria|\bklagenfurt\b/i, "aau"],
];

export function careerLogo(name: string): string | null {
  const hit = LOGOS.find(([re]) => re.test(name));
  return hit ? `/career-logos/${hit[1]}.webp` : null;
}

/** Today's date in the browser as `YYYY-MM-DD`, the visitor's own calendar day (the page's one use of a clock: `roleState`, and only after hydration). */
export function localDay(d: Date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export interface RoleState {
  /** Accepted, not begun: the page says "Joining", counts no stay, marks nothing as in progress. */
  upcoming: boolean;
  /** The end the page draws: the document's, except a begun `upcoming` role with no end, which is `present`. */
  end: string | undefined;
  /** The role in progress (`end: present`, and begun). */
  current: boolean;
}

/**
 * The state of a role on `today` (`YYYY-MM-DD`; null = unknown: the server, the static page and the hydration pass, which show the document as authored, so the first
 * client render equals the prerendered HTML). `upcoming: true` stays so until the owner removes it; `upcoming: "YYYY-MM-DD"` stops on that day: the role is then begun, and
 * without an end it is the one in progress (docs/career-page.md, "A position that has not begun"). Pure.
 */
export function roleState(r: Pick<PublishedCareerRole, "end" | "upcoming">, today: string | null): RoleState {
  const day = typeof r.upcoming === "string" ? r.upcoming : null;
  if (r.upcoming && !(day !== null && today !== null && today >= day)) return { upcoming: true, end: r.end, current: false };
  const end = r.upcoming ? (r.end ?? "present") : r.end;
  return { upcoming: false, end, current: end === "present" };
}

/** A language as the line reads it: the label and the level, not the same word twice (`Native, C2`; `A2`). */
export function languageDetail(l: PublishedCareerLanguage): string {
  const parts = [l.label, l.level].filter((p): p is string => !!p);
  return parts.filter((p, i) => parts.findIndex((q) => q.toLowerCase() === p.toLowerCase()) === i).join(", ");
}

/** The projects of a position the page may draw: a picture whose path does not pass the check is dropped, not the project (defence in depth, as the portrait's variants). */
export function safeProjects(role: Pick<PublishedCareerRole, "projects">): PublishedCareerProject[] {
  return (role.projects ?? []).map(({ image, ...rest }) => (image && safeMediaSrc(image.src) ? { ...rest, image } : rest));
}

/** The portrait the page may draw: its `src` is checked again on the way out (defence in depth, as an entry's images are). */
export function safePortrait(career: PublishedCareer): NonNullable<PublishedCareer["portrait"]> | null {
  const p = career.portrait;
  if (!p || !safeMediaSrc(p.src)) return null;
  // a variant with a bad path is dropped, not the portrait
  const { dark, egg, ...rest } = p;
  return { ...rest, ...(dark && safeMediaSrc(dark.src) ? { dark } : {}), ...(egg && safeMediaSrc(egg.src) ? { egg: egg.dark && !safeMediaSrc(egg.dark.src) ? { src: egg.src, width: egg.width, height: egg.height } : egg } : {}) };
}

/**
 * The logo of an organisation or a school: the one the published document carries (`logo`, a `/media/` file, checked again), else a
 * file of the site's own found from the name (below). Null = none: the marker then falls back to the role's icon.
 */
export function careerLogoSrc(item: { logo?: { src: string } | undefined }, name: string): string | null {
  if (item.logo && safeMediaSrc(item.logo.src)) return item.logo.src;
  return careerLogo(name);
}

/** The links the footer may draw: https only, no credentials (the schema says so; checked again). */
export function safeLinks(career: PublishedCareer): { label: string; url: string }[] {
  return career.links.flatMap((l) => {
    const url = safeExternalUrl(l.url);
    return url ? [{ label: l.label, url }] : [];
  });
}

/**
 * Structured data: a `ProfilePage` about a `Person`, minimal on purpose. The name is the site's (the owner's), the job title the
 * site's own role line, `sameAs` the document's public profile links. NOT included: employers (a role line the owner may still be
 * wording), the portrait, any contact detail (none exists in the contract), places, dates other than the authored review month.
 */
export function careerJsonLd(career: PublishedCareer, origin: string): Record<string, unknown> {
  const url = absoluteUrl(CAREER_PATH, origin);
  const sameAs = safeLinks(career).map((l) => l.url);
  return {
    "@context": "https://schema.org",
    "@type": "ProfilePage",
    url,
    dateModified: career.updated,
    isPartOf: { "@type": "WebSite", name: SITE.name, url: `${origin}/` },
    mainEntity: {
      "@type": "Person",
      name: SITE.name,
      jobTitle: SITE.role,
      url: `${origin}/`,
      ...(sameAs.length ? { sameAs } : {}),
    },
  };
}

/**
 * How long a role lasted, to the month, as `1y 2m`, `7m` or `3y` (inclusive of both months, as a CV counts them). Null when it cannot
 * be told: a bare year, no end, or a malformed month. An ongoing role runs to `asOf`, the month the owner last reviewed the
 * document (`career.updated`, authored): the page never reads the clock, so a cached page never goes stale.
 */
export function careerDuration(start: string, end: string | undefined, asOf: string, upcoming = false): string | null {
  if (upcoming) return null; // nothing to count yet
  const month = (s: string): number | null => {
    const m = /^(\d{4})-(\d{2})$/.exec(s);
    return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : null;
  };
  const from = month(start);
  const to = end === "present" ? month(asOf) : end === undefined ? null : month(end);
  if (from === null || to === null || to < from) return null;
  const total = to - from + 1;
  const years = Math.floor(total / 12);
  const months = total % 12;
  return [years > 0 ? `${years}y` : "", months > 0 ? `${months}m` : ""].filter(Boolean).join(" ");
}
