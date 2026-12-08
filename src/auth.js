import crypto from "node:crypto";
import { promisify } from "node:util";
import { db } from "./db.js";
import { sendVerificationEmail, sendPasswordResetEmail } from "./mailer.js";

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

// Dois tipos de código enviados por e-mail: confirmar a conta e redefinir a senha.
const CODE_KINDS = {
  verify: { table: "email_codes", send: sendVerificationEmail },
  reset: { table: "password_resets", send: sendPasswordResetEmail },
};

/** Gera um novo código de 6 dígitos, salva o hash e envia por e-mail. */
async function issueCode(kind, user, { force = false } = {}) {
  const { table, send } = CODE_KINDS[kind];
  const now = Date.now();
  const existing = await db.get(`SELECT sent_at FROM ${table} WHERE user_id = ?`, [user.id]);
  if (!force && existing && now - existing.sent_at < CODE_RESEND_SECONDS * 1000) {
    const wait = Math.ceil((CODE_RESEND_SECONDS * 1000 - (now - existing.sent_at)) / 1000);
    const err = new Error(`Aguarde ${wait}s para pedir um novo código.`);
    err.status = 429;
    throw err;
  }
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  await db.run(
    `INSERT INTO ${table} (user_id, code_hash, expires_at, attempts, sent_at)
     VALUES (?, ?, ?, 0, ?)
     ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash,
       expires_at = excluded.expires_at, attempts = 0, sent_at = excluded.sent_at`,
    [user.id, sha256(code), now + CODE_MINUTES * 60 * 1000, now],
  );
  await send(user.email, user.name, code);
}

/** Confere um código digitado; se estiver certo, apaga o código (uso único). */
async function consumeCode(kind, userId, code) {
  const { table } = CODE_KINDS[kind];
  const row = await db.get(`SELECT * FROM ${table} WHERE user_id = ?`, [userId]);
  if (!row) return { ok: false, message: "Nenhum código ativo. Peça um novo código." };
  if (Date.now() > row.expires_at) return { ok: false, message: "Código expirado. Peça um novo código." };
  if (row.attempts >= CODE_MAX_ATTEMPTS)
    return { ok: false, message: "Muitas tentativas. Peça um novo código." };

  const given = Buffer.from(sha256(String(code || "").trim()));
  const expected = Buffer.from(row.code_hash);
  if (!crypto.timingSafeEqual(given, expected)) {
    await db.run(`UPDATE ${table} SET attempts = attempts + 1 WHERE user_id = ?`, [userId]);
    return { ok: false, message: "Código incorreto." };
  }
  // Apaga só se o código ainda for este (evita usar o mesmo código duas vezes ao mesmo tempo).
  const { changes } = await db.run(`DELETE FROM ${table} WHERE user_id = ? AND code_hash = ?`, [
    userId,
    row.code_hash,
  ]);
  if (!changes) return { ok: false, message: "Código já utilizado. Peça um novo código." };
  return { ok: true };
}

export const issueVerificationCode = (user, opts) => issueCode("verify", user, opts);
export const issuePasswordResetCode = (user) => issueCode("reset", user);

/** Confere o código de confirmação da conta e marca o e-mail como confirmado. */
export async function checkVerificationCode(userId, code) {
  const result = await consumeCode("verify", userId, code);
  if (result.ok) await db.run("UPDATE users SET verified = 1 WHERE id = ?", [userId]);
  return result;
}

/**
 * Confere o código de redefinição e troca a senha. Também confirma o e-mail
 * (a pessoa provou que recebe e-mails nele) e encerra todas as sessões abertas.
 */
export async function resetPassword(userId, code, newPassword) {
  const result = await consumeCode("reset", userId, code);
  if (!result.ok) return result;
  const hash = await hashPassword(newPassword);
  await db.batch([
    { sql: "UPDATE users SET password_hash = ?, verified = 1 WHERE id = ?", args: [hash, userId] },
    { sql: "DELETE FROM sessions WHERE user_id = ?", args: [userId] },
    { sql: "DELETE FROM email_codes WHERE user_id = ?", args: [userId] },
  ]);
  return { ok: true };
}

export async function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expires = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  await db.run("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)", [
    sha256(token),
    userId,
    expires,
  ]);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE === "true",
    expires: new Date(expires),
    path: "/",
  });
}

export async function destroySession(req, res) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token) await db.run("DELETE FROM sessions WHERE token_hash = ?", [sha256(token)]);
  res.clearCookie(SESSION_COOKIE, { path: "/" });
}

/** Middleware: exige usuário logado e com e-mail confirmado. */
export async function requireAuth(req, res, next) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return res.status(401).json({ error: "Faça login para continuar." });
  const row = await db.get(
    `SELECT u.id, u.email, u.name, u.verified, u.daily_goal_minutes, s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    [sha256(token)],
  );
  if (!row || row.expires_at < Date.now() || !row.verified) {
    return res.status(401).json({ error: "Sessão expirada. Faça login novamente." });
  }
  req.user = row;
  next();
}

export async function cleanupExpired() {
  await db.run("DELETE FROM sessions WHERE expires_at < ?", [Date.now()]);
}
