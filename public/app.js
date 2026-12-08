const DAYS = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];
const DAYS_SHORT = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
const CATEGORIES = {
  estudo: "Estudo",
  trabalho: "Trabalho",
  lazer: "Lazer",
  saude: "Saúde",
  outro: "Outro",
};

const $ = (sel) => document.querySelector(sel);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  for (const c of children) node.append(c);
  return node;
};

const state = { user: null, week: null, chat: [], pendingEmail: null, editing: null };

// ---------- API ----------

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || "Algo deu errado.");
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- Utilidades de horário ----------

const toHHMM = (min) =>
  `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

function formatHours(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m}min`;
  return m ? `${h}h${String(m).padStart(2, "0")}` : `${h}h`;
}

// ---------- Contas ----------

function showAuth(which) {
  $("#app").classList.add("hidden");
  $("#auth").classList.remove("hidden");
  for (const id of ["login", "register", "verify", "forgot", "reset"]) {
    $(`#${id}-form`).classList.toggle("hidden", id !== which);
  }
  setAuthMsg("");
}

function setAuthMsg(text, ok = false) {
  const m = $("#auth-msg");
  m.textContent = text;
  m.classList.toggle("ok", ok);
}

function goVerify(email) {
  state.pendingEmail = email;
  $("#verify-email").textContent = email;
  showAuth("verify");
  setAuthMsg("Código enviado! Confira sua caixa de entrada (e o spam).", true);
}

async function handleAuthForm(form, path) {
  const btn = form.querySelector("button[type=submit]");
  btn.disabled = true;
  setAuthMsg("");
  try {
    const body = Object.fromEntries(new FormData(form));
    if (path === "/api/auth/verify") body.email = state.pendingEmail;
    const data = await api(path, { method: "POST", body });
    if (data.needsVerification) return goVerify(data.email);
    form.reset();
    await enterApp(data.user);
  } catch (err) {
    setAuthMsg(err.message);
  } finally {
    btn.disabled = false;
  }
}

$("#login-form").addEventListener("submit", (e) => {
  e.preventDefault();
  handleAuthForm(e.target, "/api/auth/login");
});
$("#register-form").addEventListener("submit", (e) => {
  e.preventDefault();
  handleAuthForm(e.target, "/api/auth/register");
});
$("#verify-form").addEventListener("submit", (e) => {
  e.preventDefault();
  handleAuthForm(e.target, "/api/auth/verify");
});
// ---------- Esqueci minha senha ----------

async function requestReset(email) {
  await api("/api/auth/forgot", { method: "POST", body: { email } });
  state.pendingEmail = email;
  $("#reset-email").textContent = email;
}

$("#forgot-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector("button[type=submit]");
  btn.disabled = true;
  try {
    await requestReset(e.target.email.value.trim());
    showAuth("reset");
    setAuthMsg("Confira sua caixa de entrada (e o spam).", true);
  } catch (err) {
    setAuthMsg(err.message);
  } finally {
    btn.disabled = false;
  }
});

$("#reset-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.password.value !== f.confirm.value) return setAuthMsg("As senhas não são iguais.");
  const btn = f.querySelector("button[type=submit]");
  btn.disabled = true;
  try {
    const data = await api("/api/auth/reset", {
      method: "POST",
      body: { email: state.pendingEmail, code: f.code.value, password: f.password.value },
    });
    f.reset();
    await enterApp(data.user);
  } catch (err) {
    setAuthMsg(err.message);
  } finally {
    btn.disabled = false;
  }
});

$("#resend-reset").addEventListener("click", async (e) => {
  e.preventDefault();
  try {
    await requestReset(state.pendingEmail);
    setAuthMsg("Se o e-mail tiver conta, um novo código foi enviado.", true);
  } catch (err) {
    setAuthMsg(err.message);
  }
});

$("#resend-code").addEventListener("click", async (e) => {
  e.preventDefault();
  try {
    await api("/api/auth/resend", { method: "POST", body: { email: state.pendingEmail } });
    setAuthMsg("Novo código enviado.", true);
  } catch (err) {
    setAuthMsg(err.message);
  }
});
document.querySelectorAll("[data-go]").forEach((a) =>
  a.addEventListener("click", (e) => {
    e.preventDefault();
    showAuth(a.dataset.go);
  }),
);

$("#logout").addEventListener("click", async () => {
  await api("/api/auth/logout", { method: "POST", body: {} }).catch(() => {});
  state.user = null;
  state.chat = [];
  showAuth("login");
});

async function enterApp(user) {
  state.user = user;
  $("#auth").classList.add("hidden");
  $("#app").classList.remove("hidden");
  $("#hello").textContent = `Olá, ${user.name}`;
  $("#goal-form").hours.value = +(user.dailyGoalMinutes / 60).toFixed(2);
  await refreshWeek();
}

// ---------- Meta diária ----------

$("#goal-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const minutes = Math.round(Number(e.target.hours.value) * 60);
  try {
    const data = await api("/api/goal", { method: "PUT", body: { minutes } });
    state.user.dailyGoalMinutes = data.dailyGoalMinutes;
    renderGoal();
  } catch (err) {
    alert(err.message);
  }
});

function renderGoal() {
  const goal = state.user.dailyGoalMinutes;
  const box = $("#goal-days");
  box.replaceChildren();
  state.week.studyProgress.forEach((p, i) => {
    const pct = (v) => (goal ? Math.min(100, (v / goal) * 100) : v ? 100 : 0);
    const bar = el(
      "div",
      { className: "bar" },
      el("div", { className: "planned", style: `width:${pct(p.planned)}%` }),
      el("div", { className: "done", style: `width:${pct(p.done)}%` }),
    );
    const day = el(
      "div",
      { className: "goal-day" },
      el("div", { className: "goal-label", textContent: DAYS_SHORT[i] }),
      bar,
      el("div", {
        className: "goal-nums",
        textContent: `${formatHours(p.done)} / ${formatHours(goal)}`,
        title: `Planejado: ${formatHours(p.planned)}`,
      }),
    );
    day.classList.toggle("today", i === state.week.todayIndex);
    day.classList.toggle("reached", goal > 0 && p.done >= goal);
    box.append(day);
  });
}

// ---------- Grade ----------

async function refreshWeek() {
  state.week = await api("/api/week");
  renderGoal();
  renderGrid();
}

function renderLegend() {
  $("#legend").replaceChildren(
    ...Object.entries(CATEGORIES).map(([key, label]) =>
      el("span", { textContent: label, style: `--c: var(--${key})` }),
    ),
  );
}

function renderGrid() {
  const { events, dates, todayIndex } = state.week;
  const hourPx = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--hour"));
  const firstHour = Math.min(6, ...events.map((e) => Math.floor(e.start_min / 60)));
  const lastHour = Math.max(24, ...events.map((e) => Math.ceil(e.end_min / 60)));
  const height = (lastHour - firstHour) * hourPx;

  const grid = $("#grid");
  grid.replaceChildren(el("div", { className: "col-head" }));
  DAYS_SHORT.forEach((d, i) => {
    const [, mm, dd] = dates[i].split("-");
    const head = el("div", { className: "col-head" }, d, el("small", { textContent: `${dd}/${mm}` }));
    head.classList.toggle("today", i === todayIndex);
    grid.append(head);
  });

  const hours = el("div", { className: "hours", style: `height:${height}px` });
  for (let h = firstHour; h < lastHour; h++) hours.append(el("div", { textContent: `${h}h` }));
  grid.append(hours);

  for (let day = 0; day < 7; day++) {
    const col = el("div", { className: "day-col", style: `height:${height}px` });
    col.classList.toggle("today", day === todayIndex);
    col.addEventListener("click", (e) => {
      if (e.target !== col) return;
      const minute = Math.floor((e.offsetY / hourPx) * 2) * 30 + firstHour * 60; // arredonda p/ 30min
      openEventDialog(null, { day, start_min: minute, end_min: Math.min(minute + 60, 24 * 60) });
    });
    for (const ev of events.filter((e) => e.day === day)) {
      const top = ((ev.start_min - firstHour * 60) / 60) * hourPx;
      const h = Math.max(((ev.end_min - ev.start_min) / 60) * hourPx - 2, 16);
      const block = el(
        "div",
        {
          className: `event${ev.done ? " done" : ""}`,
          style: `top:${top}px;height:${h}px;--c:var(--${ev.category})`,
          title: `${ev.title}\n${toHHMM(ev.start_min)}–${toHHMM(ev.end_min)} · ${CATEGORIES[ev.category]}`,
        },
        el("span", { className: "t", textContent: ev.title }),
        `${toHHMM(ev.start_min)}–${toHHMM(ev.end_min)}`,
      );
      block.addEventListener("click", () => openEventDialog(ev));
      col.append(block);
    }
    grid.append(col);
  }
}

// ---------- Modal de atividade ----------

const dialog = $("#event-dialog");
const form = $("#event-form");
form.day.append(...DAYS.map((d, i) => el("option", { value: i, textContent: d })));
form.category.append(
  ...Object.entries(CATEGORIES).map(([v, t]) => el("option", { value: v, textContent: t })),
);

function openEventDialog(ev, defaults = {}) {
  state.editing = ev;
  const src = ev || { title: "", category: "estudo", ...defaults };
  $("#event-dialog-title").textContent = ev ? "Editar atividade" : "Nova atividade";
  form.title.value = src.title;
  form.day.value = src.day ?? state.week.todayIndex;
  form.start.value = toHHMM(src.start_min ?? 8 * 60);
  form.end.value = toHHMM((src.end_min ?? 9 * 60) % (24 * 60));
  form.category.value = src.category;
  form.done.checked = !!ev?.done;
  $("#done-wrap").classList.toggle("hidden", !ev);
  $("#delete-event").classList.toggle("hidden", !ev);
  $("#event-msg").textContent = "";
  dialog.showModal();
  form.title.focus();
}

$("#new-event").addEventListener("click", () => openEventDialog(null));
$("#cancel-event").addEventListener("click", () => dialog.close());

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = {
    title: form.title.value,
    day: Number(form.day.value),
    start: form.start.value,
    end: form.end.value === "00:00" ? "24:00" : form.end.value,
    category: form.category.value,
  };
  try {
    const ev = state.editing;
    if (ev) {
      await api(`/api/events/${ev.id}`, { method: "PUT", body });
      if (form.done.checked !== ev.done) {
        await api(`/api/events/${ev.id}/done`, { method: "POST", body: { done: form.done.checked } });
      }
    } else {
      await api("/api/events", { method: "POST", body });
    }
    dialog.close();
    await refreshWeek();
  } catch (err) {
    $("#event-msg").textContent = err.message;
  }
});

$("#delete-event").addEventListener("click", async () => {
  if (!state.editing || !confirm(`Excluir "${state.editing.title}"?`)) return;
  await api(`/api/events/${state.editing.id}`, { method: "DELETE" });
  dialog.close();
  await refreshWeek();
});

// ---------- Chat com a IA ----------

const chatLog = $("#chat-log");

function addBubble(text, role) {
  const b = el("div", { className: `bubble ${role}`, textContent: text });
  chatLog.append(b);
  chatLog.scrollTop = chatLog.scrollHeight;
  return b;
}

function renderSuggestion(reply) {
  const byId = new Map(state.week.events.map((e) => [e.id, e]));
  const items = [
    ...reply.remover
      .filter((id) => byId.has(id))
      .map((id) => {
        const e = byId.get(id);
        return el("li", {
          className: "rem",
          textContent: `− ${e.title} (${DAYS_SHORT[e.day]} ${toHHMM(e.start_min)}–${toHHMM(e.end_min)})`,
        });
      }),
    ...reply.adicionar.map((a) =>
      el("li", {
        className: "add",
        textContent: `+ ${a.titulo} (${DAYS_SHORT[a.dia] ?? "?"} ${a.inicio}–${a.fim})`,
      }),
    ),
  ];
  if (reply.nova_meta_minutos != null) {
    items.push(el("li", { textContent: `🎯 Meta diária: ${formatHours(reply.nova_meta_minutos)}` }));
  }
  if (!items.length) return;

  const applyBtn = el("button", { className: "small primary", textContent: "Aplicar mudanças" });
  const discardBtn = el("button", { className: "small", textContent: "Descartar" });
  const box = el(
    "div",
    { className: "suggestion" },
    el("strong", { textContent: "Sugestões para a grade:" }),
    el("ul", {}, ...items),
    el("div", { className: "actions" }, applyBtn, discardBtn),
  );
  applyBtn.addEventListener("click", async () => {
    applyBtn.disabled = discardBtn.disabled = true;
    try {
      await api("/api/ai/apply", { method: "POST", body: reply });
      if (reply.nova_meta_minutos != null) {
        state.user.dailyGoalMinutes = reply.nova_meta_minutos;
        $("#goal-form").hours.value = +(reply.nova_meta_minutos / 60).toFixed(2);
      }
      box.replaceChildren(el("span", { textContent: "✅ Mudanças aplicadas na grade." }));
      await refreshWeek();
    } catch (err) {
      applyBtn.disabled = discardBtn.disabled = false;
      addBubble(err.message, "assistant error");
    }
  });
  discardBtn.addEventListener("click", () =>
    box.replaceChildren(el("span", { className: "muted", textContent: "Sugestões descartadas." })),
  );
  chatLog.append(box);
  chatLog.scrollTop = chatLog.scrollHeight;
}

$("#chat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = e.target.msg;
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  addBubble(text, "user");
  state.chat.push({ role: "user", content: text });

  const btn = e.target.querySelector("button");
  btn.disabled = true;
  const thinking = addBubble("Pensando…", "assistant");
  try {
    const reply = await api("/api/ai/chat", { method: "POST", body: { history: state.chat } });
    thinking.textContent = reply.resposta;
    state.chat.push({ role: "assistant", content: reply.resposta });
    renderSuggestion(reply);
  } catch (err) {
    thinking.remove();
    state.chat.pop();
    addBubble(err.message, "assistant error");
    if (err.status === 401) showAuth("login");
  } finally {
    btn.disabled = false;
  }
});

$("#chat-form").msg.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    e.target.form.requestSubmit();
  }
});

// ---------- Início ----------

renderLegend();

// Sem chave da IA configurada no servidor, o chat nem aparece.
api("/api/config")
  .then(({ aiEnabled }) => {
    $("#chat").classList.toggle("hidden", !aiEnabled);
    $("#layout").classList.toggle("no-ai", !aiEnabled);
  })
  .catch(() => {});

api("/api/me")
  .then((d) => enterApp(d.user))
  .catch(() => showAuth("login"));
