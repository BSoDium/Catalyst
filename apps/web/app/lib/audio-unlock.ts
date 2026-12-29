/**
 * One audio context for the page's own sounds (the `?xmas` sleigh bells), unlocked by the visitor's first gesture.
 *
 * Safari, and above all iOS, honours `AudioContext.resume()` only INSIDE a gesture handler (`touchend`, `click`, `keydown`, `pointerup`: not a timer, not a scroll, whatever the page's history), and a context made outside one stays `suspended` for ever. The bells are played a moment after the
 * software page's picture appears, from a timer, so a context made then never ran on an iPhone, even after the visitor had been tapping about on the globe (owner, 2026-12-16). So the context is made and resumed by the first gesture ANYWHERE on the site (`armAudioUnlock`, called from the root
 * when the egg shows), and kept. The library does the same for its own sound (`neon-activity-graph` 0.3.2: `neon-activity-graph/audio`); this is the page's part, and can go when the page uses that.
 */
const GESTURES = ["pointerdown", "pointerup", "touchend", "click", "keydown"] as const;

let shared: AudioContext | null = null;
let armed = false;

function make(): AudioContext | null {
  if (shared && shared.state !== "closed") return shared;
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  shared = new AC();
  // (Safari takes a running context to "interrupted" for a call or another tab's sound: the next gesture resumes it)
  shared.addEventListener("statechange", () => shared && shared.state !== "running" && shared.state !== "closed" && arm());
  return shared;
}

function unlock() {
  const c = make();
  if (!c) return disarm();
  try {
    // (one silent sample, played inside the gesture: what iOS counts as a sound started by the visitor)
    const s = c.createBufferSource();
    s.buffer = c.createBuffer(1, 1, 22050);
    s.connect(c.destination);
    s.start(0);
  } catch {
    /* (resume does the work) */
  }
  void c
    .resume()
    .then(() => c.state === "running" && disarm())
    .catch(() => {});
}

function arm() {
  if (armed) return;
  armed = true;
  for (const t of GESTURES) window.addEventListener(t, unlock, { capture: true, passive: true });
}

function disarm() {
  armed = false;
  for (const t of GESTURES) window.removeEventListener(t, unlock, { capture: true });
}

/** Start listening for the first gesture (call it early: one made before is lost). */
export function armAudioUnlock(): void {
  if (typeof window === "undefined" || shared?.state === "running") return;
  arm();
}

/** The context if it is running now (unlocked), else null: the sound is then not played (a refused sound is silent, nothing else changes). */
export function runningAudioContext(): AudioContext | null {
  armAudioUnlock();
  return shared && shared.state === "running" ? shared : null;
}
