import { env } from "cloudflare:workers";

// Beta gate session: an HMAC-SHA256 signed cookie holding the whitelisted email.
// This stands in for the Cloudflare Access portal until the first deploy + Zero
// Trust hostname exist (see VAKOMANA_JOBS_OS.md section 7, Day 1).

const COOKIE_NAME = "vk_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function sign(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return toBase64Url(new Uint8Array(signature));
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function normaliseEmail(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export async function isWhitelisted(email: string): Promise<boolean> {
  const normalised = normaliseEmail(email);
  if (!normalised) return false;
  const row = await env.DB.prepare("SELECT email FROM beta_allowlist WHERE email = ?")
    .bind(normalised)
    .first();
  return Boolean(row);
}

export async function createSessionCookie(email: string): Promise<string> {
  const payload = toBase64Url(
    encoder.encode(JSON.stringify({ email: normaliseEmail(email), iat: Date.now() })),
  );
  const signature = await sign(payload, env.SESSION_SECRET);
  return [
    `${COOKIE_NAME}=${payload}.${signature}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ].join("; ");
}

export function clearSessionCookie(): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

export async function getSessionEmail(request: Request): Promise<string | null> {
  const raw = readCookie(request, COOKIE_NAME);
  if (!raw) return null;

  const separator = raw.lastIndexOf(".");
  if (separator <= 0) return null;

  const payload = raw.slice(0, separator);
  const signature = raw.slice(separator + 1);
  const expected = await sign(payload, env.SESSION_SECRET);
  if (!safeEqual(expected, signature)) return null;

  try {
    const data = JSON.parse(decoder.decode(fromBase64Url(payload))) as { email?: unknown };
    const email = normaliseEmail(data.email);
    return email || null;
  } catch {
    return null;
  }
}
