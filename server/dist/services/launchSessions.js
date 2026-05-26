"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createLaunchSession = createLaunchSession;
exports.validateLaunchSession = validateLaunchSession;
exports.listLaunchSessions = listLaunchSessions;
const launchSessions = new Map();
function generateId(prefix) {
    return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
}
function createLaunchSession(input) {
    const launchToken = generateId("launch");
    const sessionId = generateId("sess");
    const now = Date.now();
    const session = {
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
function validateLaunchSession(launchToken) {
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
function listLaunchSessions() {
    return Array.from(launchSessions.values()).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}
