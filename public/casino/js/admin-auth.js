const ADMIN_TOKEN_KEY = "casino_admin_token";

(async function checkAdminAuth() {
  const token = localStorage.getItem(ADMIN_TOKEN_KEY);

  if (!token) {
    window.location.href = "/casino/admin-login.html";
    return;
  }

  try {
    const res = await fetch("/api/admin/me", {
      headers: {
        Authorization: `Bearer ${token}`,
        "x-admin-token": token,
      },
    });

    if (!res.ok) {
      localStorage.removeItem(ADMIN_TOKEN_KEY);
      window.location.href = "/casino/admin-login.html";
    }
  } catch {
    localStorage.removeItem(ADMIN_TOKEN_KEY);
    window.location.href = "/casino/admin-login.html";
  }
})();