const API_BASE = import.meta.env.VITE_API_BASE ?? `${window.location.protocol}//${window.location.hostname}:8080`;
const REFRESH_MS_DEFAULT = 2000;

const css = `
:root {
  color-scheme: dark;
  --bg: #0b1020;
  --panel: #121933;
  --panel-2: #0f1630;
  --border: rgba(255,255,255,0.08);
  --text: #e7ecff;
  --muted: #9ca9d4;
  --good: #3ddc97;
  --warn: #ffcd57;
  --bad: #ff6b6b;
  --accent: #7aa2ff;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: linear-gradient(180deg, #09101d 0%, #0e1530 100%);
  color: var(--text);
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
body { min-height: 100vh; }
button, input, select {
  background: #182243;
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
}
button { cursor: pointer; }
button:hover { filter: brightness(1.08); }
button:disabled { opacity: .6; cursor: not-allowed; }
.page {
  max-width: 1680px;
  margin: 0 auto;
  padding: 20px;
}
.topbar {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 18px;
  flex-wrap: wrap;
}
.title-wrap h1 {
  margin: 0;
  font-size: 28px;
  line-height: 1.1;
}
.title-wrap p {
  margin: 6px 0 0;
  color: var(--muted);
}
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
}
.grid {
  display: grid;
  grid-template-columns: repeat(12, 1fr);
  gap: 16px;
}
.card {
  grid-column: span 12;
  background: linear-gradient(180deg, rgba(255,255,255,0.02), rgba(255,255,255,0.01));
  border: 1px solid var(--border);
  border-radius: 18px;
  padding: 16px;
  box-shadow: 0 12px 30px rgba(0,0,0,0.22);
}
.card h2 {
  margin: 0 0 12px;
  font-size: 18px;
}
@media (min-width: 1100px) {
  .span-3 { grid-column: span 3; }
  .span-4 { grid-column: span 4; }
  .span-5 { grid-column: span 5; }
  .span-6 { grid-column: span 6; }
  .span-7 { grid-column: span 7; }
  .span-8 { grid-column: span 8; }
  .span-9 { grid-column: span 9; }
}
.stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 12px;
}
.stat {
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 12px;
}
.stat .label { color: var(--muted); font-size: 12px; margin-bottom: 8px; }
.stat .value { font-size: 18px; font-weight: 700; }
.table-wrap { overflow: auto; border-radius: 14px; border: 1px solid var(--border); }
.table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.table th, .table td {
  padding: 10px 12px;
  border-bottom: 1px solid rgba(255,255,255,0.06);
  text-align: left;
  vertical-align: top;
}
.table th {
  position: sticky; top: 0; background: #16203d; z-index: 1;
}
.code {
  background: #0b1126;
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 12px;
  overflow: auto;
  max-height: 380px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
}
.row {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}
.badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--border);
  font-size: 12px;
  font-weight: 700;
  background: #10192f;
}
.good { color: var(--good); }
.warn { color: var(--warn); }
.bad { color: var(--bad); }
.muted { color: var(--muted); }
.section-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
.search {
  min-width: 220px;
}
small.hint { color: var(--muted); }
`;

type Json = Record<string, any> | any[] | null;

function injectStyles() {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function pretty(v: unknown) {
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

function short(v: unknown, max = 80) {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  if (!s) return "-";
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function fmtTime(v: unknown) {
  if (v == null) return "-";
  const d = new Date(typeof v === "number" ? v : String(v));
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString();
}

function badge(text: string, kind: "good" | "warn" | "bad" | "muted" = "muted") {
  return el("span", `badge ${kind}`, text);
}

async function getJson(path: string): Promise<Json> {
  const res = await fetch(`${API_BASE}${path}`);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText} ${body}`.trim());
  }
  return res.json();
}

class AdminDebugPanel {
  private app = el("div", "page");
  private autoRefresh = true;
  private refreshMs = REFRESH_MS_DEFAULT;
  private timer: number | null = null;
  private isLoading = false;
  private lastSnapshot: Record<string, Json> = {};

  private refreshLabel = el("span", "badge muted", "waiting");
  private searchInput = el("input", "search") as HTMLInputElement;
  private playerInput = el("input") as HTMLInputElement;
  private intervalSelect = el("select") as HTMLSelectElement;

  private overviewCard = el("section", "card span-12");
  private currentRoundCard = el("section", "card span-4");
  private playersCard = el("section", "card span-8");
  private fairnessCard = el("section", "card span-6");
  private persistenceCard = el("section", "card span-6");
  private journalCard = el("section", "card span-6");
  private auditCard = el("section", "card span-6");
  private locksCard = el("section", "card span-4");
  private playerDetailCard = el("section", "card span-8");

  mount() {
    injectStyles();
    document.title = "Bee Crash Admin Debug";

    this.searchInput.placeholder = "Players filter (player id)";
    this.playerInput.placeholder = "player_1";
    this.playerInput.value = "player_1";

    [1000, 2000, 3000, 5000, 10000].forEach((ms) => {
      const opt = document.createElement("option");
      opt.value = String(ms);
      opt.textContent = `${ms / 1000}s`;
      if (ms === this.refreshMs) opt.selected = true;
      this.intervalSelect.appendChild(opt);
    });

    this.intervalSelect.onchange = () => {
      this.refreshMs = Number(this.intervalSelect.value) || REFRESH_MS_DEFAULT;
      this.restartPolling();
    };

    const titleWrap = el("div", "title-wrap");
    titleWrap.append(el("h1", "", "Bee Crash Admin Debug Panel"));
    titleWrap.append(el("p", "", "Internal debug endpointlerini tek ekranda toplayan canlı kontrol paneli."));

    const toolbar = el("div", "toolbar");
    const toggle = el("button", "", "Auto refresh: ON") as HTMLButtonElement;
    toggle.onclick = () => {
      this.autoRefresh = !this.autoRefresh;
      toggle.textContent = `Auto refresh: ${this.autoRefresh ? "ON" : "OFF"}`;
      this.restartPolling();
    };

    const refreshBtn = el("button", "", "Refresh now");
    refreshBtn.onclick = () => this.refresh();

    const playerBtn = el("button", "", "Load player detail");
    playerBtn.onclick = () => this.loadPlayerDetail();

    toolbar.append(
      toggle,
      refreshBtn,
      this.refreshLabel,
      badge(`API: ${API_BASE}`, "muted"),
      el("span", "muted", "Interval"),
      this.intervalSelect,
      this.searchInput,
      this.playerInput,
      playerBtn,
    );

    const topbar = el("header", "topbar");
    topbar.append(titleWrap, toolbar);

    const grid = el("main", "grid");
    grid.append(
      this.overviewCard,
      this.currentRoundCard,
      this.playersCard,
      this.fairnessCard,
      this.persistenceCard,
      this.journalCard,
      this.auditCard,
      this.locksCard,
      this.playerDetailCard,
    );

    this.app.append(topbar, grid);
    document.body.appendChild(this.app);

    this.searchInput.addEventListener("input", () => this.renderPlayers(this.lastSnapshot["players"]));

    this.renderLoadingSkeleton();
    this.renderPlayerDetailPlaceholder();
    this.refresh();
    this.restartPolling();
  }

  private renderLoadingSkeleton() {
    [this.overviewCard, this.currentRoundCard, this.playersCard, this.fairnessCard, this.persistenceCard, this.journalCard, this.auditCard, this.locksCard]
      .forEach((card) => {
        card.innerHTML = "";
        card.append(el("h2", "", "Loading..."), el("div", "code", "İlk veri yükleniyor..."));
      });
  }

  private renderPlayerDetailPlaceholder() {
    this.playerDetailCard.innerHTML = "";
    this.playerDetailCard.append(
      el("h2", "", "Player Detail"),
      el("div", "code", "Üstteki alana player id yazıp 'Load player detail' ile tek oyuncu detayını açabilirsin."),
    );
  }

  private restartPolling() {
    if (this.timer != null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    if (!this.autoRefresh) return;
    this.timer = window.setInterval(() => this.refresh(), this.refreshMs);
  }

  private async refresh() {
    if (this.isLoading) return;
    this.isLoading = true;
    this.refreshLabel.textContent = "loading...";
    this.refreshLabel.className = "badge warn";

    const requests = {
      state: "/internal/state",
      players: "/internal/players",
      journal: "/internal/journal?limit=50",
      audit: "/internal/audit?limit=50",
      rounds: "/internal/rounds?limit=20",
      reveals: "/internal/reveals?limit=20",
      persistence: "/internal/persistence?limit=20",
      locks: "/internal/round-locks",
    } as const;

    const entries = await Promise.allSettled(
      Object.entries(requests).map(async ([key, path]) => [key, await getJson(path)] as const),
    );

    const errors: string[] = [];
    for (const item of entries) {
      if (item.status === "fulfilled") {
        const [key, value] = item.value;
        this.lastSnapshot[key] = value;
      } else {
        errors.push(item.reason?.message ?? String(item.reason));
      }
    }

    this.renderOverview(this.lastSnapshot.state, errors);
    this.renderCurrentRound(this.lastSnapshot.state, this.lastSnapshot.rounds);
    this.renderPlayers(this.lastSnapshot.players);
    this.renderFairness(this.lastSnapshot.reveals);
    this.renderPersistence(this.lastSnapshot.persistence);
    this.renderJournal(this.lastSnapshot.journal);
    this.renderAudit(this.lastSnapshot.audit);
    this.renderLocks(this.lastSnapshot.locks);

    this.refreshLabel.textContent = errors.length
      ? `partial error · ${new Date().toLocaleTimeString()}`
      : `ok · ${new Date().toLocaleTimeString()}`;
    this.refreshLabel.className = `badge ${errors.length ? "bad" : "good"}`;
    this.isLoading = false;
  }

  private async loadPlayerDetail() {
    const playerId = this.playerInput.value.trim();
    if (!playerId) return;

    this.playerDetailCard.innerHTML = "";
    this.playerDetailCard.append(el("h2", "", `Player Detail · ${playerId}`), el("div", "code", "Yükleniyor..."));

    try {
      const data = await getJson(`/internal/player/${encodeURIComponent(playerId)}`);
      this.renderPlayerDetail(playerId, data);
    } catch (err) {
      this.renderPlayerDetail(playerId, { error: err instanceof Error ? err.message : String(err) });
    }
  }

  private renderOverview(raw: Json, errors: string[]) {
    const data = (raw && !Array.isArray(raw) ? raw : {}) as Record<string, any>;
    const live = data.liveRound ?? {};
    const persistedState = data.persistedState ?? {};
    const config = data.config ?? {};
    const runtime = data.runtime ?? {};

    this.overviewCard.innerHTML = "";
    const head = el("div", "section-head");
    head.append(el("h2", "", "System Overview"));
    const right = el("div", "row");
    const status = live.status ?? "unknown";
    right.append(
      badge(`status: ${status}`, status === "playing" ? "good" : status === "betting" ? "warn" : "muted"),
      badge(config.debugRoutesEnabled === false ? "debug routes off" : "debug routes", config.debugRoutesEnabled === false ? "bad" : "good"),
    );
    head.append(right);

    const stats = el("div", "stats");
    const statItems = [
      ["Current Round", live.roundId ?? "-"],
      ["Current X", live.currentX ?? live.multiplier ?? "-"],
      ["Crash X", live.crashX ?? live.crashPoint ?? "-"],
      ["Live Players", runtime.playerCount ?? "-"],
      ["Persisted Active", persistedState.activeRoundId ?? "-"],
      ["Last Refresh", new Date().toLocaleTimeString()],
    ];
    for (const [label, value] of statItems) {
      const box = el("div", "stat");
      box.append(el("div", "label", String(label)), el("div", "value", String(value)));
      stats.append(box);
    }

    this.overviewCard.append(head, stats);
    if (errors.length) {
      this.overviewCard.append(el("small", "hint", `Bazı endpointler hata verdi: ${errors.join(" | ")}`));
    }
  }

  private renderCurrentRound(stateRaw: Json, roundsRaw: Json) {
    const state = (stateRaw && !Array.isArray(stateRaw) ? stateRaw : {}) as Record<string, any>;
    const rounds = (roundsRaw && !Array.isArray(roundsRaw) ? roundsRaw : {}) as Record<string, any>;

    this.currentRoundCard.innerHTML = "";
    this.currentRoundCard.append(el("h2", "", "Current Round"));
    const code = el("div", "code");
    code.textContent = pretty({
      liveRound: state.liveRound ?? null,
      persistedState: state.persistedState ?? null,
      persistedActiveRound: state.persistedActiveRound ?? null,
      liveSnapshotFromRounds: rounds.live ?? null,
      recentPersistedRounds: Array.isArray(rounds.persisted) ? rounds.persisted.length : 0,
    });
    this.currentRoundCard.append(code);
  }

  private renderPlayers(raw: Json) {
    const data = (raw && !Array.isArray(raw) ? raw : {}) as Record<string, any>;
    const livePlayers = Array.isArray(data.livePlayers)
      ? data.livePlayers
      : Array.isArray(data.players)
        ? data.players
        : Array.isArray(data.playerStates)
          ? data.playerStates
          : [];
    const accounts = Array.isArray(data.walletAccounts) ? data.walletAccounts : [];
    const sessions = Array.isArray(data.operatorSessions) ? data.operatorSessions : [];

    const search = this.searchInput.value.trim().toLowerCase();
    const filtered = livePlayers.filter((p: any) => !search || String(p?.id ?? p?.playerId ?? "").toLowerCase().includes(search));

    this.playersCard.innerHTML = "";
    const head = el("div", "section-head");
    head.append(el("h2", "", "Players / Wallet / Sessions"));
    head.append(badge(`live ${filtered.length}/${livePlayers.length}`, "muted"));
    this.playersCard.append(head);

    const stats = el("div", "stats");
    [
      ["Wallet Accounts", accounts.length],
      ["Sessions", sessions.length],
      ["Filtered Players", filtered.length],
      ["Search", search || "-"],
    ].forEach(([label, value]) => {
      const box = el("div", "stat");
      box.append(el("div", "label", String(label)), el("div", "value", String(value)));
      stats.append(box);
    });
    this.playersCard.append(stats);

    const wrap = el("div", "table-wrap");
    const table = el("table", "table");
    table.innerHTML = `
      <thead>
        <tr>
          <th>playerId</th>
          <th>balance</th>
          <th>hasBet</th>
          <th>betAmount</th>
          <th>betRoundId</th>
          <th>cashed</th>
          <th>cashoutAtX</th>
          <th>lastWin</th>
        </tr>
      </thead>
      <tbody></tbody>
    `;
    const tbody = table.querySelector("tbody")!;
    filtered.forEach((p: any) => {
      const tr = document.createElement("tr");
      const playerId = p.id ?? p.playerId ?? "-";
      const account = accounts.find((a: any) => a.playerId === playerId || a.id === playerId);
      tr.innerHTML = `
        <td>${playerId}</td>
        <td>${account?.balance ?? p.balance ?? "-"}</td>
        <td>${String(p.hasBet ?? "-")}</td>
        <td>${p.betAmount ?? "-"}</td>
        <td>${short(p.betRoundId ?? "-", 30)}</td>
        <td>${String(p.cashed ?? "-")}</td>
        <td>${p.cashoutAtX ?? "-"}</td>
        <td>${p.lastWin ?? "-"}</td>
      `;
      tbody.append(tr);
    });
    wrap.append(table);
    this.playersCard.append(wrap);
  }

  private renderFairness(raw: Json) {
    const data = (raw && !Array.isArray(raw) ? raw : {}) as Record<string, any>;
    const current = data.current ?? {};
    const liveHistory = Array.isArray(data.liveHistory) ? data.liveHistory : [];
    const persistedHistory = Array.isArray(data.persistedHistory) ? data.persistedHistory : [];

    this.fairnessCard.innerHTML = "";
    this.fairnessCard.append(el("h2", "", "Fairness / Reveals"));

    const stats = el("div", "stats");
    [
      ["Live Reveals", liveHistory.length],
      ["Persisted Reveals", persistedHistory.length],
      ["Current Commit", short(current.serverSeedHash ?? "-", 24)],
      ["Nonce", current.nonce ?? "-"],
    ].forEach(([label, value]) => {
      const box = el("div", "stat");
      box.append(el("div", "label", String(label)), el("div", "value", String(value)));
      stats.append(box);
    });

    const code = el("div", "code");
    code.textContent = pretty(data);
    this.fairnessCard.append(stats, code);
  }

  private renderPersistence(raw: Json) {
    const data = (raw && !Array.isArray(raw) ? raw : {}) as Record<string, any>;
    this.persistenceCard.innerHTML = "";
    this.persistenceCard.append(el("h2", "", "Persistence Snapshot"));
    const code = el("div", "code");
    code.textContent = pretty(data);
    this.persistenceCard.append(code);
  }

  private renderJournal(raw: Json) {
    const data = (raw && !Array.isArray(raw) ? raw : {}) as Record<string, any>;
    const items = Array.isArray(data.items) ? data.items : Array.isArray(data.entries) ? data.entries : Array.isArray(raw) ? raw : [];

    this.journalCard.innerHTML = "";
    const head = el("div", "section-head");
    head.append(el("h2", "", "Journal"));
    head.append(badge(`rows ${items.length}`, "muted"));
    this.journalCard.append(head);

    const wrap = el("div", "table-wrap");
    const table = el("table", "table");
    table.innerHTML = `
      <thead>
        <tr>
          <th>time</th>
          <th>type</th>
          <th>status</th>
          <th>player</th>
          <th>round</th>
          <th>message</th>
        </tr>
      </thead>
      <tbody></tbody>
    `;
    const tbody = table.querySelector("tbody")!;
    items.forEach((item: any) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${fmtTime(item.createdAt)}</td>
        <td>${item.type ?? "-"}</td>
        <td>${item.status ?? "-"}</td>
        <td>${item.playerId ?? item.source ?? "-"}</td>
        <td>${short(item.roundId ?? "-", 22)}</td>
        <td>${short(item.message ?? item.meta ?? "-", 70)}</td>
      `;
      tbody.append(tr);
    });
    wrap.append(table);
    this.journalCard.append(wrap);
  }

  private renderAudit(raw: Json) {
    const data = (raw && !Array.isArray(raw) ? raw : {}) as Record<string, any>;
    const items = Array.isArray(data.items) ? data.items : Array.isArray(data.entries) ? data.entries : Array.isArray(raw) ? raw : [];

    this.auditCard.innerHTML = "";
    const head = el("div", "section-head");
    head.append(el("h2", "", "Audit"));
    head.append(badge(`rows ${items.length}`, "muted"));
    this.auditCard.append(head);

    const wrap = el("div", "table-wrap");
    const table = el("table", "table");
    table.innerHTML = `
      <thead>
        <tr>
          <th>time</th>
          <th>action</th>
          <th>status</th>
          <th>actor</th>
          <th>round</th>
          <th>detail</th>
        </tr>
      </thead>
      <tbody></tbody>
    `;
    const tbody = table.querySelector("tbody")!;
    items.forEach((item: any) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${fmtTime(item.createdAt)}</td>
        <td>${item.action ?? item.type ?? "-"}</td>
        <td>${item.status ?? "-"}</td>
        <td>${item.actor ?? item.source ?? "-"}</td>
        <td>${short(item.roundId ?? "-", 22)}</td>
        <td>${short(item.message ?? item.meta ?? "-", 70)}</td>
      `;
      tbody.append(tr);
    });
    wrap.append(table);
    this.auditCard.append(wrap);
  }

  private renderLocks(raw: Json) {
    this.locksCard.innerHTML = "";
    this.locksCard.append(el("h2", "", "Round Locks"));
    const code = el("div", "code");
    code.textContent = pretty(raw);
    this.locksCard.append(code);
  }

  private renderPlayerDetail(playerId: string, raw: Json) {
    this.playerDetailCard.innerHTML = "";
    const head = el("div", "section-head");
    head.append(el("h2", "", `Player Detail · ${playerId}`));
    head.append(badge("focused debug", "warn"));
    this.playerDetailCard.append(head);
    const code = el("div", "code");
    code.textContent = pretty(raw);
    this.playerDetailCard.append(code);
  }
}

new AdminDebugPanel().mount();
