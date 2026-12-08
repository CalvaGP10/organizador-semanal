import express from "express";
import cookieParser from "cookie-parser";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db, CATEGORIES } from "./db.js";
import {
  hashPassword,
  verifyPassword,
  normalizeEmail,
  isValidEmail,
  issueVerificationCode,
  checkVerificationCode,
  issuePasswordResetCode,
  resetPassword,
  createSession,
  destroySession,
  requireAuth,
  cleanupExpired,
} from "./auth.js";
import { askAssistant, Anthropic } from "./ai.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const AI_ENABLED = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
const app = express();

app.use(express.json({ limit: "100kb" }));
app.use(cookieParser());

// Proteção simples contra CSRF: requisições que alteram dados precisam ser JSON
// (um formulário de outro site não consegue enviar application/json sem CORS).
app.use("/api", (req, res, next) => {
  if (req.method !== "GET" && !req.is("application/json")) {
    return res.status(415).json({ error: "Envie os dados em JSON." });
  }
  next();
});

app.use(express.static(path.join(here, "..", "public")));

// ---------- Utilidades ----------

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

/** "HH:MM" -> minutos desde 00:00 (aceita 24:00 como fim do dia). */
function parseTime(value) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value || "").trim());
  if (!m) return null;
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  if (Number(m[2]) > 59 || minutes > 24 * 60) return null;
  return minutes;
}

function validateEvent({ title, day, start, end, category }) {
  title = String(title || "").trim().slice(0, 80);
  if (!title) throw badRequest("Dê um nome para a atividade.");
  day = Number(day);
  if (!Number.isInteger(day) || day < 0 || day > 6) throw badRequest("Dia inválido.");
  const start_min = parseTime(start);
  const end_min = parseTime(end);
  if (start_min === null || end_min === null) throw badRequest("Horário inválido (use HH:MM).");
  if (end_min <= start_min) throw badRequest("O horário de término deve ser depois do início.");
  if (!CATEGORIES.includes(category)) category = "outro";
  return { title, day, start_min, end_min, category };
}

function publicUser(u) {
  return { id: u.id, name: u.name, email: u.email, dailyGoalMinutes: u.daily_goal_minutes };
}

/** Datas (YYYY-MM-DD) de segunda a domingo da semana atual, no fuso do servidor. */
function currentWeekDates() {
  const now = new Date();
  const mondayOffset = (now.getDay() + 6) % 7; // getDay: 0 = domingo
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
}

const todayIndex = () => (new Date().getDay() + 6) % 7;

async function loadWeek(userId) {
  const dates = currentWeekDates();
  const events = await db.all("SELECT * FROM events WHERE user_id = ? ORDER BY day, start_min", [
    userId,
  ]);
  const completions = await db.all(
    `SELECT c.event_id, c.date FROM completions c JOIN events e ON e.id = c.event_id
     WHERE e.user_id = ? AND c.date BETWEEN ? AND ?`,
    [userId, dates[0], dates[6]],
  );
  const done = new Set(completions.map((r) => `${r.event_id}|${r.date}`));
  const withDone = events.map((e) => ({ ...e, done: done.has(`${e.id}|${dates[e.day]}`) }));

  const studyProgress = dates.map((_, day) => {
    const study = withDone.filter((e) => e.day === day && e.category === "estudo");
    const sum = (list) => list.reduce((acc, e) => acc + (e.end_min - e.start_min), 0);
    return { planned: sum(study), done: sum(study.filter((e) => e.done)) };
  });
  return { dates, events: withDone, studyProgress };
}

const findUserByEmail = (email) => db.get("SELECT * FROM users WHERE email = ?", [email]);

/** Comandos para apagar uma atividade (e as marcações de concluído dela) do usuário. */
const deleteEventStatements = (eventId, userId) => [
  {
    sql: "DELETE FROM completions WHERE event_id IN (SELECT id FROM events WHERE id = ? AND user_id = ?)",
    args: [eventId, userId],
  },
  { sql: "DELETE FROM events WHERE id = ? AND user_id = ?", args: [eventId, userId] },
];

const insertEventStatement = (userId, e) => ({
  sql: "INSERT INTO events (user_id, title, day, start_min, end_min, category) VALUES (?, ?, ?, ?, ?, ?)",
  args: [userId, e.title, e.day, e.start_min, e.end_min, e.category],
});

// ---------- Contas ----------

app.post("/api/auth/register", async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const name = String(req.body.name || "").trim().slice(0, 60);
  const password = String(req.body.password || "");
  if (!name) throw badRequest("Informe seu nome.");
  if (!isValidEmail(email)) throw badRequest("E-mail inválido.");
  if (password.length < 8) throw badRequest("A senha precisa ter pelo menos 8 caracteres.");

  const existing = await findUserByEmail(email);
  if (existing?.verified) throw badRequest("Já existe uma conta com este e-mail. Faça login.");

  const passwordHash = await hashPassword(password);
  let user;
  if (existing) {
    // Cadastro anterior não confirmado: atualiza os dados e reenvia o código.
    await db.run("UPDATE users SET name = ?, password_hash = ? WHERE id = ?", [
      name,
      passwordHash,
      existing.id,
    ]);
    user = { ...existing, name };
  } else {
    const { lastId } = await db.run(
      "INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)",
      [email, name, passwordHash],
    );
    user = { id: lastId, email, name };
  }
  await issueVerificationCode(user, { force: true });
  res.json({ needsVerification: true, email });
});

app.post("/api/auth/verify", async (req, res) => {
  const user = await findUserByEmail(normalizeEmail(req.body.email));
  if (!user) throw badRequest("Conta não encontrada.");
  if (!user.verified) {
    const result = await checkVerificationCode(user.id, req.body.code);
    if (!result.ok) throw badRequest(result.message);
  }
  await createSession(res, user.id);
  res.json({ user: publicUser(user) });
});

app.post("/api/auth/resend", async (req, res) => {
  const user = await findUserByEmail(normalizeEmail(req.body.email));
  // Não revela se o e-mail existe ou não.
  if (user && !user.verified) await issueVerificationCode(user);
  res.json({ ok: true });
});

app.post("/api/auth/login", async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const user = await findUserByEmail(email);
  const ok = user && (await verifyPassword(String(req.body.password || ""), user.password_hash));
  if (!ok) throw badRequest("E-mail ou senha incorretos.");
  if (!user.verified) {
    try {
      await issueVerificationCode(user);
    } catch (err) {
      if (err.status !== 429) throw err; // código recente ainda vale
    }
    return res.json({ needsVerification: true, email });
  }
  await createSession(res, user.id);
  res.json({ user: publicUser(user) });
});

// Esqueci minha senha: passo 1 — envia o código por e-mail
app.post("/api/auth/forgot", async (req, res) => {
  const email = normalizeEmail(req.body.email);
  if (!isValidEmail(email)) throw badRequest("E-mail inválido.");
  const user = await findUserByEmail(email);
  // Sempre responde igual, para não revelar quais e-mails têm conta.
  if (user) {
    try {
      await issuePasswordResetCode(user);
    } catch (err) {
      if (err.status !== 429) throw err; // código recente ainda vale
    }
  }
  res.json({ ok: true, email });
});

// Esqueci minha senha: passo 2 — confere o código e salva a nova senha
app.post("/api/auth/reset", async (req, res) => {
  const password = String(req.body.password || "");
  if (password.length < 8) throw badRequest("A senha precisa ter pelo menos 8 caracteres.");
  const user = await findUserByEmail(normalizeEmail(req.body.email));
  if (!user) throw badRequest("Código incorreto ou expirado. Peça um novo código.");
  const result = await resetPassword(user.id, req.body.code, password);
  if (!result.ok) throw badRequest(result.message);
  await createSession(res, user.id);
  res.json({ user: publicUser(user) });
});

app.post("/api/auth/logout", async (req, res) => {
  await destroySession(req, res);
  res.json({ ok: true });
});

app.get("/api/me", requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

// Configurações públicas que a página precisa saber (ex.: se o chat de IA aparece)
app.get("/api/config", (req, res) => {
  res.json({ aiEnabled: AI_ENABLED });
});

// ---------- Meta diária de estudo ----------

app.put("/api/goal", requireAuth, async (req, res) => {
  const minutes = Math.round(Number(req.body.minutes));
  if (!Number.isFinite(minutes) || minutes < 0 || minutes > 16 * 60) {
    throw badRequest("Escolha uma meta entre 0 e 16 horas.");
  }
  await db.run("UPDATE users SET daily_goal_minutes = ? WHERE id = ?", [minutes, req.user.id]);
  res.json({ dailyGoalMinutes: minutes });
});

// ---------- Grade semanal ----------

app.get("/api/week", requireAuth, async (req, res) => {
  res.json({ ...(await loadWeek(req.user.id)), todayIndex: todayIndex() });
});

app.post("/api/events", requireAuth, async (req, res) => {
  const { sql, args } = insertEventStatement(req.user.id, validateEvent(req.body));
  const { lastId } = await db.run(sql, args);
  res.json({ id: lastId });
});

app.put("/api/events/:id", requireAuth, async (req, res) => {
  const e = validateEvent(req.body);
  const { changes } = await db.run(
    `UPDATE events SET title = ?, day = ?, start_min = ?, end_min = ?, category = ?
     WHERE id = ? AND user_id = ?`,
    [e.title, e.day, e.start_min, e.end_min, e.category, Number(req.params.id), req.user.id],
  );
  if (!changes) return res.status(404).json({ error: "Atividade não encontrada." });
  res.json({ ok: true });
});

app.delete("/api/events/:id", requireAuth, async (req, res) => {
  await db.batch(deleteEventStatements(Number(req.params.id), req.user.id));
  res.json({ ok: true });
});

// Marca/desmarca um bloco como concluído nesta semana
app.post("/api/events/:id/done", requireAuth, async (req, res) => {
  const event = await db.get("SELECT * FROM events WHERE id = ? AND user_id = ?", [
    Number(req.params.id),
    req.user.id,
  ]);
  if (!event) return res.status(404).json({ error: "Atividade não encontrada." });
  const date = currentWeekDates()[event.day];
  if (req.body.done) {
    await db.run("INSERT OR IGNORE INTO completions (event_id, date) VALUES (?, ?)", [event.id, date]);
  } else {
    await db.run("DELETE FROM completions WHERE event_id = ? AND date = ?", [event.id, date]);
  }
  res.json({ ok: true });
});

// ---------- Assistente de IA (só funciona com ANTHROPIC_API_KEY configurada) ----------

app.use("/api/ai", (req, res, next) => {
  if (!AI_ENABLED) return res.status(503).json({ error: "O assistente de IA está desativado." });
  next();
});

app.post("/api/ai/chat", requireAuth, async (req, res) => {
  const raw = Array.isArray(req.body.history) ? req.body.history.slice(-20) : [];
  const history = raw
    .filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }))
    .filter((m) => m.content.trim());
  while (history.length && history[0].role !== "user") history.shift();
  if (!history.length || history.at(-1).role !== "user") throw badRequest("Mensagem vazia.");

  const week = await loadWeek(req.user.id);
  const reply = await askAssistant({
    user: req.user,
    events: week.events,
    studyProgress: week.studyProgress,
    todayIndex: todayIndex(),
    history,
  });
  res.json(reply);
});

// Aplica as sugestões da IA depois que o usuário confirma (tudo numa transação só)
app.post("/api/ai/apply", requireAuth, async (req, res) => {
  const add = Array.isArray(req.body.adicionar) ? req.body.adicionar.slice(0, 60) : [];
  const remove = Array.isArray(req.body.remover) ? req.body.remover.slice(0, 200) : [];
  const goal = req.body.nova_meta_minutos;

  const statements = [
    ...remove.flatMap((id) => deleteEventStatements(Number(id), req.user.id)),
    ...add.map((a) =>
      insertEventStatement(
        req.user.id,
        validateEvent({ title: a.titulo, day: a.dia, start: a.inicio, end: a.fim, category: a.categoria }),
      ),
    ),
  ];
  if (Number.isInteger(goal) && goal >= 0 && goal <= 16 * 60) {
    statements.push({
      sql: "UPDATE users SET daily_goal_minutes = ? WHERE id = ?",
      args: [goal, req.user.id],
    });
  }
  await db.batch(statements);
  res.json({ ok: true });
});

// ---------- Erros ----------

app.use("/api", (req, res) => res.status(404).json({ error: "Rota não encontrada." }));

app.use((err, req, res, _next) => {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.CredentialsError) {
    console.error("[IA] Chave da API inválida ou ausente.");
    return res.status(503).json({ error: "Assistente de IA não configurado (verifique ANTHROPIC_API_KEY)." });
  }
  if (err instanceof Anthropic.RateLimitError) {
    return res.status(429).json({ error: "A IA está ocupada agora. Tente de novo em instantes." });
  }
  if (err instanceof Anthropic.APIError) {
    console.error("[IA]", err.status, err.message);
    return res.status(502).json({ error: "Falha ao falar com a IA. Tente novamente." });
  }
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? "Erro interno do servidor." : err.message });
});

const cleanup = () => cleanupExpired().catch((err) => console.error("[limpeza]", err.message));
cleanup();
setInterval(cleanup, 60 * 60 * 1000).unref();

const port = Number(process.env.PORT || 3000);
app.listen(port, () => {
  console.log(`Organizador Semanal rodando em http://localhost:${port}`);
  console.log(`[IA] assistente ${AI_ENABLED ? "ativado" : "desativado (sem ANTHROPIC_API_KEY)"}`);
});
