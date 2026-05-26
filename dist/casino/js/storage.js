const DB_KEYS = {
  users: "casino_users_v1_legacy",
  sessions: "casino_sessions_v1_legacy",
  currentSession: "casino_current_session_v2",
  pendingLogin: "casino_pending_login_v2"
};

const CASINO_API_BASE = (() => {
  const host = window.location.hostname;
  const protocol = window.location.protocol || "http:";

  if (host === "localhost" || host === "127.0.0.1") {
    return "http://localhost:8080";
  }

  return `${protocol}//${host}:8080`;
})();

function readDB(key, fallback = []) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) || fallback;
  } catch {
    return fallback;
  }
}

function writeDB(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function apiRequestSync(method, path, body = null, extraHeaders = {}) {
  const xhr = new XMLHttpRequest();
  xhr.open(method, `${CASINO_API_BASE}${path}`, false);
  xhr.setRequestHeader("Content-Type", "application/json");

  const adminToken = localStorage.getItem("casino_admin_token");

if (path.startsWith("/api/admin") && adminToken) {
  xhr.setRequestHeader("Authorization", `Bearer ${adminToken}`);
  xhr.setRequestHeader("x-admin-token", adminToken);
} else {
  const session = getCurrentSession();
  if (session?.sessionId) {
    xhr.setRequestHeader("Authorization", `Bearer ${session.sessionId}`);
    xhr.setRequestHeader("x-casino-session", session.sessionId);
  }
}

  Object.entries(extraHeaders || {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null) xhr.setRequestHeader(key, String(value));
  });

  xhr.send(body ? JSON.stringify(body) : null);

  let payload = null;
  try {
    payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
  } catch {
    throw new Error(`Server JSON dönmedi. HTTP ${xhr.status}: ${xhr.responseText?.slice(0, 120) || "boş cevap"}`);
  }

  if (xhr.status < 200 || xhr.status >= 300 || payload?.ok === false) {
    const message = payload?.message || payload?.errorCode || `HTTP ${xhr.status}`;
    const err = new Error(message);
    err.payload = payload;
    err.status = xhr.status;
    throw err;
  }

  return payload?.data ?? payload;
}

function apiGetSync(path) {
  return apiRequestSync("GET", path);
}

function apiPostSync(path, body = {}) {
  return apiRequestSync("POST", path, body);
}

function generateId(prefix) {
  return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
}

function generateCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function getUsers() {
  try {
    const data = apiGetSync("/api/admin/users");
    return data.users || [];
  } catch (error) {
    console.warn("Backend users alınamadı, legacy localStorage fallback kullanılıyor:", error);
    return readDB(DB_KEYS.users, []);
  }
}

function saveUsers(users) {
  writeDB(DB_KEYS.users, users);
}

function getCurrentSession() {
  return readDB(DB_KEYS.currentSession, null);
}

function setCurrentSession(session) {
  writeDB(DB_KEYS.currentSession, session);
}

function clearCurrentSession() {
  localStorage.removeItem(DB_KEYS.currentSession);
  sessionStorage.removeItem(DB_KEYS.pendingLogin);
}

function setPendingLogin(payload) {
  sessionStorage.setItem(DB_KEYS.pendingLogin, JSON.stringify(payload));
}

function getPendingLogin() {
  try {
    return JSON.parse(sessionStorage.getItem(DB_KEYS.pendingLogin) || "null");
  } catch {
    return null;
  }
}

function clearPendingLogin() {
  sessionStorage.removeItem(DB_KEYS.pendingLogin);
}

function getMe() {
  const session = getCurrentSession();
  if (!session?.sessionId) return null;

  try {
    const data = apiGetSync("/api/casino/me");
    return data.user || null;
  } catch (error) {
    console.warn("Me endpoint alınamadı:", error);
    return null;
  }
}