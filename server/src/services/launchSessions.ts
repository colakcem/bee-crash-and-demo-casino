export type LaunchSession = {
  launchToken: string;
  sessionId: string;
  userId: string;
  loginId: string;
  email: string;
  currency: string;
  operatorId: string;
  status: "active" | "expired";
  createdAt: string;
  expiresAt: string;
};

const launchSessions = new Map<string, LaunchSession>();

function generateId(prefix: string) {
  return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
}

export function createLaunchSession(input: {
  userId: string;
  loginId: string;
  email: string;
  currency: string;
  operatorId?: string;
}) {
  const launchToken = generateId("launch");
  const sessionId = generateId("sess");

  const now = Date.now();

  const session: LaunchSession = {
    launchToken,
    sessionId,
    userId: input.userId,
    loginId: input.loginId,
    email: input.email,
    currency: input.currency,
    operatorId: input.operatorId || "bee-casino-demo",
    status: "active",
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 30 * 60 * 1000).toISOString()
  };

  launchSessions.set(launchToken, session);

  return session;
}

export function validateLaunchSession(launchToken: string) {
  const session = launchSessions.get(launchToken);

  if (!session) {
    return {
      ok: false,
      error: "LAUNCH_SESSION_NOT_FOUND"
    };
  }

  if (Date.now() > new Date(session.expiresAt).getTime()) {
    session.status = "expired";

    return {
      ok: false,
      error: "LAUNCH_SESSION_EXPIRED",
      session
    };
  }

  return {
    ok: true,
    session
  };
}

export function listLaunchSessions() {
  return Array.from(launchSessions.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}