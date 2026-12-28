"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";

export default function AdminPage() {
  const [realtimeUrl, setRealtimeUrl] = useState("");
  const [savedUrl, setSavedUrl] = useState<string | null>(null);
  const [source, setSource] = useState<"db" | "env" | "none">("none");
  const [adminProtected, setAdminProtected] = useState(false);
  const [adminSecret, setAdminSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    type: "ok" | "error" | "info";
    text: string;
  } | null>(null);
  const [healthResult, setHealthResult] = useState<any>(null);

  const loadConfig = async () => {
    try {
      const res = await fetch("/api/realtime/config", { cache: "no-store" });
      const data = await res.json();
      setSavedUrl(data.realtimeUrl || null);
      setRealtimeUrl(data.realtimeUrl || "");
      setSource(data.source || "none");
      setAdminProtected(Boolean(data.adminProtected));
    } catch {
      setStatusMessage({
        type: "error",
        text: "Failed to load current realtime configuration.",
      });
    }
  };

  useEffect(() => {
    loadConfig();
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/realtime/config", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(adminSecret ? { "x-admin-secret": adminSecret } : {}),
        },
        body: JSON.stringify({ realtimeUrl }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMessage({
          type: "error",
          text: data?.error || "Failed to save configuration.",
        });
        return;
      }
      setSavedUrl(data.realtimeUrl || null);
      setSource(data.source || "none");
      setStatusMessage({
        type: "ok",
        text: data.realtimeUrl
          ? "Backend URL saved. Reload clients to connect to the new realtime server."
          : "Backend URL cleared. App is now running in database-only mode (no backend required).",
      });
    } catch {
      setStatusMessage({
        type: "error",
        text: "Network error while saving configuration.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    setRealtimeUrl("");
    setSaving(true);
    setStatusMessage(null);
    setHealthResult(null);
    try {
      const res = await fetch("/api/realtime/config", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(adminSecret ? { "x-admin-secret": adminSecret } : {}),
        },
        body: JSON.stringify({ realtimeUrl: "" }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMessage({
          type: "error",
          text: data?.error || "Failed to clear configuration.",
        });
        return;
      }
      setSavedUrl(data.realtimeUrl || null);
      setSource(data.source || "none");
      setStatusMessage({
        type: "info",
        text: "Cleared database override. App will run safely without the Socket.IO backend unless NEXT_PUBLIC_REALTIME_URL is set.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setHealthResult(null);
    try {
      const target = realtimeUrl.trim();
      const qs = target
        ? `health=1&url=${encodeURIComponent(target)}`
        : "health=1";
      const res = await fetch(`/api/realtime/config?${qs}`, {
        cache: "no-store",
      });
      const data = await res.json();
      setHealthResult(data);
    } catch (err: any) {
      setHealthResult({ ok: false, error: err?.message || "Health check failed" });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="min-h-screen bg-primary text-secondary px-4 py-10">
      <div className="mx-auto max-w-xl rounded-xl border border-neutral-800 bg-neutral-900/50 p-6 sm:p-8 shadow-xl">
        <div className="flex items-center justify-between gap-4 mb-6">
          <div>
            <h1 className="text-2xl font-semibold">Realtime Backend Admin</h1>
            <p className="text-xs text-neutral-400 mt-1">
              Configure your self-hosted Socket.IO server URL (Nginx or Cloudflare Tunnel).
            </p>
          </div>
          <Link
            href="/"
            className="rounded-lg border border-neutral-700 px-3 py-1.5 text-xs font-medium hover:bg-neutral-800"
          >
            Back to App
          </Link>
        </div>

        <div className="mb-6 rounded-lg border border-neutral-800 bg-black/30 p-3 text-xs space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-neutral-400">Active backend URL</span>
            <span className="font-mono text-neutral-200 truncate max-w-[65%]">
              {savedUrl || "None (offline-safe mode)"}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-neutral-400">Source</span>
            <span className="uppercase tracking-wide font-semibold text-cta">
              {source === "db"
                ? "Turso Database"
                : source === "env"
                ? "Environment Variable"
                : "Not Configured"}
            </span>
          </div>
        </div>

        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">
              Backend Server URL (Nginx / Cloudflare Tunnel / localhost)
            </label>
            <input
              type="text"
              value={realtimeUrl}
              onChange={(e) => setRealtimeUrl(e.target.value)}
              placeholder="https://rt.yourdomain.com or http://localhost:4001"
              className="w-full rounded-lg border border-neutral-700 bg-black/40 px-3 py-2.5 text-sm text-secondary placeholder:text-neutral-500 focus:border-cta focus:outline-none"
            />
            <p className="text-[11px] text-neutral-500 mt-1">
              Leave blank to run the frontend on Vercel without a realtime backend.
            </p>
          </div>

          {adminProtected && (
            <div>
              <label className="block text-sm font-medium mb-1">
                Admin Secret
              </label>
              <input
                type="password"
                value={adminSecret}
                onChange={(e) => setAdminSecret(e.target.value)}
                placeholder="Enter ADMIN_SECRET"
                className="w-full rounded-lg border border-neutral-700 bg-black/40 px-3 py-2.5 text-sm text-secondary placeholder:text-neutral-500 focus:border-cta focus:outline-none"
              />
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-cta px-4 py-2 text-sm font-semibold text-primary hover:opacity-90 disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Backend URL"}
            </button>
            <button
              type="button"
              onClick={handleTest}
              disabled={testing}
              className="rounded-lg border border-neutral-700 px-4 py-2 text-sm font-medium hover:bg-neutral-800 disabled:opacity-50"
            >
              {testing ? "Testing..." : "Test /health"}
            </button>
            <button
              type="button"
              onClick={handleClear}
              disabled={saving}
              className="rounded-lg border border-red-800/70 px-4 py-2 text-sm font-medium text-red-400 hover:bg-red-950/40 disabled:opacity-50 ml-auto"
            >
              Disable / Clear
            </button>
          </div>
        </form>

        {statusMessage && (
          <div
            className={`mt-4 rounded-lg border px-3 py-2 text-xs ${
              statusMessage.type === "ok"
                ? "border-emerald-700 bg-emerald-950/40 text-emerald-300"
                : statusMessage.type === "error"
                ? "border-red-700 bg-red-950/40 text-red-300"
                : "border-neutral-700 bg-neutral-800/60 text-neutral-200"
            }`}
          >
            {statusMessage.text}
          </div>
        )}

        {healthResult && (
          <div
            className={`mt-4 rounded-lg border p-3 text-xs font-mono ${
              healthResult.ok
                ? "border-emerald-700 bg-emerald-950/30 text-emerald-300"
                : "border-amber-700 bg-amber-950/30 text-amber-300"
            }`}
          >
            <p className="font-sans font-semibold mb-1">
              {healthResult.ok
                ? `Backend Online (${healthResult.latencyMs}ms)`
                : "Backend Offline / Unreachable"}
            </p>
            <pre className="whitespace-pre-wrap break-all opacity-90">
              {JSON.stringify(healthResult, null, 2)}
            </pre>
          </div>
        )}

        <div className="mt-8 border-t border-neutral-800 pt-5 text-xs text-neutral-400 space-y-2">
          <p className="font-semibold text-neutral-200">Run backend on your laptop</p>
          <pre className="rounded-lg bg-black/50 p-3 font-mono text-[11px] text-neutral-300 overflow-x-auto">
{`# Local dev
bun run ws:dev

# Production (PM2 / Nginx + Cloudflare Tunnel)
bun run ws:start`}
          </pre>
          <p>
            The frontend works normally without the backend running (data persists in Turso). When your laptop backend is online and configured above, all clients automatically get instant Socket.IO realtime sync.
          </p>
        </div>
      </div>
    </div>
  );
}
