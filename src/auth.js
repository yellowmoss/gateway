const MAX_AGE_28_DAYS = 28 * 24 * 60 * 60; // 2419200
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_TTL_SECONDS = 300;

let cachedSecret = '';
let cachedHmacKey = null;

export function normalizePassphrase(input) {
  return String(input || '').trim().replace(/\s+/g, ' ');
}

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64Url(b64url) {
  try {
    const padded = b64url.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function getHmacKey(passphrase) {
  const norm = normalizePassphrase(passphrase);
  if (cachedHmacKey && cachedSecret === norm) return cachedHmacKey;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(`gateway-cookie-key:${norm}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
  cachedSecret = norm;
  cachedHmacKey = key;
  return key;
}

export function getExpectedPassphrase(env) {
  return normalizePassphrase(env.ADMIN_PASSPHRASE || env.ADMIN_PASSWORD || '');
}

export function getCookie(req, name) {
  const header = req.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return part.slice(idx + 1).trim();
  }
  return null;
}

export function buildSessionCookie(token) {
  return `gateway_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${MAX_AGE_28_DAYS}`;
}

export function clearSessionCookie() {
  return 'gateway_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0';
}

export async function signSessionToken(env, sessionId) {
  const secret = getExpectedPassphrase(env);
  const exp = Math.floor(Date.now() / 1000) + MAX_AGE_28_DAYS;
  const payload = `${sessionId}.${exp}`;
  const key = await getHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function verifySession(req, env) {
  const secret = getExpectedPassphrase(env);
  const raw = getCookie(req, 'gateway_session');
  if (!secret || !raw) return null;

  const parts = raw.split('.');
  if (parts.length !== 3) return null;
  const [sessionId, expStr, sigB64] = parts;
  const exp = Number(expStr);
  if (!sessionId || !Number.isFinite(exp) || Math.floor(Date.now() / 1000) > exp) return null;

  const sigBytes = fromBase64Url(sigB64);
  if (!sigBytes) return null;

  const key = await getHmacKey(secret);
  const ok = await crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(`${sessionId}.${expStr}`));
  if (!ok) return null;

  if (env.SESSIONS_KV) {
    const active = await env.SESSIONS_KV.get(`sess:${sessionId}`);
    if (!active) return null;
  }
  return { sessionId, exp };
}

export async function createSession(env) {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  const sessionId = toBase64Url(bytes);
  if (env.SESSIONS_KV) {
    await env.SESSIONS_KV.put(`sess:${sessionId}`, '1', { expirationTtl: MAX_AGE_28_DAYS });
  }
  const token = await signSessionToken(env, sessionId);
  return { sessionId, cookieHeader: buildSessionCookie(token) };
}

export async function rotateSession(env, currentSessionId) {
  if (currentSessionId && env.SESSIONS_KV) {
    await env.SESSIONS_KV.delete(`sess:${currentSessionId}`);
  }
  return createSession(env);
}

export async function revokeSession(env, sessionId) {
  if (sessionId && env.SESSIONS_KV) {
    await env.SESSIONS_KV.delete(`sess:${sessionId}`);
  }
}

export async function checkLoginThrottle(env, ip) {
  if (!env.SESSIONS_KV) return { blocked: false, count: 0 };
  const raw = await env.SESSIONS_KV.get(`fail:${ip}`);
  const count = Number(raw || '0') || 0;
  return { blocked: count >= MAX_FAILED_ATTEMPTS, count };
}

export async function recordFailedLogin(env, ip, priorCount) {
  if (!env.SESSIONS_KV) return;
  await env.SESSIONS_KV.put(`fail:${ip}`, String(priorCount + 1), { expirationTtl: LOCKOUT_TTL_SECONDS });
}

export async function clearFailedLogins(env, ip) {
  if (!env.SESSIONS_KV) return;
  await env.SESSIONS_KV.delete(`fail:${ip}`);
}
