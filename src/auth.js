import crypto from "node:crypto";
import { promisify } from "node:util";
import { db } from "./db.js";
import { sendVerificationEmail } from "./mailer.js";

const scrypt = promisify(crypto.scrypt);

const SESSION_DAYS = 30;
const CODE_MINUTES = 15;
const CODE_MAX_ATTEMPTS = 5;
const CODE_RESEND_SECONDS = 60;
export const SESSION_COOKIE = "sid";

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `${salt.toString("hex")}:${key.toString("hex")}`;
}

export async function verifyPassword(password, stored) {
  const [saltHex, keyHex] = stored.split(":");
  const key = await scrypt(password, Buffer.from(saltHex, "hex"), 64);
  const expected = Buffer.from(keyHex, "hex");
  return expected.length === key.length && crypto.timingSafeEqual(expected, key);
}

export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function isValidEmail(email) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/** Gera um novo código de 6 dígitos, salva o hash e envia por e-mail. */
export async function issueVerificationCode(user, { force = false } = {}) {
  const now = Date.now();
  const existing = db.prepare("SELECT sent_at FROM email_codes WHERE user_id = ?").get(user.id);
  if (!force && existing && now - existing.sent_at < CODE_RESEND_SECONDS * 1000) {
    const wait = Math.ceil((CODE_RESEND_SECONDS * 1000 - (now - existing.sent_at)) / 1000);
    const err = new Error(`Aguarde ${wait}s para pedir um novo código.`);
    err.status = 429;
    throw err;
  }
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  db.prepare(
    `INSERT INTO email_codes (user_id, code_hash, expires_at, attempts, sent_at)
     VALUES (?, ?, ?, 0, ?)
     ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash,
       expires_at = excluded.expires_at, attempts = 0, sent_at = excluded.sent_at`,
  ).run(user.id, sha256(code), now + CODE_MINUTES * 60 * 1000, now);
  await sendVerificationEmail(user.email, user.name, code);
}

/** Confere o código digitado. Retorna true se a conta foi confirmada. */
export function checkVerificationCode(userId, code) {
  const row = db.prepare("SELECT * FROM email_codes WHERE user_id = ?").get(userId);
  if (!row) return { ok: false, message: "Nenhum código ativo. Peça um novo código." };
  if (Date.now() > row.expires_at) return { ok: false, message: "Código expirado. Peça um novo código." };
  if (row.attempts >= CODE_MAX_ATTEMPTS)
    return { ok: false, message: "Muitas tentativas. Peça um novo código." };

  const given = Buffer.from(sha256(String(code || "").trim()));
  const expected = Buffer.from(row.code_hash);
  if (!crypto.timingSafeEqual(given, expected)) {
    db.prepare("UPDATE email_codes SET attempts = attempts + 1 WHERE user_id = ?").run(userId);
    return { ok: false, message: "Código incorreto." };
  }
  db.prepare("DELETE FROM email_codes WHERE user_id = ?").run(userId);
  db.prepare("UPDATE users SET verified = 1 WHERE id = ?").run(userId);
  return { ok: true };
}

export function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expires = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
    sha256(token),
    userId,
    expires,
  );
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE === "true",
    expires: new Date(expires),
    path: "/",
  });
}

export function destroySession(req, res) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  res.clearCookie(SESSION_COOKIE, { path: "/" });
}

/** Middleware: exige usuário logado e com e-mail confirmado. */
export function requireAuth(req, res, next) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return res.status(401).json({ error: "Faça login para continuar." });
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.verified, u.daily_goal_minutes, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    )
    .get(sha256(token));
  if (!row || row.expires_at < Date.now() || !row.verified) {
    return res.status(401).json({ error: "Sessão expirada. Faça login novamente." });
  }
  req.user = row;
  next();
}

export function cleanupExpired() {
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
}
