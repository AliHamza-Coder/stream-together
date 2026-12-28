import "server-only";
import { getAppSetting } from "../db/appSettings";

export const publishInternalBroadcast = async (
  room: string,
  event: string,
  payload: any = {}
) => {
  const dbUrl = await getAppSetting("realtime_url");
  const baseUrl = (process.env.REALTIME_INTERNAL_URL || dbUrl || "")
    .trim()
    .replace(/\/+$/, "");
  const secret = process.env.INTERNAL_BROADCAST_SECRET;
  if (!baseUrl || !secret || !room || !event) return;

  try {
    await fetch(`${baseUrl}/internal/broadcast`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-secret": secret,
      },
      body: JSON.stringify({ room, event, payload }),
      signal: AbortSignal.timeout(2500),
    });
  } catch {
    // Best-effort server-to-server publish; app works cleanly without backend.
  }
};
