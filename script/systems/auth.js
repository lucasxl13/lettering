import { API_BASE_URL } from "../config.js";
import { beginNetworkActivity } from "./loading.js";

const SESSION_KEY = "lettering-auth-session";
const SESSION_CHECK_TIMEOUT_MS = 8_000;

let activeSession = null;

export class AuthRequestError extends Error {
    constructor(code, message, status = 0, details = null) {
        super(message);
        this.name = "AuthRequestError";
        this.code = code;
        this.status = status;
        this.details = details;
    }
}

export function getSession() {
    return activeSession;
}

export function applyProgressionAward(award) {
    if (!activeSession?.user || !award?.progression) return;

    saveSession({
        ...activeSession,
        user: {
            ...activeSession.user,
            progression: award.progression
        }
    });
}

function getSavedSession() {
    const savedSession = localStorage.getItem(SESSION_KEY);
    if (!savedSession) return null;

    try {
        return JSON.parse(savedSession);
    } catch {
        localStorage.removeItem(SESSION_KEY);
        return null;
    }
}

export async function checkSession() {
    const session = getSavedSession();
    if (!session?.token) return null;

    try {
        // Com timeout: uma API lenta não pode segurar a abertura do app.
        const data = await requestAuth("/auth/me", {
            method: "GET",
            headers: { Authorization: `Bearer ${session.token}` },
            signal: AbortSignal.timeout(SESSION_CHECK_TIMEOUT_MS)
        });
        const validatedSession = { token: session.token, user: data.user };
        saveSession(validatedSession);
        return validatedSession;
    } catch (error) {
        if (error instanceof AuthRequestError && error.status === 401) clearSession();
        return null;
    }
}

export async function login(email, password) {
    const session = await requestAuth("/auth/login", {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ email, password })
    });

    saveSession(session);
    return session;
}

export async function register(username, email, password) {
    const session = await requestAuth("/auth/register", {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ username, email, password })
    });

    saveSession(session);
    return session;
}

export async function checkAvailability(field, value) {
    return requestAuth("/auth/availability", {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ [field]: value })
    });
}

export function requestPasswordReset(email, language) {
    return requestAuth("/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, language }),
        signal: AbortSignal.timeout(12_000)
    });
}

export function resetPassword(token, password) {
    return requestAuth("/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
        signal: AbortSignal.timeout(12_000)
    });
}

export async function logout() {
    clearSession();
}

async function requestAuth(path, options) {
    const finishLoading = beginNetworkActivity();
    try {
        let response;
        try {
            response = await fetch(`${API_BASE_URL}${path}`, options);
        } catch {
            throw new AuthRequestError("NETWORK_ERROR", "Could not connect to the server");
        }

        const data = await response.json().catch(() => null);

        if (!response.ok) {
            throw new AuthRequestError(
                data?.error?.code || "AUTH_REQUEST_FAILED",
                data?.error?.message || "Authentication request failed",
                response.status,
                data?.error?.details
            );
        }

        return data;
    } finally {
        finishLoading();
    }
}

function saveSession(session) {
    activeSession = session;
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function clearSession() {
    activeSession = null;
    localStorage.removeItem(SESSION_KEY);
}
