/**
 * Sleigh bells for the `?xmas` Easter egg: a recording ("Bells jingling 2", dragon-studio, trimmed to 3.4 s with a fade-out; `/audio/sleigh-bells.mp3`),
 * played ONCE, faintly, as the picture's start-up begins (the file is fetched as soon as the picture is built). It plays only if the browser lets the page (not before the visitor has interacted
 * with it: a refused try is silent) and the picture is in view and the tab visible: if it is not, the try is repeated every second for up to 20 s, so that
 * the bells come when the visitor first sees the picture, and never twice. Stopped, it ends the sound and closes its audio context.
 */
import { runningAudioContext } from "~/lib/audio-unlock";

export interface SleighBellsOptions {
  canPlay?: () => boolean;
}

const URL = "/audio/sleigh-bells.mp3";
const VOLUME = 0.3;

export function createSleighBells({ canPlay = () => true }: SleighBellsOptions = {}) {
  let running = false;
  let timer = 0;
  let source: AudioBufferSourceNode | null = null;
  let tries = 0;
  let data: Promise<ArrayBuffer> | null = null;
  const fetchData = () => (data ??= fetch(URL).then((r) => r.arrayBuffer()));

  const attempt = async () => {
    if (!running) return;
    if (document.hidden || !canPlay() || typeof AudioContext === "undefined") return retry();
    // (the page's one context, unlocked by the visitor's first gesture, `lib/audio-unlock.ts`: a context made here, from a timer, stays silent on iOS)
    const c = runningAudioContext();
    if (!c || !running) return retry();
    try {
      const buffer = await c.decodeAudioData((await fetchData()).slice(0));
      if (!running) return;
      const gain = c.createGain();
      gain.gain.value = VOLUME;
      const src = c.createBufferSource();
      src.buffer = buffer;
      src.connect(gain).connect(c.destination);
      source = src;
      src.onended = () => {
        if (source === src) source = null;
        gain.disconnect();
      };
      src.start();
    } catch {
      /* (no sound) */
    }
  };
  const retry = () => {
    if (!running || ++tries > 20) return;
    timer = window.setTimeout(attempt, 1000);
  };

  return {
    /** Fetch the recording now (it is decoded when it is played). */
    load() {
      void fetchData().catch(() => {});
    },
    start() {
      if (running) return;
      running = true;
      tries = 0;
      // (with the start-up: the first tube's flicker)
      void attempt();
    },
    stop() {
      running = false;
      window.clearTimeout(timer);
      try {
        source?.stop();
      } catch {
        /* (stopped already) */
      }
      source = null;
    },
  };
}
