import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { PublishedCareer, PublishedCareerEducation, PublishedCareerProject, PublishedCareerRole } from "@catalyst/schemas";
import { ContactForm } from "~/components/contact-form";
import { useHydrated } from "~/hooks/use-hydrated";
import { SiteFooter } from "~/components/site-footer";
import { Button, Icon } from "~/components/ui";
import type { IconName } from "~/components/ui/icon";
import { asOfText, CAREER_PATH, careerDuration, careerIcon, careerLogoSrc, careerPeriod, formatCareerMonth, languageDetail, localDay, roleState, safeLinks, safePortrait, safeProjects } from "~/lib/career";
import { CONTACT_ID } from "~/lib/contact";
import { safeExternalUrl } from "~/lib/entry-blocks";
import { entryPath, placePath } from "~/lib/entries";
import { PORTRAIT_EGG, portraitEggDrawn } from "~/lib/portrait-egg";
import { SITE, SITE_HANDLE_LINE } from "~/lib/site";
import { useForcedScheme } from "~/lib/theme";

/**
 * `/career`: the curriculum vitae as a page (docs/career-page.md), set as the other pages of the site: a running head over ONE
 * hairline (the document's title at the left, the month it was reviewed at the right), the owner's name at the list-title scale, the
 * profile statement in the reading face, then the dated availability when there is one. Right under the head, ONE compact line of
 * languages (a recruiter's first filter); then the experience and the education as vertical hairline timelines (an ordered list,
 * newest first, each item with its `<time>` span), the skills as a compact definition list and a footer row of public profile links.
 *
 * Headings: h1 the name; h2 Languages (visually hidden: the line is its own region), Experience, Education, Skills, Socials; h3 a
 * role's organisation or a programme's institution. The portrait is optional: with none, the name block simply takes the room. The
 * one way to reach the owner is the contact form (`ContactForm`, docs/career-page.md, "Contact") after the socials: a "Get in touch"
 * button in the head scrolls to it. There is no address, phone number or mailto link anywhere (the contract has no field for one).
 */
export function CareerPage({ career, places = [], projects = [], today: given }: { career: PublishedCareer; places?: readonly string[]; projects?: readonly string[]; today?: string | null }) {
  // The day, for the one thing that depends on it: a position that begins on a given day (`upcoming: YYYY-MM-DD`) turns into the one in progress by itself. The page is a static file, so the
  // clock is read in the browser only, after hydration (null on the server and in the hydration pass: the first client render is the prerendered HTML). `today` is for tests.
  const hydrated = useHydrated();
  const today = given !== undefined ? given : hydrated ? localDay() : null;
  const portrait = safePortrait(career);
  const crashed = usePortraitEgg(portrait?.egg);
  const links = safeLinks(career);
  const updated = formatCareerMonth(career.updated);
  const available = career.availability;
  const known = new Set(places);
  const haveProject = new Set(projects);
  return (
    <>
      <main
        id="main"
        tabIndex={-1}
        data-surface="reading"
        data-layout="full"
        data-slot="career"
        aria-labelledby="career-name"
        className="entry career mx-auto max-w-[90rem] px-4 pt-[calc(var(--navbar-height)+0.5rem)] min-[56rem]:pt-[calc(var(--navbar-height)+3rem)] pb-24 outline-none md:px-14 print:max-w-none print:p-0"
      >
        <header data-slot="career-head" className="list-head">
          <div className="career-id" data-portrait={portrait ? "true" : "false"}>
            <div className="career-id-text">
              {/* Every 10 s the handle comes in over the name, and the name steps back under it, smaller and dimmed, like its shadow (#588): CSS only, `.career-name-handle` and `.career-name-text`. */}
              <h1 id="career-name" className="list-title career-name" aria-label={SITE.name}>
                <span className="career-name-text">
                  <span className="career-name-given">{SITE.givenName}</span> <span className="career-name-family">{SITE.familyName}</span>
                </span>
                <span aria-hidden="true" className="career-name-handle">
                  <span className="career-name-handle-heavy">{SITE.handle.slice(0, 4)}</span>
                  <span className="career-name-handle-thin">{SITE.handle.slice(4)}</span>
                </span>
              </h1>
              <span className="sr-only">{SITE_HANDLE_LINE}</span>
              <p className="career-summary">{career.summary}</p>
              <div className="career-cta">
              {available && (
                <p data-slot="career-availability" className="career-availability type-meta">
                  <span>
                    {available.text}
                    <span className="career-asof">
                      <span className="career-sep"> · </span>
                      <time dateTime={available.asOf}>{asOfText(available.asOf)}</time>
                    </span>
                  </span>
                </p>
              )}
              <p className="career-reach print:hidden">
                <Button asChild variant="secondary">
                  <a href={`#${CONTACT_ID}`} data-slot="career-contact-link" onClick={scrollToContact}>
                    Get in touch
                    <Icon name="arrow-right" size="inline" aria-hidden="true" />
                  </a>
                </Button>
              </p>
              </div>
            </div>
            {portrait && (
              <figure data-slot="career-portrait" className="career-portrait">
                <PortraitPicture portrait={portrait} alt="" decorative crashed={crashed} className="career-portrait-glow" />
                <PortraitPicture portrait={portrait} alt={crashed && portrait.egg ? PORTRAIT_EGG.alt : portrait.alt} eager />
                {/* the egg is laid OVER the plain portrait, which is drawn the same everywhere but on the face: its flicker is the face's alone */}
                {crashed && portrait.egg && <PortraitPicture portrait={portrait} alt="" decorative crashed eager />}
              </figure>
            )}
          </div>
        </header>

        {(career.languages.length > 0 || updated) && (
          <div data-slot="career-strip" className="career-strip" data-updated={updated ? "true" : undefined}>
            {updated && (
              <p data-slot="career-updated" className="career-updated type-meta">
                Updated <time dateTime={career.updated}>{updated}</time>
              </p>
            )}
          {career.languages.length > 0 && (
            <section data-slot="career-languages" aria-labelledby="career-languages-h" className="career-languages">
              <h2 id="career-languages-h" className="career-languages-label type-meta">
                Languages
              </h2>
              <ul>
                {career.languages.map((l) => {
                  const detail = languageDetail(l);
                  return (
                    <li key={l.name}>
                      <span className="career-language-name">{l.name}</span>
                      {detail && <span className="career-language-detail">{detail}</span>}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          </div>
        )}

        <Block id="experience" title="Experience" count={career.roles.length}>
          <ol className="career-timeline" aria-labelledby="experience-h">
            {career.roles.map((role) => (
              <RoleItem key={role.id} role={role} placeKnown={role.place !== undefined && known.has(role.place)} projectKnown={(slug) => haveProject.has(slug)} asOf={career.updated} today={today} />
            ))}
          </ol>
        </Block>

        <div className="career-pair">
          {career.education.length > 0 && (
            <Block id="education" title="Education" count={career.education.length}>
              <ol className="career-timeline" aria-labelledby="education-h">
                {career.education.map((e) => (
                  <EducationItem key={e.id} item={e} placeKnown={e.place !== undefined && known.has(e.place)} asOf={career.updated} />
                ))}
              </ol>
            </Block>
          )}

          {career.skills.length > 0 && (
            <Block id="skills" title="Skills">
              <dl className="career-skills">
                {career.skills.map((g) => (
                  <div key={g.group}>
                    <dt className="type-meta">{g.group}</dt>
                    <dd>
                      <ul className="career-chips">
                        {g.items.map((s) => (
                          <li key={s}>{s}</li>
                        ))}
                      </ul>
                    </dd>
                  </div>
                ))}
              </dl>
            </Block>
          )}
        </div>

        <div className="career-pair">
        {links.length > 0 && (
          <footer data-slot="career-links" className="career-block career-footer">
            <h2 id="links-h" className="career-block-title">
              Socials
            </h2>
            <ul aria-labelledby="links-h" className="career-links">
              {links.map((l) => (
                <li key={l.url}>
                  <a href={l.url} rel="me noopener noreferrer" className="career-link">
                    <span>{l.label}</span>
                    <Icon name="arrow-up-right" size="inline" className="print:hidden" />
                  </a>
                </li>
              ))}
            </ul>
          </footer>
        )}
        {/* After the socials in the document, so that wrapped to one column the socials come first and the tab order is the order seen; from 80 rem the pair is two columns, the form at the left and the socials at the right (the grid places them: #506). */}
        <ContactForm />
        </div>
      </main>
      <SiteFooter path={CAREER_PATH} className="mx-auto max-w-[90rem] px-4 md:px-14" />
    </>
  );
}

/**
 * The head's button to the form (#528): a plain click scrolls there smoothly (instantly under reduced motion), moves the focus to the first field of the form (without a second jump) and puts the
 * address in the bar; any other click (a modifier, a middle button) and a page without the form are the link's own. The arrow at its end is turned down by the stylesheet while the button is hovered or pressed.
 */
function scrollToContact(e: React.MouseEvent<HTMLAnchorElement>) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const target = document.getElementById(CONTACT_ID);
  if (!target) return;
  e.preventDefault();
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  history.replaceState(null, "", `#${CONTACT_ID}`);
  // the first field, so the visitor can start typing; the section itself when the form is not drawn (it is replaced by the thank-you note once sent)
  (target.querySelector<HTMLElement>('input[name="name"]') ?? target).focus({ preventScroll: true });
}

/**
 * Whether the portrait has crashed: the Easter egg's draw is made once the page is in the browser (`portraitEggDrawn`), the egg's picture is loaded first (so that it appears whole), and it is shown `PORTRAIT_EGG.delayMs`
 * after the page, when both are done. The page the server sends is always the plain portrait.
 */
function usePortraitEgg(egg: { src: string; dark?: { src: string } } | undefined): boolean {
  const [crashed, setCrashed] = useState(false);
  const src = egg?.src;
  const darkSrc = egg?.dark?.src;
  useEffect(() => {
    if (!src || !portraitEggDrawn(window.location.search)) return;
    let timer = 0;
    let loaded = false;
    let due = false;
    const show = () => loaded && due && setCrashed(true);
    // (the file of the visitor's scheme: the page picks between the two as the portrait does)
    const img = new Image();
    img.onload = () => {
      loaded = true;
      show();
    };
    img.src = darkSrc && window.matchMedia("(prefers-color-scheme: dark)").matches ? darkSrc : src;
    timer = window.setTimeout(() => {
      due = true;
      show();
    }, PORTRAIT_EGG.delayMs);
    return () => {
      window.clearTimeout(timer);
      img.onload = null;
    };
  }, [src, darkSrc]);
  return crashed;
}

/**
 * The portrait as a `<picture>`: with a dark variant in the document, the dark colour scheme is offered that file (the site has no
 * scheme toggle, so `prefers-color-scheme` is the whole story). Drawn twice: once as the picture, once as its faint bleed.
 */
function PortraitPicture({ portrait, alt, decorative, eager, crashed, className }: { portrait: NonNullable<ReturnType<typeof safePortrait>>; alt: string; decorative?: boolean; eager?: boolean; crashed?: boolean; className?: string }) {
  // a scheme the visitor forced (lib/theme.ts) is not the media query's: the picture is chosen here
  const forced = useForcedScheme();
  // the Easter egg (lib/portrait-egg.ts): the same portrait with a blue screen for a face, in the place of the picture (its own dark variant, as the portrait's)
  const egg = crashed && portrait.egg ? portrait.egg : null;
  const base = egg ?? portrait;
  const pick = base.dark && forced === "dark" ? base.dark : base;
  const img = (
    <img
      src={pick.src}
      alt={egg && !decorative ? PORTRAIT_EGG.alt : alt}
      aria-hidden={decorative ? "true" : undefined}
      data-egg={egg ? "true" : undefined}
      width={pick.width}
      height={pick.height}
      loading={eager ? "eager" : undefined}
      decoding="async"
      fetchPriority={eager ? "high" : undefined}
      className={className}
      style={eager ? { aspectRatio: "1 / 1" } : undefined}
    />
  );
  return base.dark && forced === "system" ? (
    <picture>
      <source media="(prefers-color-scheme: dark)" srcSet={base.dark.src} width={base.dark.width} height={base.dark.height} />
      {img}
    </picture>
  ) : (
    img
  );
}

/** A block of the page: the heading at the left (from 48 rem; above the list below it) and its content at the right. */
function Block({ id, title, count, children }: { id: string; title: string; count?: number; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} data-slot={`career-${id}`} className="career-block">
      <h2 id={`${id}-h`} className="career-block-title">
        {title}
        {count !== undefined && <span className="sr-only">, {count === 1 ? "1 item" : `${count} items`}</span>}
      </h2>
      <div className="career-block-body">{children}</div>
    </section>
  );
}

function Period({ start, end, asOf, upcoming = false }: { start: string; end: string | undefined; asOf: string; upcoming?: boolean }) {
  const p = careerPeriod(start, end, upcoming);
  const duration = careerDuration(start, end, asOf, upcoming);
  return (
    <>
      <p className="career-period">
        <span className="sr-only">{p.spoken}</span>
        <span aria-hidden="true">
          {p.status && (
            <>
              <span className="career-status">{p.status}</span>{" "}
            </>
          )}
          <time dateTime={p.start.dateTime}>{p.start.text}</time>
          {p.end && (
            <>
              {" – "}
              {p.end.dateTime ? <time dateTime={p.end.dateTime}>{p.end.text}</time> : <span>{p.end.text}</span>}
            </>
          )}
        </span>
      </p>
      {duration && (
        <p className="career-duration" aria-hidden="true">
          {duration}
        </p>
      )}
    </>
  );
}

/**
 * The item's marker on the rail: the organisation's logo when there is one (a decorative square: the name follows), else the icon of
 * what was done there (`careerIcon`). Either sits on a page-coloured mask that keeps the rail from running through it.
 */
function Marker({ item, name, icon }: { item: { logo?: { src: string } | undefined }; name: string; icon: IconName }) {
  const src = careerLogoSrc(item, name);
  return (
    <>
      {src && <img src={src} alt="" aria-hidden="true" width={200} height={200} loading="lazy" decoding="async" className="career-glow" />}
      <span className="career-icon" data-logo={src ? "true" : undefined} aria-hidden="true">
        {src ? <img src={src} alt="" width={200} height={200} loading="lazy" decoding="async" /> : <Icon name={icon} size="large" />}
      </span>
    </>
  );
}

function Where({ text, place, known }: { text: string; place: string | undefined; known: boolean }) {
  return known && place ? (
    <Link to={placePath(place)} className="career-place">
      {text}
    </Link>
  ) : (
    <span>{text}</span>
  );
}

/**
 * An organisation's or a school's name, a link to its site when it has one (owner, 2026-11-02, #527): in a NEW tab (`target="_blank"`, `noopener noreferrer`), and a small up-right square arrow at the right of the name to say so, always there (dim at rest, bright while the
 * name is hovered or focused; no underline, no movement: `.career-org-link`, app.css). The arrow is decoration; the link says it opens in a new tab for assistive technology.
 */
function OrgName({ name, url }: { name: string; url: string | null }) {
  if (!url) return <>{name}</>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="career-org-link">
      {name}
      <Icon name="arrow-up-right" size="inline" aria-hidden="true" className="career-org-arrow print:hidden" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

function RoleItem({ role, placeKnown, projectKnown, asOf, today }: { role: PublishedCareerRole; placeKnown: boolean; projectKnown: (slug: string) => boolean; asOf: string; today: string | null }) {
  const state = roleState(role, today);
  // A role that begins on a given day: until the browser has read the day (null: the prerendered HTML and the hydration pass) its state is a guess, wrong for every visitor after the
  // day, so the style holds its period line back instead of painting that guess (`data-clock`, app.css "A role whose state waits for the clock").
  const clockPending = typeof role.upcoming === "string" && today === null;
  const orgUrl = role.orgUrl ? safeExternalUrl(role.orgUrl) : null;
  const projects = safeProjects(role);
  return (
    <li id={role.id} data-slot="career-role" data-current={state.current ? "true" : undefined} data-upcoming={state.upcoming ? "true" : undefined} data-clock={clockPending ? "pending" : undefined} className="career-item">
      <Marker item={role} name={role.org} icon={careerIcon(role.title, "role")} />
      <div className="career-head">
        <div className="career-top">
          <h3 className="career-org">
            <OrgName name={role.org} url={orgUrl} />
          </h3>
        </div>
        <p className="career-role" title={role.title}>
          {role.title}
        </p>
        <div className="career-meta type-meta">
          <Period start={role.start} end={state.end} asOf={asOf} upcoming={state.upcoming} />
        </div>
        <p className="career-facts">
          <Where text={role.location} place={role.place} known={placeKnown} />
          {role.employment && <span>{role.employment}</span>}
        </p>
      </div>
      {(role.highlights.length > 0 || role.skills.length > 0) && (
        <div className="career-detail">
          {role.highlights.length > 0 && (
            <ul className="career-highlights">
              {role.highlights.map((h, i) => (
                <li key={i}>{h}</li>
              ))}
            </ul>
          )}
          {role.skills.length > 0 && (
            <ul className="career-stack" aria-label="Skills">
              {role.skills.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {projects.length > 0 && (
        <div data-slot="career-projects" className="career-projects">
          <h4 className="career-projects-title">Selected work</h4>
          <ul role="list">
            {projects.map((p, i) => (
              <ProjectItem key={`${i}-${p.title}`} project={p} href={p.entry && projectKnown(p.entry) ? entryPath("project", p.entry) : null} />
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

/**
 * A project of a position: its picture, its title and its line side by side, the two blocks of the same height, the line cut with an ellipsis where it would overflow (owner, 2026-11-03, "a bit like LinkedIn does").
 * The project is a LINK to the site's own entry for it (`entry`: the full text is there; the contract work that has no repository of its own gets an entry like the rest), the whole of it clickable; without
 * an entry the site has, it is only the card.
 */
function ProjectItem({ project, href }: { project: PublishedCareerProject; href: string | null }) {
  // The line takes the room the title leaves in the block (a title of one line leaves three lines, one of two leaves two), and is cut with an ellipsis only where it would
  // overflow that: the number of lines is measured here (the stylesheet cuts at two before the script, which never overflows), again when the block's width changes.
  const item = useRef<HTMLLIElement>(null);
  useEffect(() => {
    const li = item.current;
    const text = li?.querySelector<HTMLElement>(".career-project-text");
    const name = text?.querySelector<HTMLElement>(".career-project-name");
    const line = text?.querySelector<HTMLElement>(".career-project-line");
    if (!li || !text || !name || !line) return;
    const fit = () => {
      const style = getComputedStyle(line);
      const lineHeight = parseFloat(style.lineHeight);
      if (!lineHeight) return;
      const free = text.clientHeight - name.offsetHeight - (parseFloat(style.marginTop) || 0);
      line.style.setProperty("-webkit-line-clamp", String(Math.max(1, Math.floor((free + 1) / lineHeight))));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(li);
    return () => observer.disconnect();
  }, [project.title, project.summary]);
  const body = (
    <>
      {project.image && <img src={project.image.src} alt="" width={project.image.width} height={project.image.height} loading="lazy" decoding="async" className="career-project-picture" />}
      <span className="career-project-text">
        <span className="career-project-name">{project.title}</span>
        <span className="career-project-line">{project.summary}</span>
      </span>
    </>
  );
  return (
    <li ref={item} className="career-project" data-picture={project.image ? "true" : "false"}>
      {href ? (
        <Link to={href} className="career-project-head" data-link="true">
          {body}
        </Link>
      ) : (
        <div className="career-project-head">{body}</div>
      )}
    </li>
  );
}

function EducationItem({ item, placeKnown, asOf }: { item: PublishedCareerEducation; placeKnown: boolean; asOf: string }) {
  const institutionUrl = item.institutionUrl ? safeExternalUrl(item.institutionUrl) : null;
  return (
    <li id={item.id} data-slot="career-education-item" className="career-item">
      <Marker item={item} name={item.institution} icon={careerIcon(item.programme, "education")} />
      <div className="career-head">
        <div className="career-top">
          <h3 className="career-org">
            <OrgName name={item.institution} url={institutionUrl} />
          </h3>
        </div>
        <p className="career-role" title={item.level ? `${item.programme} · ${item.level}` : item.programme}>
          {item.programme}
          {item.level && <span className="career-level"> · {item.level}</span>}
        </p>
        <div className="career-meta type-meta">
          <Period start={item.start} end={item.end} asOf={asOf} />
        </div>
        {(item.location || item.note) && (
          <p className="career-facts">
            {item.location && <Where text={item.location} place={item.place} known={placeKnown} />}
            {item.note && <span>{item.note}</span>}
          </p>
        )}
      </div>
    </li>
  );
}
