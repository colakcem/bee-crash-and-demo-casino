const ADMIN_TOKEN_KEY = "casino_admin_token";

async function checkAdminAuth() {
const token = localStorage.getItem(ADMIN_TOKEN_KEY);

if (!token) {
window.location.href = "/admin-login.html";
return;
}

try {
const response = await fetch("/api/admin/me", {
headers: {
Authorization: `Bearer ${token}`,
},
});

```
if (!response.ok) {
  localStorage.removeItem(ADMIN_TOKEN_KEY);
  window.location.href = "/admin-login.html";
  return;
}
```

} catch (err) {
console.error(err);
localStorage.removeItem(ADMIN_TOKEN_KEY);
window.location.href = "/admin-login.html";
}
}

checkAdminAuth();