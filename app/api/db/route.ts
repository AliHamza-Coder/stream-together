import {
  createUser,
  fetchUser,
  getChannelFull,
  createChannel,
  updateChannelName,
  updateChannelPlayback,
  deleteChannel,
  playTrack,
  updateTrackMetadata,
  addMember,
  addMemberWithInvite,
  changeMemberRole,
  removeMember,
  fetchUsersMember,
  fetchChannelsMember,
  upsertPresence,
  removePresence,
  fetchPresence,
  fetchMessages,
  deleteMessage,
  toggleReaction,
  fetchChannelReactions,
  fetchDeletedMessageIds,
  fetchMessageById,
  fetchRecentMessages,
  insertMessage,
  insertAttachment,
  insertMessageWithAttachments,
  fetchTracks,
  fetchTrackById,
  queueTrack,
  deleteTrackFromQueue,
  moveTrack,
  playNextTrack,
  playQueuedTrack,
  subscribeChannelState,
  fetchSongFeedback,
  setSongRating,
  setSongReaction,
} from "../../../src/db/serverApi";
import { publishInternalBroadcast } from "../../../src/helpers/realtimeBroadcast";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ACTIONS: Record<string, (...args: any[]) => any> = {
  createUser,
  fetchUser,
  getChannelFull,
  createChannel,
  updateChannelName,
  updateChannelPlayback,
  deleteChannel,
  playTrack,
  updateTrackMetadata,
  addMember,
  addMemberWithInvite,
  changeMemberRole,
  removeMember,
  fetchUsersMember,
  fetchChannelsMember,
  upsertPresence,
  removePresence,
  fetchPresence,
  fetchMessages,
  deleteMessage,
  toggleReaction,
  fetchChannelReactions,
  fetchDeletedMessageIds,
  fetchMessageById,
  fetchRecentMessages,
  insertMessage,
  insertAttachment,
  insertMessageWithAttachments,
  fetchTracks,
  fetchTrackById,
  queueTrack,
  deleteTrackFromQueue,
  moveTrack,
  playNextTrack,
  playQueuedTrack,
  subscribeChannelState,
  fetchSongFeedback,
  setSongRating,
  setSongReaction,
};

const sanitizeErrorMessage = (error: any) => {
  let message = String(error?.message || "Database request failed");
  const secrets = [
    process.env.TURSO_AUTH_TOKEN,
    process.env.TURSO_DATABASE_URL,
  ].filter(Boolean) as string[];
  secrets.forEach((secret) => {
    if (secret) message = message.split(secret).join("[redacted]");
  });
  return message;
};

export async function POST(request: Request) {
  let body: any;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  const action = typeof body?.action === "string" ? body.action : "";
  const handler = ACTIONS[action];
  if (!handler) {
    return Response.json({ error: "Unknown database action" }, { status: 404 });
  }

  const args = Array.isArray(body?.args) ? body.args : [];
  try {
    const data = await handler(...args);
    // Notify the self-hosted realtime server for authoritative state updates
    // when REALTIME_INTERNAL_URL + INTERNAL_BROADCAST_SECRET are configured.
    if (action === "updateChannelPlayback" && data?.id) {
      publishInternalBroadcast(`room:${data.id}`, "channel_state", {
        channelId: data.id,
        channel: data,
        server_now: data.server_now,
      });
    } else if (action === "playTrack" && data?.channel?.id) {
      publishInternalBroadcast(`room:${data.channel.id}`, "track_change", {
        channelId: data.channel.id,
        channel: data.channel,
        track: data.track || null,
        server_now: data.channel.server_now,
      });
    } else if (action === "playNextTrack" && data?.changed && data?.channel?.id) {
      publishInternalBroadcast(`room:${data.channel.id}`, "track_change", {
        channelId: data.channel.id,
        channel: data.channel,
        track: data.track || null,
        server_now: data.channel.server_now,
      });
    } else if (action === "playQueuedTrack" && data?.id) {
      publishInternalBroadcast(`room:${data.id}`, "track_change", {
        channelId: data.id,
        channel: data,
        server_now: data.server_now,
      });
    }
    return Response.json({ data: data ?? null });
  } catch (error) {
    return Response.json(
      { error: sanitizeErrorMessage(error) },
      { status: 400 }
    );
  }
}
