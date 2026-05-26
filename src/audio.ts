// src/audio.ts
// WebAudio: Separate MUSIC + SFX buses, loops, one-shots, and safe loading.

type BufferKey = string;

type LoadItem = { key: BufferKey; url: string };

type PlayLoopOpts = {
  volume?: number;   // 0..1
  rate?: number;     // playbackRate
  fadeIn?: number;   // seconds
};

type PlayBgmOpts = PlayLoopOpts & {
  loopStart?: number; // seconds (e.g. 6)
  loopEnd?: number;   // seconds (default: buffer duration)
};

type DuckOpts = {
  target?: number;   // music volume while ducking
  attack?: number;   // seconds
  release?: number;  // seconds
};

let ctx: AudioContext | null = null;

let masterGain: GainNode | null = null;
let musicGain: GainNode | null = null;
let sfxGain: GainNode | null = null;

// Cached decoded buffers
const buffers = new Map<BufferKey, AudioBuffer>();
const failed = new Set<BufferKey>();

// Warn once per missing loop buffer key to avoid console spam
const warnedMissingLoopBuffers = new Set<BufferKey>();

// Active sources
let bgmSource: AudioBufferSourceNode | null = null;
let bgmGainNode: GainNode | null = null;

const loops = new Map<
  string,
  {
    src: AudioBufferSourceNode;
    gain: GainNode;
  }
>();

// Defaults (you can tune)
let musicVolume = 0.28; // background lower than SFX
let sfxVolume = 1.0;

// For optional ducking
let duckingActive = false;

function ensure() {
  if (ctx) return;

  // Safari uses webkitAudioContext
  const AC = (window.AudioContext || (window as any).webkitAudioContext) as typeof AudioContext;
  ctx = new AC();

  masterGain = ctx.createGain();
  musicGain = ctx.createGain();
  sfxGain = ctx.createGain();

  masterGain.gain.value = 1.0;
  musicGain.gain.value = musicVolume;
  sfxGain.gain.value = sfxVolume;

  // routing
  musicGain.connect(masterGain);
  sfxGain.connect(masterGain);
  masterGain.connect(ctx.destination);
}

/**
 * Must be called from a user gesture (pointerdown/click) at least once on mobile.
 */
export async function unlockAudio() {
  ensure();
  if (!ctx) return;
  if (ctx.state === "suspended") {
    await ctx.resume();
  }
}

export function isAudioReady() {
  return !!ctx && ctx.state === "running";
}

/** Optional: master overall volume */
export function setMasterVolume(v: number) {
  if (!ctx || !masterGain) return;
  const vol = clamp01(v);
  masterGain.gain.setTargetAtTime(vol, ctx.currentTime, 0.08);
}

/** Music volume (0..1) */
export function setMusicVolume(v: number) {
  musicVolume = clamp01(v);
  if (!ctx || !musicGain) return;

  // If ducking active, keep duck target; otherwise set normal
  if (!duckingActive) {
    musicGain.gain.setTargetAtTime(musicVolume, ctx.currentTime, 0.12);
  }
}

/** SFX volume (0..1) */
export function setSfxVolume(v: number) {
  sfxVolume = clamp01(v);
  if (!ctx || !sfxGain) return;
  sfxGain.gain.setTargetAtTime(sfxVolume, ctx.currentTime, 0.08);
}

/**
 * Load one or multiple audio files into buffers cache.
 * Safe: if a file fails, it won't crash the game; it logs once and won't spam retry.
 */
export async function loadAll(items: LoadItem[]) {
  ensure();
  if (!ctx) return;

  await Promise.all(items.map((it) => loadBuffer(it.key, it.url)));
}

export async function loadBuffer(key: BufferKey, url: string) {
  ensure();
  if (!ctx) return;
  if (buffers.has(key) || failed.has(key)) return;

  try {
    const res = await fetch(url, { cache: "force-cache" as RequestCache });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const ct = (res.headers.get("content-type") || "").toLowerCase();
    // Not mandatory, but helps detect HTML/404 pages returned as "text/html"
    if (ct && !ct.includes("audio") && !ct.includes("mpeg") && !ct.includes("mp3") && !ct.includes("ogg") && !ct.includes("wav")) {
      // still try decode, but warn
      console.warn(`[audio] suspicious content-type for ${key}:`, ct, url);
    }

    const arr = await res.arrayBuffer();
    if (arr.byteLength < 2_048) {
      throw new Error(`file too small (${arr.byteLength} bytes) - likely not audio`);
    }

    const buf = await ctx.decodeAudioData(arr.slice(0));
    buffers.set(key, buf);
  } catch (e) {
    failed.add(key);
    console.warn(`[audio] load failed: ${key} ${url}`, e);
  }
}

/** -------------------- BGM (Background Music) -------------------- **/

export function playBGM(bufferKey: BufferKey, opts?: PlayBgmOpts) {
  ensure();
  if (!ctx || !musicGain) return;
  const buf = buffers.get(bufferKey);
  if (!buf) {
    console.warn(`[audio] BGM buffer not loaded: ${bufferKey}`);
    return;
  }

  stopBGM(0.15);

  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;

  // ✅ Optional: loop from a specific point (intro -> loop body)
  // If loopStart is set, the track plays from 0 once, then loops [loopStart..loopEnd].
  const loopStart = Math.max(0, opts?.loopStart ?? 0);
  const loopEndRaw = opts?.loopEnd ?? buf.duration;
  const loopEnd = Math.min(buf.duration, Math.max(loopStart + 0.01, loopEndRaw));
  src.loopStart = Math.min(loopStart, loopEnd - 0.01);
  src.loopEnd = loopEnd;

  src.playbackRate.value = opts?.rate ?? 1;

  const g = ctx.createGain();
  const vol = clamp01(opts?.volume ?? 1);
  const fadeIn = Math.max(0, opts?.fadeIn ?? 0.5);

  const now = ctx.currentTime;
  g.gain.setValueAtTime(0, now);
  g.gain.linearRampToValueAtTime(vol, now + fadeIn);

  src.connect(g);
  g.connect(musicGain);

  src.start();

  bgmSource = src;
  bgmGainNode = g;
}

export function stopBGM(fadeOut = 0.25) {
  if (!ctx || !bgmSource || !bgmGainNode) return;

  const now = ctx.currentTime;
  const t = Math.max(0, fadeOut);

  bgmGainNode.gain.cancelScheduledValues(now);
  bgmGainNode.gain.setValueAtTime(bgmGainNode.gain.value, now);
  bgmGainNode.gain.linearRampToValueAtTime(0, now + t);

  try {
    bgmSource.stop(now + t + 0.02);
  } catch {}

  bgmSource = null;
  bgmGainNode = null;
}

/** -------------------- SFX One-shot -------------------- **/

export function playSfx(bufferKey: BufferKey, opts?: { volume?: number; rate?: number }) {
  ensure();
  if (!ctx || !sfxGain) return;
  const buf = buffers.get(bufferKey);
  if (!buf) {
    // no spam
    return;
  }

  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.playbackRate.value = opts?.rate ?? 1;

  const g = ctx.createGain();
  g.gain.value = clamp01(opts?.volume ?? 1);

  src.connect(g);
  g.connect(sfxGain);

  src.start();
}

/** -------------------- SFX Loop (buzz etc.) -------------------- **/

export function playLoop(loopId: string, bufferKey: BufferKey, opts?: PlayLoopOpts) {
  ensure();
  if (!ctx || !sfxGain) return;

  if (loops.has(loopId)) {
  // Already playing: update volume/rate smoothly instead of restarting (prevents clicks/crackle)
  const item = loops.get(loopId)!;
  const vol = clamp01(opts?.volume ?? 1);
  const now = ctx.currentTime;
  // Smooth volume change (no pop)
  item.gain.gain.setTargetAtTime(vol, now, 0.03);
  // Smooth-ish rate update (direct set is usually fine)
  try {
    item.src.playbackRate.setTargetAtTime(opts?.rate ?? 1, now, 0.03);
  } catch {
    item.src.playbackRate.value = opts?.rate ?? 1;
  }
  return;
}

  const buf = buffers.get(bufferKey);
  if (!buf) {
    if (!warnedMissingLoopBuffers.has(bufferKey)) {
      warnedMissingLoopBuffers.add(bufferKey);
      console.warn(`[audio] loop buffer not loaded: ${bufferKey}`);
    }
    return;
  }

  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  src.playbackRate.value = opts?.rate ?? 1;

  const g = ctx.createGain();
  const vol = clamp01(opts?.volume ?? 1);
  const fadeIn = Math.max(0, opts?.fadeIn ?? 0.08);

  const now = ctx.currentTime;
  g.gain.setValueAtTime(0, now);
  g.gain.linearRampToValueAtTime(vol, now + fadeIn);

  src.connect(g);
  g.connect(sfxGain);

  src.start();

  loops.set(loopId, { src, gain: g });
}

export function stopLoop(loopId: string, fadeOut = 0.12) {
  if (!ctx) return;
  const item = loops.get(loopId);
  if (!item) return;

  const now = ctx.currentTime;
  const t = Math.max(0, fadeOut);

  item.gain.gain.cancelScheduledValues(now);
  item.gain.gain.setValueAtTime(item.gain.gain.value, now);
  item.gain.gain.linearRampToValueAtTime(0, now + t);

  try {
    item.src.stop(now + t + 0.02);
  } catch {}

  loops.delete(loopId);
}

/** Stop everything quickly (optional) */
export function stopAll() {
  stopBGM(0.15);
  for (const id of Array.from(loops.keys())) stopLoop(id, 0.08);
}

/** -------------------- Optional: duck music when SFX matters -------------------- **/
export function duckMusic(on: boolean, opts?: DuckOpts) {
  if (!ctx || !musicGain) return;

  const target = clamp01(opts?.target ?? 0.18);
  const attack = Math.max(0.01, opts?.attack ?? 0.06);
  const release = Math.max(0.05, opts?.release ?? 0.35);

  const now = ctx.currentTime;

  if (on) {
    duckingActive = true;
    musicGain.gain.cancelScheduledValues(now);
    musicGain.gain.setValueAtTime(musicGain.gain.value, now);
    musicGain.gain.linearRampToValueAtTime(target, now + attack);
  } else {
    duckingActive = false;
    musicGain.gain.cancelScheduledValues(now);
    musicGain.gain.setValueAtTime(musicGain.gain.value, now);
    musicGain.gain.linearRampToValueAtTime(musicVolume, now + release);
  }
}

/** -------------------- Helpers -------------------- **/
function clamp01(v: number) {
  return Math.max(0, Math.min(1, v));
}