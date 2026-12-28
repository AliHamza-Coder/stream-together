import "server-only";
import db from "./client";

let tablePromise: Promise<any> | null = null;
const ensureSettingsTable = async () => {
  if (!tablePromise) {
    tablePromise = db
      .execute(
        `CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        )`
      )
      .catch(() => {
        tablePromise = null;
      });
  }
  await tablePromise;
};

let cache: { value: string | null; at: number } = { value: null, at: 0 };
const CACHE_TTL_MS = 10_000;

export const getAppSetting = async (key: string): Promise<string | null> => {
  await ensureSettingsTable();
  try {
    const res = await db.execute({
      sql: "SELECT value FROM app_settings WHERE key = ? LIMIT 1",
      args: [key],
    });
    const row = res.rows?.[0];
    if (!row) return null;
    const val = String((row as any).value ?? (row as any)[0] ?? "").trim();
    return val || null;
  } catch {
    return null;
  }
};

export const setAppSetting = async (key: string, value: string) => {
  await ensureSettingsTable();
  const clean = value.trim();
  if (!clean) {
    await db.execute({
      sql: "DELETE FROM app_settings WHERE key = ?",
      args: [key],
    });
  } else {
    await db.execute({
      sql: `INSERT INTO app_settings (key, value, updated_at)
            VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      args: [key, clean],
    });
  }
  if (key === "realtime_url") {
    cache = { value: clean || null, at: Date.now() };
  }
};

export const resolveRealtimeUrl = async (): Promise<{
  realtimeUrl: string | null;
  source: "db" | "env" | "none";
}> => {
  const now = Date.now();
  if (now - cache.at < CACHE_TTL_MS && cache.value !== null) {
    return { realtimeUrl: cache.value, source: "db" };
  }
  const dbUrl = await getAppSetting("realtime_url");
  if (dbUrl) {
    cache = { value: dbUrl, at: now };
    return { realtimeUrl: dbUrl, source: "db" };
  }
  const envUrl = (process.env.NEXT_PUBLIC_REALTIME_URL || "").trim();
  if (envUrl) {
    return { realtimeUrl: envUrl.replace(/\/+$/, ""), source: "env" };
  }
  return { realtimeUrl: null, source: "none" };
};
