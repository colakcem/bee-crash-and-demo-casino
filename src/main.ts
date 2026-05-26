import "./style.css";
import * as audio from "./audio";
import { Application, Assets, Container, Graphics, Sprite, Text as PixiText } from "pixi.js";

// Idempotency key generator (prevents double-bet / double-cashout on fast clicks)
function makeIdempotencyKey(prefix: string) {
  const r = (globalThis.crypto && "randomUUID" in globalThis.crypto)
    ? (globalThis.crypto as any).randomUUID()
    : `${Date.now()}_${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${r}`;
}


/** ===================== TYPES ===================== */
type Phase = "betting" | "playing" | "post";
type RoundStatus = "waiting" | "betting" | "playing" | "post";
type BeePhase = "flying" | "onFlower";

type Limits = { minBet: number; maxBet: number; maxWin: number };

type ApiRound = {
  serverNow: number;
  roundId: string;
  status: RoundStatus;

  crashX: number; // playing sırasında 0, post'ta reveal
  bettingOpensAt: number;
  bettingClosesAt: number;

  playingStartsAt: number;
  playingEndsAt: number;

  postEndsAt: number;

  currentX?: number; // playing sırasında server hesaplayıp gönderir
  last10: number[];

  limits: Limits;

  // ✅ server-controlled bee
  beePhase?: BeePhase;
  beeTargetIndex?: number;
  collectingOn?: boolean;
  beePhaseStartsAt?: number; // ✅ NEW
  beePhaseEndsAt?: number; // ✅ NEW (server sends)
  beeFromIndex?: number; // ✅ NEW
  beeToIndex?: number; // ✅ NEW
  // server no longer sends landing sub-phase; keep optional for backward compatibility
  beeSub?: "start" | "cruise" | "landing";

  player: {
    id: string;
    balance: number;
    hasBet: boolean;
    betAmount: number;
    cashed: boolean;
    cashoutAtX: number | null;
    lastWin: number | null;
    betRoundId?: string | null;
  };
};

// Minimal realtime state endpoint (/state) provided by server round engine
// Used only to keep multiplier (X) perfectly synced while PLAYING.
type ApiState = {
  serverNow: number;
  roundId: string;
  state: "waiting" | "betting" | "playing" | "crashed";
  currentX: number;
  crashPoint: number | null;
} | null;

/** ===================== CONFIG ===================== */
const W = 1100;
const H = 620;

const MAX_CLIENT_BET_PER_ROUND = 500;

const PATHS = {
  bg: "/assets/bg_garden.png",
  flower: "/assets/flower1.png",
  bee: "/assets/bee_idle.png",
};

// --- SFX paths ---
const SFX = {
  buzz: "/assets/sfx/buzz_loop.mp3",
escape: "/assets/sfx/escape.mp3",
  cashout: "/assets/sfx/cashout.mp3",
};

// --- MUSIC ---
const MUSIC = { bg: "/assets/music/forest_loop.mp3" };

// Aynı cihazda localhost, ağdan gelince PC IP'si ile otomatik konuşur
const API_BASE = import.meta.env.VITE_API_BASE ?? `${window.location.protocol}//${window.location.hostname}:8080`;

/** ===================== HELPERS ===================== */
function formatEUR(v: number) {
  return `€${v.toFixed(2)}`;
}
function clamp(n: number, a: number, b: number) {
  return Math.max(a, Math.min(b, n));
}
function coverSprite(sprite: Sprite, targetW: number, targetH: number) {
  const texW = sprite.texture.width || 1;
  const texH = sprite.texture.height || 1;
  const scale = Math.max(targetW / texW, targetH / texH);
  sprite.scale.set(scale);
  sprite.x = (targetW - texW * scale) / 2;
  sprite.y = (targetH - texH * scale) / 2;
}
function makeText(text: string, style: any) {
  return new PixiText({ text, style } as any);
}
function quant2(n: number) {
  return Math.floor(n * 100) / 100;
}

/* -------------------- MOBILE: scroll/zoom ENGELLE -------------------- */
function preventMobileGestures(canvas: HTMLCanvasElement) {
  const prevent = (e: Event) => e.preventDefault();

  canvas.style.touchAction = "none";
  canvas.addEventListener("touchstart", prevent, { passive: false });
  canvas.addEventListener("touchmove", prevent, { passive: false });

  document.addEventListener("gesturestart", prevent as any, { passive: false } as any);
  document.addEventListener("gesturechange", prevent as any, { passive: false } as any);
  document.addEventListener("gestureend", prevent as any, { passive: false } as any);

  let lastTouchEnd = 0;
  document.addEventListener(
    "touchend",
    (e) => {
      const now = Date.now();
      if (now - lastTouchEnd <= 300) e.preventDefault();
      lastTouchEnd = now;
    },
    { passive: false }
  );
}

/* -------------------- WEB AUDIO (see src/audio.ts) -------------------- */

/* -------------------- UI buttons -------------------- */
function makeActionButton(w: number, h: number) {
  const root = new Container();

  const bg = new Graphics().roundRect(0, 0, w, h, 12).fill(0x1f2937);
  bg.alpha = 0.92;

  const title = makeText("BAHİS", { fill: 0xffffff, fontSize: 16, fontWeight: "800" });
  title.anchor.set(0.5);
  title.x = w / 2;
  title.y = h / 2 - 8;

  const sub = makeText("€2.00", { fill: 0xffffff, fontSize: 13, fontWeight: "600", alpha: 0.9 });
  sub.anchor.set(0.5);
  sub.x = w / 2;
  sub.y = h / 2 + 12;

  root.addChild(bg, title, sub);
  root.eventMode = "static";
  root.cursor = "pointer";

  root.on("pointerover", () => (bg.alpha = 1));
  root.on("pointerout", () => (bg.alpha = 0.92));

  const setEnabled = (enabled: boolean) => {
    root.eventMode = enabled ? "static" : "none";
    root.alpha = enabled ? 1 : 0.45;
    root.cursor = enabled ? "pointer" : "default";
  };

  const setText = (t: string, s: string) => {
    title.text = t;
    sub.text = s;
  };

  return { root, setEnabled, setText };
}

function makeSmallButton(label: string, w: number, h: number) {
  const root = new Container();
  const bg = new Graphics().roundRect(0, 0, w, h, 12).fill(0x111827);
  bg.alpha = 0.85;

  const text = makeText(label, { fill: 0xffffff, fontSize: 16, fontWeight: "700" });
  text.anchor.set(0.5);
  text.x = w / 2;
  text.y = h / 2;

  root.addChild(bg, text);
  root.eventMode = "static";
  root.cursor = "pointer";

  root.on("pointerover", () => (bg.alpha = 1));
  root.on("pointerout", () => (bg.alpha = 0.85));

  const setEnabled = (enabled: boolean) => {
    root.eventMode = enabled ? "static" : "none";
    root.alpha = enabled ? 1 : 0.45;
    root.cursor = enabled ? "pointer" : "default";
  };

  return { root, setEnabled };
}

/** ===================== SERVER API HELPERS ===================== */
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const json = await res.json().catch(() => ({}));

if (!res.ok) {
  throw new Error(json?.message || json?.error || `HTTP_${res.status}`);
}

// 🔥 EN KRİTİK SATIR
const payload = json?.data ?? json;

return payload as T;
}

function getCasinoLaunchUserId() {
  try {
    const raw = localStorage.getItem("casino_last_launch_v1");
    if (!raw) return null;
    const launch = JSON.parse(raw);
    return launch?.userId ? String(launch.userId) : null;
  } catch {
    return null;
  }
}

function syncCasinoBalanceLocal(playerId: string, prevRoundId: string | null, nextBalance: number, tx?: {
  type: "game_bet" | "game_cashout";
  amount: number;
  referenceId?: string;
  description?: string;
}) {
  try {
    const casinoUserId = getCasinoLaunchUserId() || String(playerId);
    let userEmail = "-";
    let loginId = casinoUserId;
    let currency = "EUR";

    const rawUsers = localStorage.getItem("casino_users_v1");
    if (rawUsers) {
      const users = JSON.parse(rawUsers);
      if (Array.isArray(users)) {
        const user = users.find((u: any) => String(u.userId) === String(casinoUserId));
        if (user) {
          user.balance = Number(nextBalance || 0);
          userEmail = user.email || "-";
          loginId = user.loginId || casinoUserId;
          currency = user.currency || "EUR";
          localStorage.setItem("casino_users_v1", JSON.stringify(users));
          console.log("casino_balance_synced", casinoUserId, nextBalance);
        } else {
          console.warn("casino_balance_sync_user_not_found", casinoUserId);
        }
      }
    }

    if (tx) {
      const rawTxs = localStorage.getItem("casino_wallet_transactions_v1");
      const txs = rawTxs ? JSON.parse(rawTxs) : [];
      if (Array.isArray(txs)) {
        txs.push({
          walletTxId: `wtx_${Date.now()}_${Math.floor(Math.random() * 100000)}`,
          type: tx.type,
          userId: casinoUserId,
          loginId,
          email: userEmail,
          amount: tx.amount,
          currency,
          balanceAfter: Number(nextBalance || 0),
          source: "bee_crash",
          referenceId: tx.referenceId || prevRoundId || "-",
          description: tx.description || (tx.type === "game_bet" ? "Bee Crash bet placed" : "Bee Crash cashout"),
          createdAt: new Date().toISOString(),
        });
        localStorage.setItem("casino_wallet_transactions_v1", JSON.stringify(txs));
      }
    }
  } catch (error) {
    console.warn("casino_local_balance_sync_failed", error);
  }
}


// serverNow ile client clock farkını düzelt
let serverOffsetMs = 0;
function nowMs() {
  return Date.now() + serverOffsetMs;
}

/** ===================== MAIN ===================== */
async function main() {
  // Prevent "too many active WebGL contexts" during reload/HMR
  const wAny = window as any;
  if (wAny.__BEE_APP__) {
    try { wAny.__BEE_APP__.destroy(true, { children: true, texture: true, baseTexture: true }); } catch {}
    wAny.__BEE_APP__ = null;
  }

  const app = new Application();
  await app.init({
    width: W,
    height: H,
    antialias: true,
    autoDensity: true,
    resolution: window.devicePixelRatio || 1,
    backgroundAlpha: 0,
    powerPreference: "high-performance",
  });

  const host = document.querySelector<HTMLDivElement>("#app");
  if (!host) throw new Error("#app not found");
  host.innerHTML = "";
  host.appendChild(app.canvas);

  (window as any).__BEE_APP__ = app;

  preventMobileGestures(app.canvas);


  // ✅ Audio unlock must be triggered by a real user gesture (mobile / iOS).
  // We also start procedural synth music here.
  app.stage.eventMode = "static";
  app.stage.hitArea = app.screen;


  // ✅ Responsive resize
  const resize = () => {
    const pad = 12;
    const vw = Math.max(1, window.innerWidth - pad * 2);
    const vh = Math.max(1, window.innerHeight - pad * 2);
    const scale = Math.min(vw / W, vh / H);
    const cssW = Math.floor(W * scale);
    const cssH = Math.floor(H * scale);

    app.canvas.style.width = `${cssW}px`;
    app.canvas.style.height = `${cssH}px`;
    app.canvas.style.display = "block";
    app.canvas.style.margin = "0 auto";
  };

  resize();
  window.addEventListener("resize", resize);
  window.addEventListener("orientationchange", resize);

  await Assets.load([PATHS.bg, PATHS.flower, PATHS.bee]);
  // audio unlock + load (must be user gesture on mobile)
  let audioReady = false;
  const ensureAudio = async () => {
    if (audioReady) return;
    await audio.unlockAudio();
    await audio.loadAll([
      { key: "buzz", url: SFX.buzz },
{ key: "escape", url: SFX.escape },
      { key: "cashout", url: SFX.cashout },
      { key: "bgm", url: MUSIC.bg },
    ]);
    audioReady = true;
    // apply volumes + start/stop BGM according to settings
    applySettings();
  };

  app.stage.once("pointerdown", () => {
    // Fire and forget (don't block input)
    void ensureAudio();
  });
  /** -------------------- SETTINGS -------------------- */
  type Settings = { sfxOn: boolean; musicOn: boolean; animOn: boolean; darkOn: boolean; sfxVol: number; musicVol: number };
  const SETTINGS_KEY = "bee_game_settings_v1";

  function loadSettings(): Settings {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) return JSON.parse(raw);
    } catch {}
    return { sfxOn: true, musicOn: true, animOn: true, darkOn: true, sfxVol: 1, musicVol: 0.35 };
  }
  function saveSettings(s: Settings) {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  }
  let settings = loadSettings();

  // Bets history
  type BetRecord = { ts: number; amount: number; cashoutX?: number; payout?: number; crashedX: number };
  const BETS_KEY = "bee_game_bets_v1";
  function loadBets(): BetRecord[] {
    try {
      const raw = localStorage.getItem(BETS_KEY);
      if (raw) return JSON.parse(raw);
    } catch {}
    return [];
  }
  function saveBets(list: BetRecord[]) {
    localStorage.setItem(BETS_KEY, JSON.stringify(list));
  }
  let betHistory: BetRecord[] = loadBets();

  // DOM refs
  const menuBtn = document.getElementById("menuBtn") as HTMLButtonElement | null;
  const modal = document.getElementById("modal") as HTMLDivElement | null;
  const backdrop = document.getElementById("modalBackdrop") as HTMLDivElement | null;
  const modalClose = document.getElementById("modalClose") as HTMLButtonElement | null;

  const tabBtns = Array.from(document.querySelectorAll<HTMLButtonElement>(".tab"));
  const tabRules = document.getElementById("tab-rules") as HTMLDivElement | null;
  const tabBets = document.getElementById("tab-bets") as HTMLDivElement | null;
  const tabLimits = document.getElementById("tab-limits") as HTMLDivElement | null;
  const tabSettings = document.getElementById("tab-settings") as HTMLDivElement | null;

  const toggleSfx = document.getElementById("toggleSfx") as HTMLInputElement | null;
  const toggleMusic = document.getElementById("toggleMusic") as HTMLInputElement | null;
  const toggleAnim = document.getElementById("toggleAnim") as HTMLInputElement | null;
  const toggleDark = document.getElementById("toggleDark") as HTMLInputElement | null;

  const sfxVol = document.getElementById("sfxVol") as HTMLInputElement | null;
  const musicVol = document.getElementById("musicVol") as HTMLInputElement | null;

  const limMin = document.getElementById("limMin");
  const limMax = document.getElementById("limMax");
  const limMaxWin = document.getElementById("limMaxWin");

  const betsList = document.getElementById("betsList");
  const betsEmpty = document.getElementById("betsEmpty");

  function renderBets() {
    if (!betsList || !betsEmpty) return;
    betsList.innerHTML = "";

    if (!betHistory.length) {
      betsEmpty.classList.remove("hidden");
      return;
    }
    betsEmpty.classList.add("hidden");

    const items = [...betHistory].sort((a, b) => b.ts - a.ts).slice(0, 30);
    for (const it of items) {
      const row = document.createElement("div");
      row.className = "list-item";

      const left = document.createElement("div");
      const d = new Date(it.ts);
      left.textContent = `${d.toLocaleString()}  •  Bahis: ${formatEUR(it.amount)}`;

      const right = document.createElement("div");
      if (typeof it.payout === "number") {
        right.textContent = `✅ ${formatEUR(it.payout)} @ x${(it.cashoutX ?? 0).toFixed(2)} (crash x${it.crashedX.toFixed(2)})`;
      } else {
        right.textContent = `❌ Crash x${it.crashedX.toFixed(2)}`;
      }

      row.appendChild(left);
      row.appendChild(right);
      betsList.appendChild(row);
    }
  }
  renderBets();

  function openModal() {
    modal?.classList.remove("hidden");
    backdrop?.classList.remove("hidden");
  }
  function closeModal() {
    modal?.classList.add("hidden");
    backdrop?.classList.add("hidden");
  }

  menuBtn?.addEventListener("click", async () => {
    await ensureAudio();
    openModal();
  });
  modalClose?.addEventListener("click", closeModal);
  backdrop?.addEventListener("click", closeModal);

  function showTab(name: "rules" | "bets" | "limits" | "settings") {
    tabRules?.classList.toggle("hidden", name !== "rules");
    tabBets?.classList.toggle("hidden", name !== "bets");
    tabLimits?.classList.toggle("hidden", name !== "limits");
    tabSettings?.classList.toggle("hidden", name !== "settings");

    for (const b of tabBtns) b.classList.toggle("active", b.dataset.tab === name);
    if (name === "bets") renderBets();
  }
  tabBtns.forEach((b) => b.addEventListener("click", () => showTab((b.dataset.tab as any) ?? "rules")));

  function applySettings() {
    if (toggleSfx) toggleSfx.checked = settings.sfxOn;
    if (toggleMusic) toggleMusic.checked = settings.musicOn;
    if (toggleAnim) toggleAnim.checked = settings.animOn;
    if (toggleDark) toggleDark.checked = settings.darkOn;

    if (sfxVol) sfxVol.value = String(settings.sfxVol);
    if (musicVol) musicVol.value = String(settings.musicVol);

    document.body.classList.toggle("ui-dark", settings.darkOn);

    audio.setSfxVolume(settings.sfxOn ? settings.sfxVol : 0);
    audio.setMusicVolume(settings.musicOn ? settings.musicVol : 0);

    if (!audioReady) return;

    if (settings.musicOn) audio.playBGM("bgm", { volume: 0.5, fadeIn: 1.0, loopStart: 4, loopEnd: 60 });
    else audio.stopBGM(0.4);
  }
  applySettings();

  toggleSfx?.addEventListener("change", () => {
    settings.sfxOn = toggleSfx.checked;
    saveSettings(settings);
    applySettings();
  });
  toggleMusic?.addEventListener("change", () => {
    settings.musicOn = toggleMusic.checked;
    saveSettings(settings);
    applySettings();
  });
  toggleAnim?.addEventListener("change", () => {
    settings.animOn = toggleAnim.checked;
    saveSettings(settings);
  });
  toggleDark?.addEventListener("change", () => {
    settings.darkOn = toggleDark.checked;
    saveSettings(settings);
    applySettings();
  });
  sfxVol?.addEventListener("input", () => {
    settings.sfxVol = parseFloat(sfxVol.value);
    saveSettings(settings);
    applySettings();
  });
  musicVol?.addEventListener("input", () => {
    settings.musicVol = parseFloat(musicVol.value);
    saveSettings(settings);
    applySettings();
  });

  /** ===================== WORLD ===================== */
  // Scene (moves a bit for soft camera) + UI (fixed HUD)
  const scene = new Container();
  const ui = new Container();
  app.stage.addChild(scene);
  app.stage.addChild(ui);

  /** ===================== ROUND INTRO OVERLAY ===================== */
  (ui as any).sortableChildren = true;
  const roundIntro = new Container();
  roundIntro.visible = false;
  // keep it above HUD
  (roundIntro as any).zIndex = 9999;
  ui.addChild(roundIntro);

  const roundIntroBg = new Graphics().rect(0, 0, W, H).fill({ color: 0x000000, alpha: 0.35 });
  roundIntro.addChild(roundIntroBg);

  // "yellow pencil" bee icon (simple line + fill drawing)
  const roundIntroIcon = new Graphics();
  (roundIntroIcon as any).x = W / 2;
  (roundIntroIcon as any).y = H / 2 - 40;
  roundIntro.addChild(roundIntroIcon);

  function drawPencilBee(g: Graphics) {
    g.clear();

    // wings
    g.ellipse(-14, -10, 18, 10).fill({ color: 0xffffff, alpha: 0.75 }).stroke({ color: 0xffd34d, width: 3, alpha: 0.9 });
    g.ellipse(14, -10, 18, 10).fill({ color: 0xffffff, alpha: 0.75 }).stroke({ color: 0xffd34d, width: 3, alpha: 0.9 });

    // body
    g.circle(0, 6, 22)
      .fill({ color: 0xffe066, alpha: 1.0 })
      .stroke({ color: 0xffc400, width: 5, alpha: 1.0 });

    // stripes
    g.rect(-18, 2, 36, 6).fill({ color: 0x3b2a1a, alpha: 0.45 });
    g.rect(-18, 12, 36, 6).fill({ color: 0x3b2a1a, alpha: 0.45 });

    // face dot
    g.circle(-6, 4, 3).fill({ color: 0x2b1d12, alpha: 0.6 });
    g.circle(6, 4, 3).fill({ color: 0x2b1d12, alpha: 0.6 });

    // antennae
    g.moveTo(-8, -6).lineTo(-18, -22).stroke({ color: 0xffd34d, width: 4, alpha: 1.0, cap: "round" as any });
    g.moveTo(8, -6).lineTo(18, -22).stroke({ color: 0xffd34d, width: 4, alpha: 1.0, cap: "round" as any });
    g.circle(-18, -22, 3).fill({ color: 0xffd34d, alpha: 1.0 });
    g.circle(18, -22, 3).fill({ color: 0xffd34d, alpha: 1.0 });
  }
  drawPencilBee(roundIntroIcon);

  const roundIntroText = makeText("Yeni tur başlıyor", { fill: 0xffffff, fontSize: 26, fontWeight: "800" });
  roundIntroText.anchor.set(0.5);
  roundIntroText.x = W / 2;
  roundIntroText.y = H / 2 + 28;
  roundIntro.addChild(roundIntroText);

  let roundIntroUntil = 0;
  function startRoundIntro(now: number) {
    roundIntro.visible = true;
    roundIntro.alpha = 0;
    roundIntroUntil = now + 2000;
  }


  // keep old name for minimal refactor
  const world = scene;
  const bg = Sprite.from(PATHS.bg);
  world.addChild(bg);
  coverSprite(bg, W, H);

  const vignette = new Graphics().rect(0, 0, W, H).fill({ color: 0x000000, alpha: 0.16 });
  world.addChild(vignette);


  /** ===================== AMBIENT VFX (make background feel alive) ===================== */
  const ambient = new Container();
  world.addChild(ambient);

  function makePulseGlow(x: number, y: number, rOuter: number, rInner: number, color = 0xffffff) {
  const g = new Graphics();
  (g as any).blendMode = "add";
  g.alpha = 0.85;

  g.circle(0, 0, rOuter).fill({ color, alpha: 0.14 });
  g.circle(0, 0, rInner).fill({ color, alpha: 0.42 });

  const c = new Container();
  c.x = x;
  c.y = y;
  c.addChild(g);

  ambient.addChild(c);

  // ✅ artık hem container hem graphics dönüyor
  return { c, g };
}


  
// Hotspots (approx coords) — apples & hive & sky stuff
const glowHive = makePulseGlow(820, 208, 34, 18, 0xffc94a);
const glowApple1 = makePulseGlow(215, 175, 26, 12, 0xff3b2e);
const glowApple2 = makePulseGlow(270, 150, 22, 10, 0xff3b2e);
const glowApple3 = makePulseGlow(140, 140, 20, 9, 0xff3b2e);

// extra: sky highlights (clouds + butterfly + tiny bees)
const glowCloud1 = makePulseGlow(520, 120, 60, 34, 0xd8f2ff);
const glowCloud2 = makePulseGlow(700, 110, 54, 30, 0xd8f2ff);
// make these softer (screen-ish look) by lowering alpha a bit
glowCloud1.g.alpha = 0.45;
glowCloud2.g.alpha = 0.40;

const glowButterfly = makePulseGlow(640, 178, 22, 10, 0xfff1a6);
const glowBeeA = makePulseGlow(760, 252, 18, 8, 0xfff1a6);
const glowBeeB = makePulseGlow(940, 230, 18, 8, 0xfff1a6);
  const glowApple3b = makePulseGlow(190, 205, 16, 9, 0xff6b6b);

  // Subtle pollen sparkles
  type Spark = { s: Graphics; x0: number; y0: number; spd: number; amp: number; ph: number };
  const sparks: Spark[] = [];
  for (let i = 0; i < 14; i++) {
    const s = new Graphics();
    (s as any).blendMode = "add";
    s.circle(0, 0, 2).fill({ color: 0xfff2a8, alpha: 0.35 });
    s.alpha = 0.7;

    const x0 = 180 + Math.random() * 760;
    const y0 = 150 + Math.random() * 220;
    s.x = x0;
    s.y = y0;

    ambient.addChild(s);
    sparks.push({ s, x0, y0, spd: 0.35 + Math.random() * 0.6, amp: 10 + Math.random() * 18, ph: Math.random() * Math.PI * 2 });
  }

  /** ===================== HISTORY ===================== */
  const history = new Container();
  ui.addChild(history);

  const historyBg = new Graphics().roundRect(18, 14, W - 36, 44, 14).fill(0x0b1220);
  historyBg.alpha = 0.55;
  history.addChild(historyBg);

  const historyLabel = makeText("Last 10:", { fill: 0xffffff, fontSize: 16, fontWeight: "600" });
  historyLabel.x = 34;
  historyLabel.y = 26;
  history.addChild(historyLabel);

  const historyRow = new Container();
  historyRow.x = 110;
  historyRow.y = 24;
  history.addChild(historyRow);

  const last10: number[] = [];
  function renderHistory() {
    historyRow.removeChildren();
    const itemW = 86;
    for (let i = 0; i < last10.length; i++) {
      const x = last10[i];
      const pill = new Graphics().roundRect(i * itemW, 0, 78, 26, 10).fill(0x111827);
      pill.alpha = 0.75;
      const t = makeText(`${x.toFixed(2)}x`, { fill: 0xffffff, fontSize: 14, fontWeight: "600" });
      t.anchor.set(0.5);
      t.x = i * itemW + 39;
      t.y = 13;
      historyRow.addChild(pill, t);
    }
  }

  /** ===================== FLOWERS ===================== */
  const flowerPositions = [
    { x: 200, y: 500 },
    { x: 450, y: 500 },
    { x: 830, y: 500 },
  ];

  const flowers: Sprite[] = [];
  const flowerBaseScale: number[] = [];
  for (const p of flowerPositions) {
    const f = Sprite.from(PATHS.flower);
    f.anchor.set(0.5);
    f.x = p.x;
    f.y = p.y;
    f.scale.set(0.45);
    world.addChild(f);
    flowers.push(f);
    flowerBaseScale.push(f.scale.x);
  }

  /** ===================== BEE ===================== */
  const bee = Sprite.from(PATHS.bee);
  bee.anchor.set(0.5);
  bee.scale.set(0.16);
  bee.x = 180;
  bee.y = 170;
  world.addChild(bee);

  const glow = new Graphics();
  glow.visible = false;
  world.addChild(glow);

  const glowText = makeText("x1.00", {
    fill: 0xfff2a8,
    fontSize: 18,
    fontWeight: "800",
    dropShadow: { color: 0x000000, alpha: 0.8, blur: 6, distance: 0, angle: 0 },
  });
  glowText.anchor.set(0.5);
  glowText.visible = true;
  world.addChild(glowText);

  function updateGlow(time: number, xValue: number, tailOn: boolean) {
    glow.visible = tailOn;

    const tailX = bee.x + 22;
    const tailY = bee.y + 14;

    if (tailOn) {
      const pulse = 0.6 + 0.4 * Math.sin(time * 10);
      const r1 = 9 + pulse * 4;
      const r2 = 16 + pulse * 6;

      glow.clear();
      glow.circle(tailX, tailY, r2).fill({ color: 0xffd54a, alpha: 0.18 });
      glow.circle(tailX, tailY, r1).fill({ color: 0xffd54a, alpha: 0.55 });
    } else {
      glow.clear();
    }

    glowText.text = `x${xValue.toFixed(2)}`;
    glowText.x = tailX;
    glowText.y = tailY - 22;
  }

  /** ===================== HUD ===================== */
const hud = new Container();
ui.addChild(hud);

// daha küçük ve aşağı
const hudHeight = 58;
const hudY = H - hudHeight - 12;

const hudBg = new Graphics()
  .roundRect(40, hudY, W - 80, hudHeight, 14)
  .fill(0x0b1220);

hudBg.alpha = 0.65;
hud.addChild(hudBg);

// TEXTLER
const balanceText = makeText(`Balance: €0.00`, {
  fill: 0xffffff,
  fontSize: 15,
  fontWeight: "700"
});
balanceText.x = 60;
balanceText.y = hudY + 10;

const phaseText = makeText("Phase: -", {
  fill: 0xffffff,
  fontSize: 14
});
phaseText.x = 60;
phaseText.y = hudY + 32;

const timerText = makeText("Time: -", {
  fill: 0xffffff,
  fontSize: 14
});
timerText.x = 220;
timerText.y = hudY + 32;

const lastCashText = makeText("Cashed out: -", {
  fill: 0xffffff,
  fontSize: 14
});
lastCashText.x = 380;
lastCashText.y = hudY + 32;

hud.addChild(balanceText, phaseText, timerText, lastCashText);


  /** ===================== BET UI ===================== */
  let selectedBet = 0;
  let selectedChipStep: number | null = null;
  const btn2 = makeSmallButton("€2", 40, 36);
  const btn5 = makeSmallButton("€5", 40, 36);
  const btn10 = makeSmallButton("€10", 50, 36);
  const btn20 = makeSmallButton("€20", 50, 36);
  const btn50 = makeSmallButton("€50", 50, 36);
// Chips sit to the left of the main action button (no overlap)
  const chipY = H - 55;
  const chipGap = 10;
  const chipTotalW = 70 + chipGap + 70 + chipGap + 80 + chipGap + 80 + chipGap + 80; // widths + gaps
  const chipStartX = (W - 240) - 18 - chipTotalW; // actionBtn.x = W-240

  btn2.root.x = chipStartX + 170;
  btn5.root.x = chipStartX + 210 + chipGap;
  btn10.root.x = btn5.root.x + 40 + chipGap;
  btn20.root.x = btn10.root.x + 40 + chipGap;
  btn50.root.x = btn20.root.x + 40 + chipGap;

  btn2.root.y = chipY;
  btn5.root.y = chipY;
  btn10.root.y = chipY;
  btn20.root.y = chipY;
  btn50.root.y = chipY;

  hud.addChild(btn2.root, btn5.root, btn10.root, btn20.root, btn50.root);

    function clampBet(next: number) {
    // never exceed current balance or client/server limits
    const maxByBalance = Math.max(0, Math.floor(balance));
    const maxByLimits = Math.max(0, Math.floor(Math.min(MAX_CLIENT_BET_PER_ROUND, limits.maxBet || MAX_CLIENT_BET_PER_ROUND)));
    const maxAllowed = Math.min(maxByBalance, maxByLimits);

    const clamped = Math.max(0, Math.min(Math.floor(next), maxAllowed));
    return clamped;
  }
function addBet(v: number) {
    // Chip step behavior:
    // - first click on a different chip sets bet to that chip amount
    // - second click on same chip starts adding by that chip amount
    if (selectedChipStep !== v) {
      selectedChipStep = v;
      selectedBet = clampBet(v);
    } else {
      selectedBet = clampBet(selectedBet + v);
    }
    updateHud();
  }

  function setBet(v: number) {
    // direct set (used internally)
    selectedBet = clampBet(v);
    updateHud();
  }

btn2.root.on("pointerdown", () => addBet(2));
  btn5.root.on("pointerdown", () => addBet(5));
  btn10.root.on("pointerdown", () => addBet(10));
  btn20.root.on("pointerdown", () => addBet(20));
  btn50.root.on("pointerdown", () => addBet(50));
  const actionBtn = makeActionButton(200, 40);
  actionBtn.root.x = W - 240;
  actionBtn.root.y = H - 58;
  hud.addChild(actionBtn.root);

  /** ===================== SERVER ROUND STATE ===================== */
  let playerId = localStorage.getItem("bee_game_player_id_v1") || "";
  let limits: Limits = { minBet: 1, maxBet: 5000, maxWin: 1_000_000 };

  let roundStatus: RoundStatus = "waiting";
  let crashX = 0;

  let bettingOpensAt = 0;
  let bettingClosesAt = 0;
  let playingStartsAt = 0;
  let playingEndsAt = 0;
  let postEndsAt = 0;

  let balance = 0;
  let hasBetInThisRound = false;
  let betAmountThisRound = 0;
  let cashedThisRound = false;

  let prevStatus: RoundStatus | null = null;
  let prevRoundId: string | null = null;

  let serverCurrentX = 1.0;
  let shownX = 1.0;

  // ✅ server bee state
  let beePhase: BeePhase = "flying";
  let beeTargetIndex = 0;
  let collectingOn = false;
  let beePhaseStartsAt = 0;
  let beePhaseEndsAt = 0;
  let beeFromIndex = 0;
  let beeToIndex = 0;
  let beeSub: "start" | "cruise" | "landing" | "" = "";

  // ✅ VISUAL CONTROL (smooth flight without teleport)
  const ENTRY = { x: 180, y: 170 };
  const FLOWER_OFFSET_Y = 95;

  // ✅ Soft camera: tiny follow + breathing (scene only; UI is fixed)
  let camX = 0;
  let camY = 0;
  const CAM_FOLLOW = 0.06;
  const CAM_SMOOTH = 0.06;
  const CAM_MAX = 18;
  // Movement model:
  // - We receive "current segment targetIndex" from server.
  // - We also receive "beePhaseEndsAt" (server time).
  // - We compute remaining time in this phase and choose speed so it reaches target by phase end.
  // - We never snap unless extremely close.
  // ✅ We MUST always reach the target before the server switches segments.
  // Speed is computed from remaining phase time; max is kept high enough to guarantee arrival.
  const MIN_FLY_SPEED = 70; // px/s
  const MAX_FLY_SPEED = 420; // px/s
  const ARRIVE_EPS = 5.5;

  // segment latch
  // Key changes whenever server advances to a new segment
  // NOTE: we intentionally ignore beeSub (server no longer uses landing)
  let segKey = ""; // `${roundId}|${beePhase}|${from}->${to}|${beePhaseStartsAt}|${beePhaseEndsAt}`

  // Keep a "base" position (no bob). Visual bob is added later.
  let beeBaseX = ENTRY.x;
  let beeBaseY = ENTRY.y;

  // Segment target point in world coordinates
  let segTo = { x: ENTRY.x, y: ENTRY.y };
  let segEndServer = 0; // epoch ms (server time)
  let segIsActive = false;

  function resetBeeToEntry() {
    beeBaseX = ENTRY.x;
    beeBaseY = ENTRY.y;

    bee.x = ENTRY.x;
    bee.y = ENTRY.y;
    bee.rotation = 0;
    bee.alpha = 1;

    segKey = "";
    segTo = { x: ENTRY.x, y: ENTRY.y };
    segEndServer = 0;
    segIsActive = false;
  }

  function flowerXY(idx: number) {
    const i = clamp(idx, 0, flowers.length - 1);
    const f = flowers[i];
    return { x: f.x, y: f.y - FLOWER_OFFSET_Y };
  }

  // Choose a target per segment so "flying" is visible even if from==to.
  function computeSegTo(): { x: number; y: number } {
    // ✅ Direct flight: always aim for the actual flower spot.
    // Server no longer emits landing segments; and when it "stays" on the same flower,
    // it does not emit a flying segment either.
    return flowerXY(beeToIndex);
  }

  function beginSegment(key: string) {
    segKey = key;
    segTo = computeSegTo();
    segEndServer = beePhaseEndsAt;
    segIsActive = true;
  }

/** ===================== HUD ===================== */
  function updateHud() {
    // keep selectedBet always valid vs current balance (prevents getting stuck)
    if (typeof clampBet === "function") selectedBet = clampBet(selectedBet);

    balanceText.text = `Balance: ${formatEUR(balance)}`;

    const label: Phase =
      roundStatus === "betting" ? "betting" : roundStatus === "playing" ? "playing" : roundStatus === "post" ? "post" : "betting";

    phaseText.text =
      roundStatus === "waiting"
        ? "Phase: Waiting"
        : label === "betting"
        ? "Phase: Betting"
        : label === "playing"
        ? "Phase: Playing"
        : "Phase: Post";

    const n = nowMs();
    if (roundStatus === "waiting") {
      // Waiting phase is visually replaced with a short "new round" intro overlay.
      timerText.text = "Time: -";
    } else if (roundStatus === "betting") {
        if (betPending) return;
      const left = Math.max(0, (bettingClosesAt - n) / 1000);
      timerText.text = `Time: ${left.toFixed(1)}s`;
    } else {
      timerText.text = "Time: -";
    }

    btn2.setEnabled(roundStatus === "betting" && !hasBetInThisRound);
    btn5.setEnabled(roundStatus === "betting" && !hasBetInThisRound);
    btn10.setEnabled(roundStatus === "betting" && !hasBetInThisRound);
    btn20.setEnabled(roundStatus === "betting" && !hasBetInThisRound);
    btn50.setEnabled(roundStatus === "betting" && !hasBetInThisRound);

    if (roundStatus === "betting") {
      actionBtn.setText(hasBetInThisRound ? "BAHİS ALINDI" : "BAHİS", formatEUR(selectedBet));
      actionBtn.setEnabled(
        !hasBetInThisRound &&
          selectedBet > 0 &&
          selectedBet <= MAX_CLIENT_BET_PER_ROUND &&
          balance >= selectedBet &&
          selectedBet >= limits.minBet &&
          selectedBet <= limits.maxBet
      );
    } else if (roundStatus === "playing") {
        if (cashoutPending) return;
      const canCash = hasBetInThisRound && !cashedThisRound;
      const amount = canCash ? formatEUR(betAmountThisRound * shownX) : "";
      actionBtn.setText("NAKİT ÇEKME", amount);
      actionBtn.setEnabled(canCash);
    } else {
      actionBtn.setText("BEKLE", "");
      actionBtn.setEnabled(false);
    }
  }

  /** ===================== SERVER CALLS ===================== */
  async function initMe() {
    const casinoUserId = getCasinoLaunchUserId();
    if (casinoUserId) {
      playerId = casinoUserId;
      localStorage.setItem("bee_game_player_id_v1", playerId);
    }

    const me = await api<{ playerId: string; balance: number; limits: Limits }>("/api/me", {
      method: "POST",
      body: JSON.stringify({ playerId }),
    });

    playerId = casinoUserId || me.playerId;
    localStorage.setItem("bee_game_player_id_v1", playerId);

    balance = me.balance;
    syncCasinoBalanceLocal(playerId, null, balance);
    limits = me.limits;

    if (limMin) limMin.textContent = formatEUR(limits.minBet);
    if (limMax) limMax.textContent = formatEUR(limits.maxBet);
    if (limMaxWin) limMaxWin.textContent = formatEUR(limits.maxWin);
  }

  
  // Lightweight realtime multiplier sync (uses server /state endpoint).
  // This avoids client-side multiplier drift and keeps "shownX" consistent with server.
  let lastStatePollAt = 0;
  async function fetchStateX() {
    const now = Date.now();
    if (now - lastStatePollAt < 120) return; // throttle
    lastStatePollAt = now;

    if (roundStatus !== "playing") return; // only needed while playing

    try {
      const s = await api<ApiState>(`/state`);
      if (!s) return;

      // keep clock sync fresh (optional)
      serverOffsetMs = s.serverNow - Date.now();

      // Only apply if same round (or first round), let /api/round handle transitions.
      if (prevRoundId === null || s.roundId === prevRoundId) {
        if (typeof s.currentX === "number" && Number.isFinite(s.currentX)) {
          serverCurrentX = s.currentX;
        }
      }
    } catch {
      // ignore
    }
  }

async function fetchRound() {
    const r = await api<ApiRound>(`/api/round?playerId=${encodeURIComponent(playerId)}`);

    // clock sync
    serverOffsetMs = r.serverNow - Date.now();

    const newRound = prevRoundId !== null && r.roundId !== prevRoundId;
    if (newRound) startRoundIntro(nowMs());

    const phaseChanged = prevStatus !== null && r.status !== prevStatus;

    roundStatus = r.status;

    serverCurrentX = typeof r.currentX === "number" ? r.currentX : 1.0;

    bettingOpensAt = r.bettingOpensAt;
    bettingClosesAt = r.bettingClosesAt;
    playingStartsAt = r.playingStartsAt;
    playingEndsAt = r.playingEndsAt;
    postEndsAt = r.postEndsAt;

    if (r.status === "post" && r.crashX > 0) crashX = r.crashX;

    // history
    last10.length = 0;
    for (const x of r.last10) last10.push(x);
    renderHistory();

    // player
    balance = r.player.balance;
    hasBetInThisRound = r.player.hasBet;
    betAmountThisRound = r.player.betAmount;
    cashedThisRound = r.player.cashed;

    if (r.player.lastWin != null && r.player.cashoutAtX != null) {
      lastCashText.text = `Cashed out: ${formatEUR(r.player.lastWin)} @ x${Number(r.player.cashoutAtX).toFixed(2)}`;
    }

    // ✅ bee from server
    beePhase = (r.beePhase as BeePhase) || "flying";
    beeTargetIndex = typeof r.beeTargetIndex === "number" ? r.beeTargetIndex : 0;
    collectingOn = !!r.collectingOn;

    beePhaseStartsAt = typeof r.beePhaseStartsAt === "number" ? r.beePhaseStartsAt : 0;
    beePhaseEndsAt = typeof r.beePhaseEndsAt === "number" ? r.beePhaseEndsAt : 0;
    beeFromIndex = typeof r.beeFromIndex === "number" ? r.beeFromIndex : beeTargetIndex;
    beeToIndex = typeof r.beeToIndex === "number" ? r.beeToIndex : beeTargetIndex;
    beeSub = (r.beeSub as any) || "";

    // segment change detection
    const key = `${r.roundId}|${beePhase}|${beeFromIndex}->${beeToIndex}|${beePhaseStartsAt}|${beePhaseEndsAt}`;
    if (key !== segKey) {
      // if new round, hard reset
      if (newRound) {
        resetBeeToEntry();
        shownX = 1.0;
        crashX = 0;
      }
      beginSegment(key);
    }

    // phase transitions
    if (newRound) {
      prevRoundId = r.roundId;
    }
    if (phaseChanged && r.status === "playing") {
      shownX = 1.0;
      crashX = 0;
      audio.stopLoop("buzzLoop");
    }
    if (phaseChanged && r.status === "post") {
      audio.stopLoop("buzzLoop");
      audio.playSfx("escape", { volume: 0.9, rate: 1.15 });

      if (hasBetInThisRound && !cashedThisRound && betAmountThisRound > 0 && crashX > 0) {
        betHistory.push({ ts: Date.now(), amount: betAmountThisRound, crashedX: crashX });
        saveBets(betHistory);
        renderBets();
      }
    }

    prevRoundId = r.roundId;
    prevStatus = r.status;

    updateHud();
  }

  // polling
  let pollTimer: number | null = null;
  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = window.setInterval(() => {
      fetchRound().catch(() => {});
    }, 60);
    // extra lightweight state polling for multiplier during PLAYING
    setInterval(() => {
      fetchStateX().catch(() => {});
    }, 120);
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) fetchRound().catch(() => {});
  });

  /** ===================== ACTION BUTTON ===================== */
  let betPending = false;
  let cashoutPending = false;

  actionBtn.root.on("pointerdown", async () => {
    await ensureAudio();
    try {
      if (roundStatus === "betting") {
        if (hasBetInThisRound) return;
        if (selectedBet <= 0) return;
        if (selectedBet > MAX_CLIENT_BET_PER_ROUND) return;
        if (balance < selectedBet) return;

        betPending = true;
        const idem = makeIdempotencyKey(`bet_${prevRoundId || "r"}`);
        const betResult = await api<{ roundId: string; playerId: string; amount: number; balance: number; txId?: string }>("/api/bet", {
          method: "POST",
          headers: { "x-idempotency-key": idem },
          body: JSON.stringify({ playerId, amount: selectedBet, idempotencyKey: idem }),
        });
        betPending = false;
        balance = Number(betResult.balance ?? balance);
        syncCasinoBalanceLocal(playerId, prevRoundId, balance, {
          type: "game_bet",
          amount: -Number(selectedBet),
          referenceId: betResult.roundId || prevRoundId || undefined,
          description: "Bee Crash bet placed",
        });
// reset selection after placing bet
        selectedBet = 0;
        await fetchRound();
        return;
      }

      if (roundStatus === "playing") {
        if (!hasBetInThisRound || cashedThisRound) return;
        if (!prevRoundId) return;

        cashoutPending = true;
        const idem = `cashout:${prevRoundId}:${playerId}`;
        const r = await api<{ ok: true; roundId: string; cashoutX: number; payout: number; balance: number }>("/api/cashout", {
          method: "POST",
          headers: { "x-idempotency-key": idem },
          body: JSON.stringify({
            playerId,
            roundId: prevRoundId,
            idempotencyKey: idem,
          }),
        });
        cashoutPending = false;
        audio.playSfx("cashout", { volume: 0.9, rate: 1 });

        balance = r.balance;
        syncCasinoBalanceLocal(playerId, prevRoundId, balance, {
          type: "game_cashout",
          amount: Number(r.payout || 0),
          referenceId: r.roundId || prevRoundId || undefined,
          description: `Bee Crash cashout @ ${Number(r.cashoutX || 0).toFixed(2)}x`,
        });
        cashedThisRound = true;
        lastCashText.text = `Cashed out: ${formatEUR(r.payout)} @ x${r.cashoutX.toFixed(2)}`;

        betHistory.push({
          ts: Date.now(),
          amount: betAmountThisRound,
          cashoutX: r.cashoutX,
          payout: r.payout,
          crashedX: crashX > 0 ? crashX : r.cashoutX,
        });
        saveBets(betHistory);
        renderBets();

        await fetchRound();
        return;
      }
    } catch (error) {
      console.error("action_failed", error);
      betPending = false;
      cashoutPending = false;
      await fetchRound().catch(() => {});
    }
  });

  /** ===================== STARTUP ===================== */
  await initMe();
  resetBeeToEntry();
  await fetchRound();
  startPolling();
  updateHud();

  /** ===================== MAIN LOOP ===================== */
  let time = 0;

  function stepShownXToward(target: number, dt: number) {
    const qTarget = quant2(Math.max(1.0, target));
    const gap = Math.max(0, qTarget - shownX);

    if (gap <= 0) {
      if (qTarget < shownX) shownX = qTarget;
      return;
    }

    // Server tarafında X artık katmanlı şekilde daha hızlı yükselebiliyor.
    // Sabit küçük bir step değeri kullanırsak client multiplier server'ın gerisinde kalır.
    // Bu yüzden fark büyüdükçe catch-up hızını da arttırıyoruz.
    const maxStepPerSec = Math.min(12, 0.35 + gap * 3.5);
    const maxStep = maxStepPerSec * Math.max(0, dt);

    shownX = Math.min(qTarget, shownX + maxStep);
  }

  // helper: move towards segTo with speed computed from remaining phase time
  function updateBeeMotion(dt: number) {
    if (!segIsActive) return;

    const tx = segTo.x;
    const ty = segTo.y;

    const dx = tx - beeBaseX;
    const dy = ty - beeBaseY;
    const dist = Math.hypot(dx, dy);

    if (dist <= ARRIVE_EPS) {
      beeBaseX = tx;
      beeBaseY = ty;
      return;
    }

    // Remaining time until the server says this segment ends.
    // If we learned about the segment late (poll/network), remainMs can be small.
    // In that case we MUST move fast enough to still arrive BEFORE onFlower starts,
    // otherwise server X advances while client still flies -> "catch-up spike".
    const remainMs = beePhaseEndsAt - nowMs();

    // If the segment is effectively over, snap base position to target.
    if (remainMs <= 120) {
      beeBaseX = tx;
      beeBaseY = ty;
      return;
    }

    const needSpeed = dist / (remainMs / 1000); // px/s needed to arrive by phase end
    const speed = clamp(needSpeed, MIN_FLY_SPEED, MAX_FLY_SPEED);
    const step = Math.min(1, (speed * dt) / (dist || 1));

    beeBaseX += dx * step;
    beeBaseY += dy * step;
  }

  app.ticker.add(() => {
    const dt = app.ticker.deltaMS / 1000;
    time += dt;

    // --- Round intro overlay (2s) ---
    if (roundIntro.visible) {
      const tNow = nowMs();
      const rem = roundIntroUntil - tNow;

      if (rem <= 0) {
        roundIntro.visible = false;
        roundIntro.alpha = 0;
      } else {
        const elapsed = 2000 - rem;

        const fadeIn = 180;
        const fadeOut = 320;

        let a = 1;
        if (elapsed < fadeIn) a = elapsed / fadeIn;
        else if (rem < fadeOut) a = rem / fadeOut;

        roundIntro.alpha = Math.max(0, Math.min(1, a));

        const breathe = 1 + 0.025 * Math.sin(time * 5.0);
        roundIntroIcon.scale.set(breathe);
        roundIntroText.scale.set(1 + 0.01 * Math.sin(time * 3.0));
      }
    }

    // --- Ambient pulse (background feels alive) ---
    const pulseA = 0.88 + 0.12 * Math.sin(time * 2.1);
    glowHive.c.scale.set(pulseA);
    glowHive.c.alpha = 0.55 + 0.35 * pulseA;

    const p1 = 0.9 + 0.1 * Math.sin(time * 2.6 + 0.3);
    const p2 = 0.9 + 0.1 * Math.sin(time * 2.3 + 1.1);
    const p3 = 0.9 + 0.1 * Math.sin(time * 2.9 + 2.2);
    glowApple1.c.scale.set(p1);
    glowApple2.c.scale.set(p2);
    glowApple3.c.scale.set(p3);
    glowApple1.c.alpha = 0.45 + 0.35 * p1;
    glowApple2.c.alpha = 0.45 + 0.35 * p2;
    glowApple3.c.alpha = 0.45 + 0.35 * p3;


// sky glows — slower, softer
const c1 = 0.92 + 0.08 * Math.sin(time * 1.4 + 0.2);
const c2 = 0.92 + 0.08 * Math.sin(time * 1.2 + 1.0);
glowCloud1.c.scale.set(c1);
glowCloud2.c.scale.set(c2);
glowCloud1.c.alpha = 0.22 + 0.18 * c1;
glowCloud2.c.alpha = 0.20 + 0.16 * c2;

const btf = 0.9 + 0.1 * Math.sin(time * 3.2 + 0.4);
glowButterfly.c.scale.set(btf);
glowButterfly.c.alpha = 0.25 + 0.25 * btf;

const ba = 0.9 + 0.1 * Math.sin(time * 4.0 + 1.3);
const bb = 0.9 + 0.1 * Math.sin(time * 3.7 + 2.1);
glowBeeA.c.scale.set(ba);
glowBeeB.c.scale.set(bb);
glowBeeA.c.alpha = 0.2 + 0.25 * ba;
glowBeeB.c.alpha = 0.2 + 0.25 * bb;

    for (const sp of sparks) {
      sp.ph += dt * sp.spd;
      sp.s.x = sp.x0 + Math.sin(sp.ph) * sp.amp;
      sp.s.y = sp.y0 + Math.cos(sp.ph * 0.9) * (sp.amp * 0.6);
      sp.s.alpha = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(sp.ph * 1.3));
    }

    // --- Soft camera (moves scene only) ---
    const driftX = Math.sin(time * 0.45) * 6;
    const driftY = Math.cos(time * 0.38) * 5;
    const followX = roundStatus === "playing" ? (W / 2 - bee.x) * CAM_FOLLOW : 0;
    const followY = roundStatus === "playing" ? (H / 2 - bee.y) * (CAM_FOLLOW * 0.6) : 0;

    const desiredX = clamp(driftX + followX, -CAM_MAX, CAM_MAX);
    const desiredY = clamp(driftY + followY, -CAM_MAX, CAM_MAX);

    camX += (desiredX - camX) * CAM_SMOOTH;
    camY += (desiredY - camY) * CAM_SMOOTH;

    scene.x = camX;
    scene.y = camY;
    // Bee flutter (visual only) + apply base position
    let bobOffset = 0;

    if (settings.animOn) {
      const flutter = Math.sin(time * 16) * 0.012;
      // Less vertical wobble while flying to avoid "slow landing" look.
      const bobAmp = beePhase === "flying" ? 0.7 : 2.2;
      bobOffset = Math.sin(time * 6) * bobAmp;

      bee.scale.set(0.16 * (1 + flutter));
      bee.rotation = Math.sin(time * 5) * 0.05;
    } else {
      bee.scale.set(0.16);
      bee.rotation = 0;
    }

    // Always render sprite at base position (motion) + bob (visual)
    bee.x = beeBaseX;
    bee.y = beeBaseY + bobOffset;

    
    // Gentle flower breathing (purely visual)
    if (settings.animOn) {
      for (let i = 0; i < flowers.length; i++) {
        const base = flowerBaseScale[i] ?? 0.45;
        const s = base * (1 + 0.02 * Math.sin(time * 1.6 + i));
        flowers[i].scale.set(s);
      }
    } else {
      for (let i = 0; i < flowers.length; i++) {
        const base = flowerBaseScale[i] ?? 0.45;
        flowers[i].scale.set(base);
      }
    }

// WAITING / BETTING
    if (roundStatus === "waiting" || roundStatus === "betting") {
      bee.alpha = 1;
      audio.stopLoop("buzzLoop");
      shownX = 1.0;
      updateGlow(time, shownX, false);
      updateHud();
      return;
    }

    // POST: arı uçar gider
    if (roundStatus === "post") {
      const leaveSpeedY = 260;
      const leaveSpeedX = 120;

      beeBaseY -= leaveSpeedY * dt;
      beeBaseX += leaveSpeedX * dt + Math.sin(time * 7) * 60 * dt;

      // render
      bee.x = beeBaseX;
      bee.y = beeBaseY; // no extra bob needed here

      updateGlow(time, shownX, false);
      if (beeBaseX > W + 120 || beeBaseY < -120) bee.alpha = 0;

      updateHud();
      return;
    }

    // PLAYING: smooth motion driven by server phase end time
    bee.alpha = 1;
    updateBeeMotion(dt);

    // render after motion
    bee.x = beeBaseX;
    bee.y = beeBaseY + bobOffset;

    const arrived = Math.hypot(segTo.x - beeBaseX, segTo.y - beeBaseY) <= ARRIVE_EPS;

    // Server artık daha hızlı X üretebildiği için sadece "arrived" koşuluna bağlamak
    // multiplier'ın takılmış gibi görünmesine neden olabiliyor.
    // Bee çiçek üzerinde collect modundaysa, görsel X server'ı akıcı biçimde takip etsin.
    if (collectingOn) {
      stepShownXToward(serverCurrentX, dt);
    }

    // ✅ Audio & glow are consistent with visual arrival
    // Buzz loop should ONLY play while the bee is flying.
// When the bee is on a flower (arrived), stop the buzz loop.
    if (collectingOn) {
      audio.stopLoop("buzzLoop", 0.08);
    } else {
      const buzzVol = 0.25;
      audio.playLoop("buzzLoop", "buzz", { volume: buzzVol, rate: 1.0, fadeIn: 0.08 });
    }

    updateGlow(time, shownX, collectingOn && arrived);
    updateHud();
  });
}
main().catch((e) => console.error("MAIN CRASH:", e));