const DEMO_EMAIL_CODE = "000000";
const DEMO_LOGIN_OTP = "000000";

function normalizeEmailInput(email) {
  return String(email || "").trim().toLowerCase();
}

function registerUser(formData) {
  const payload = {
    firstName: String(formData.firstName || "").trim(),
    lastName: String(formData.lastName || "").trim(),
    email: normalizeEmailInput(formData.email),
    phone: String(formData.phone || "").trim(),
    birthDate: String(formData.birthDate || "").trim(),
    gender: String(formData.gender || "").trim(),
    country: String(formData.country || "").trim(),
    address: String(formData.address || "").trim(),
    password: String(formData.password || ""),
    currency: "EUR",
    initialBalance: Number(formData.initialBalance ?? 0)
  };

  if (!payload.firstName || !payload.lastName || !payload.email || !payload.password) {
    throw new Error("Ad, soyad, email ve şifre zorunlu.");
  }

  const data = apiPostSync("/api/casino/register", payload);
  const user = data.user;

  return {
    ...user,
    emailVerificationCode: DEMO_EMAIL_CODE,
    emailVerified: true,
    status: "active"
  };
}

function verifyEmail(email, code) {
  if (String(code || "").trim() !== DEMO_EMAIL_CODE) {
    throw new Error("Doğrulama kodu hatalı. Demo kod: 000000");
  }

  const users = getUsers();
  const user = users.find(user => user.email === normalizeEmailInput(email));

  if (!user) {
    throw new Error("Kullanıcı backend üzerinde bulunamadı.");
  }

  return {
    ...user,
    emailVerified: true,
    status: "active"
  };
}

function startLogin(email, password) {
  const payload = {
    email: normalizeEmailInput(email),
    password: String(password || "")
  };

  const data = apiPostSync("/api/casino/login", payload);

  setPendingLogin({
    user: data.user,
    session: data.session,
    loginOtpCode: DEMO_LOGIN_OTP,
    createdAt: new Date().toISOString()
  });

  return {
    user: data.user,
    loginOtpCode: DEMO_LOGIN_OTP
  };
}

function completeLogin(email, otpCode) {
  const pending = getPendingLogin();

  if (!pending || !pending.session || !pending.user) {
    throw new Error("Bekleyen giriş bulunamadı. Lütfen tekrar giriş yap.");
  }

  if (pending.user.email !== normalizeEmailInput(email)) {
    throw new Error("Giriş emaili eşleşmiyor.");
  }

  if (String(otpCode || "").trim() !== DEMO_LOGIN_OTP) {
    throw new Error("OTP kodu hatalı. Demo kod: 000000");
  }

  const session = {
    ...pending.session,
    userId: pending.user.userId,
    loginId: pending.user.loginId,
    email: pending.user.email,
    role: pending.user.role || "user"
  };

  setCurrentSession(session);
  clearPendingLogin();

  return session;
}