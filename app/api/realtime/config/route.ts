import { NextRequest } from "next/server";
import {
  resolveRealtimeUrl,
  setAppSetting,
} from "../../../../src/db/appSettings";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const normalizeBackendUrl = (raw: string): string | null => {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin + (parsed.pathname === "/" ? "" : parsed.pathname).replace(/\/+$/, "");
  } catch {
    return null;
  }
};

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const checkHealth = searchParams.get("health") === "1";
  const resolved = await resolveRealtimeUrl();

  if (!checkHealth) {
    return Response.json(
      {
        realtimeUrl: resolved.realtimeUrl,
        source: resolved.source,
        adminProtected: Boolean(process.env.ADMIN_SECRET),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const target = normalizeBackendUrl(searchParams.get("url") || resolved.realtimeUrl || "");
  if (!target) {
    return Response.json(
      { ok: false, error: "No valid backend URL configured" },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  const startedAt = Date.now();
  try {
    const res = await fetch(`${target}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    const latencyMs = Date.now() - startedAt;
    const data = await res.json().catch(() => null);
    return Response.json(
      {
        ok: res.ok,
        status: res.status,
        latencyMs,
        url: target,
        health: data,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: any) {
    return Response.json(
      {
        ok: false,
        latencyMs: Date.now() - startedAt,
        url: target,
        error: err?.message || "Could not reach backend /health endpoint",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(request: NextRequest) {
  const adminSecret = process.env.ADMIN_SECRET;
  if (adminSecret) {
    const provided = String(request.headers.get("x-admin-secret") || "");
    if (provided !== adminSecret) {
      return Response.json({ error: "Invalid admin secret" }, { status: 401 });
    }
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const rawUrl = typeof body?.realtimeUrl === "string" ? body.realtimeUrl : "";
  const normalized = normalizeBackendUrl(rawUrl);
  if (normalized === null) {
    return Response.json(
      { error: "URL must start with http:// or https:// (or leave empty to disable)" },
      { status: 400 }
    );
  }

  await setAppSetting("realtime_url", normalized);
  const resolved = await resolveRealtimeUrl();
  return Response.json({
    ok: true,
    realtimeUrl: resolved.realtimeUrl,
    source: resolved.source,
  });
}
