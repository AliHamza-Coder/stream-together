import crypto from "crypto";
import { NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const base64Url = (input: Buffer | string) =>
  Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

const signJwt = (
  payload: Record<string, any>,
  secret: string,
  expiresInSeconds = 3600
) => {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "HS256", typ: "JWT" };
  const body = { ...payload, iat: now, exp: now + expiresInSeconds };
  const encodedHeader = base64Url(JSON.stringify(header));
  const encodedBody = base64Url(JSON.stringify(body));
  const signingInput = `${encodedHeader}.${encodedBody}`;
  const signature = base64Url(
    crypto.createHmac("sha256", secret).update(signingInput).digest()
  );
  return `${signingInput}.${signature}`;
};

export async function GET(request: NextRequest) {
  const secret = process.env.REALTIME_JWT_SECRET;
  if (!secret) {
    return Response.json(
      { error: "Realtime authentication is not configured on the server" },
      { status: 503 }
    );
  }

  const { searchParams } = new URL(request.url);
  const rawUserId = (searchParams.get("userId") || "").trim();
  const rawChannelId = (searchParams.get("channelId") || "").trim();

  if (!rawUserId) {
    return Response.json({ error: "Missing userId" }, { status: 400 });
  }

  const userId = rawUserId.slice(0, 128);
  const channelId = rawChannelId
    ? rawChannelId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64)
    : undefined;

  const token = signJwt(
    {
      userId,
      ...(channelId ? { channelId, room: `room:${channelId}` } : {}),
    },
    secret,
    3600
  );

  return Response.json(
    { token, expiresIn: 3600 },
    { headers: { "Cache-Control": "no-store" } }
  );
}
