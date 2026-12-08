import { createClient } from "@libsql/client";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Banco de dados:
// - Com TURSO_DATABASE_URL configurado, usa o Turso (banco SQLite na nuvem, tem plano grátis).
// - Sem ele, usa um arquivo local em data/organizador.db (bom para testar no computador).
let url = process.env.TURSO_DATABASE_URL;
if (!url) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dataDir = path.join(here, "..", "data");
  mkdirSync(dataDir, { recursive: true });
  url = pathToFileURL(path.join(dataDir, "organizador.db")).href;
}
const isLocal = url.startsWith("file:");

const client = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });

/** Converte as linhas do libsql em objetos simples { coluna: valor }. */
function toObjects(rs) {
  return rs.rows.map((row) => Object.fromEntries(rs.columns.map((c, i) => [c, row[i]])));
}

export const db = {
  /** Todas as linhas. */
  async all(sql, args = []) {
    return toObjects(await client.execute({ sql, args }));
  },
  /** Primeira linha ou undefined. */
  async get(sql, args = []) {
    return (await this.all(sql, args))[0];
  },
  /** Executa um comando; devolve { changes, lastId }. */
  async run(sql, args = []) {
    const rs = await client.execute({ sql, args });
    return {
      changes: rs.rowsAffected,
      lastId: rs.lastInsertRowid === undefined ? undefined : Number(rs.lastInsertRowid),
    };
  },
  /** Vários comandos numa transação só (ou tudo é gravado, ou nada). */
  async batch(statements) {
    if (statements.length) await client.batch(statements, "write");
  },
};

if (isLocal) await client.execute("PRAGMA journal_mode = WAL");

await client.executeMultiple(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    verified INTEGER NOT NULL DEFAULT 0,
    daily_goal_minutes INTEGER NOT NULL DEFAULT 120,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Códigos de confirmação enviados por e-mail (guardados como hash)
  CREATE TABLE IF NOT EXISTS email_codes (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    code_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    sent_at INTEGER NOT NULL
  );

  -- Códigos para redefinir a senha (guardados como hash)
  CREATE TABLE IF NOT EXISTS password_resets (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    code_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    sent_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

  -- Atividades da grade semanal (repetem toda semana).
  -- day: 0 = segunda ... 6 = domingo. start_min/end_min: minutos desde 00:00.
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    day INTEGER NOT NULL CHECK (day BETWEEN 0 AND 6),
    start_min INTEGER NOT NULL,
    end_min INTEGER NOT NULL,
    category TEXT NOT NULL DEFAULT 'outro'
  );
  CREATE INDEX IF NOT EXISTS idx_events_user ON events(user_id);

  -- Blocos marcados como concluídos em uma data específica (YYYY-MM-DD)
  CREATE TABLE IF NOT EXISTS completions (
    event_id INTEGER NOT NULL REFERENCES events(id),
    date TEXT NOT NULL,
    PRIMARY KEY (event_id, date)
  );
`);

console.log(`[banco] usando ${isLocal ? "arquivo local (data/organizador.db)" : "Turso"}`);

export const CATEGORIES = ["estudo", "trabalho", "lazer", "saude", "outro"];
