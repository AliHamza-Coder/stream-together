import React, {
  createContext,
  useContext,
  useReducer,
  useRef,
  useState,
} from "react";
import channelReducer from "./channelReducer";
import useModal from "context/ModalContext";
import { nanoid } from "nanoid";
import useAuth from "context/AuthContext";
import useTrack from "context/TrackContext";
import usePlaylist from "context/PlaylistContex";
import useEventCallback from "hooks/useEventCallback";
import {
  createChannel as dbCreateChannel,
  getChannelFull,
  updateChannelName as dbUpdateChannelName,
  updateChannelPlayback,
  deleteChannel as dbDeleteChannel,
  playTrack as dbPlayTrack,
  subscribeChannelState,
  fetchTrackById,
} from "db/api";
import {
  isRealtimeConfigured,
  sendRoomEvent,
  setRoomPresence,
  subscribeRoom,
} from "helpers/realtime";

const initValue = {};
const statusInitValue = "idle";
const ChannelContext = createContext<any>(initValue);

export const ChannelProvider = ({ children }: any) => {
  const { userId } = useAuth();
  const { setModal } = useModal();
  const { setTracks, removeTrack, tracks } = useTrack();
  const { setPlaylists, playlists } = usePlaylist();
  const [state, dispatch] = useReducer(channelReducer, initValue);
  const [selectedChannel, setSelectedChannel] = useState<any>("");
  const [status, setStatus] = useState(statusInitValue);
  const [videoTitle, setVideoTitle] = useState<any>("");
  const [playerState, setPlayerState] = useState(0);
  const player = useRef<any>(null);
  const channelPresence = useRef<any>(null);
  const tracksRef = useRef<any>(tracks);
  tracksRef.current = tracks;
  const stateRef = useRef<any>(state);
  stateRef.current = state;
  const clockOffsetMsRef = useRef<number>(0);

  const syncServerClock = (serverNow: any) => {
    if (!serverNow) return;
    const ms =
      typeof serverNow === "number" ? serverNow : Date.parse(String(serverNow));
    if (Number.isFinite(ms)) {
      clockOffsetMsRef.current = ms - Date.now();
    }
  };

  const getServerNow = () => Date.now() + clockOffsetMsRef.current;

  // ACTIONS
  const createChannel = async (name, inviteDefaultRole = "member") => {
    setStatus("loading");
    const url = nanoid(12);
    try {
      const { channels } = await dbCreateChannel({
        name,
        url,
        userId,
        inviteDefaultRole,
      });
      dispatch({
        type: "FETCH_CHANNEL",
        payload: { ...channels, track_id: channels.tracks?.id ?? channels.track_id },
      });
      setModal(null);
      setSelectedChannel(channels.id);
    } finally {
      setStatus("idle");
    }
  };

  const refreshChannelState = async (channelId) => {
    try {
      const channel = await subscribeChannelState(channelId);
      if (!channel) {
        dispatch({ type: "DELETE_CHANNEL", payload: channelId });
        setSelectedChannel((prev) =>
          Number(prev) === Number(channelId) ? "" : prev
        );
        return;
      }
      if (channel.server_now) syncServerClock(channel.server_now);
      dispatch({ type: "UPDATE_CHANNEL", payload: channel });
      if (channel.track_id && !tracksRef.current?.[channelId]?.[channel.track_id]) {
        const trackRow = await fetchTrackById(channel.track_id);
        if (trackRow) setTracks(channelId, trackRow);
      }
    } catch (error) {
      // Ignore transient refresh errors; polling and the next event will retry.
    }
  };

  const updateChannelName = async (name) => {
    setStatus("loading");
    const optimisticChannel = {
      ...(state[selectedChannel] || {}),
      id: selectedChannel,
      name,
    };
    dispatch({
      type: "UPDATE_CHANNEL",
      payload: { id: selectedChannel, name },
    });
    sendRoomEvent(selectedChannel, userId, "channel:update", {
      channelId: selectedChannel,
      channel: optimisticChannel,
    });
    try {
      await dbUpdateChannelName(selectedChannel, name, userId);
    } catch (error) {
      refreshChannelState(selectedChannel);
    } finally {
      setStatus("idle");
    }
  };

  const removeChannel = async (channelId) => {
    dispatch({ type: "DELETE_CHANNEL", payload: channelId });
  };

  const deleteChannel = async (channelId) => {
    setStatus("loading");
    try {
      await dbDeleteChannel(channelId, userId);
      dispatch({ type: "DELETE_CHANNEL", payload: channelId });
      setSelectedChannel("");
      setModal(null);
      sendRoomEvent(channelId, userId, "channel:deleted", { channelId });
      return { success: true };
    } catch (err) {
      return { success: false, error: err };
    } finally {
      setStatus("idle");
    }
  };

  const playTrack = async ({ position, duration }) => {
    const start_at = new Date(getServerNow()).toISOString();
    const optimistic = {
      ...(state[selectedChannel] || {}),
      id: selectedChannel,
      is_playing: true,
      position,
      ...(duration !== undefined ? { duration } : {}),
      start_at,
    };
    dispatch({ type: "UPDATE_CHANNEL", payload: optimistic });
    // Broadcast immediately over Socket.IO so other members play with zero DB lag.
    sendRoomEvent(selectedChannel, userId, "play", {
      channelId: selectedChannel,
      channel: optimistic,
      position: optimistic.position,
      start_at,
      server_now: start_at,
    });
    try {
      const fields: any = { is_playing: true, position, force_start_at: true };
      if (duration !== undefined) fields.duration = duration;
      const updated = await updateChannelPlayback(
        selectedChannel,
        fields,
        userId
      );
      if (updated) {
        if (updated.server_now) syncServerClock(updated.server_now);
        dispatch({ type: "UPDATE_CHANNEL", payload: updated });
        sendRoomEvent(selectedChannel, userId, "channel_state", {
          channelId: selectedChannel,
          channel: updated,
          server_now: updated.server_now,
        });
      }
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error("Failed to sync playback state", error);
      refreshChannelState(selectedChannel);
    }
  };

  const pauseTrack = async (playback: any = {}) => {
    const start_at = new Date(getServerNow()).toISOString();
    const optimistic = {
      ...(state[selectedChannel] || {}),
      id: selectedChannel,
      is_playing: false,
      ...(playback.position !== undefined ? { position: playback.position } : {}),
      ...(playback.duration !== undefined ? { duration: playback.duration } : {}),
      start_at,
    };
    dispatch({ type: "UPDATE_CHANNEL", payload: optimistic });
    // Broadcast immediately over Socket.IO so other members pause with zero DB lag.
    sendRoomEvent(selectedChannel, userId, "pause", {
      channelId: selectedChannel,
      channel: optimistic,
      position: optimistic.position,
      start_at,
      server_now: start_at,
    });
    try {
      const fields: any = { is_playing: false, force_start_at: true };
      if (playback.position !== undefined) fields.position = playback.position;
      if (playback.duration !== undefined) fields.duration = playback.duration;
      const updated = await updateChannelPlayback(
        selectedChannel,
        fields,
        userId
      );
      if (updated) {
        if (updated.server_now) syncServerClock(updated.server_now);
        dispatch({ type: "UPDATE_CHANNEL", payload: updated });
        sendRoomEvent(selectedChannel, userId, "channel_state", {
          channelId: selectedChannel,
          channel: updated,
          server_now: updated.server_now,
        });
      }
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error("Failed to sync playback state", error);
      refreshChannelState(selectedChannel);
    }
  };

  const seekTrack = async ({ position, duration, isPlaying }: any = {}) => {
    const nextPosition = Math.max(0, Number(position) || 0);
    const nextIsPlaying =
      typeof isPlaying === "boolean"
        ? isPlaying
        : Boolean(state[selectedChannel]?.is_playing);
    const start_at = new Date(getServerNow()).toISOString();
    const optimistic = {
      ...(state[selectedChannel] || {}),
      id: selectedChannel,
      is_playing: nextIsPlaying,
      position: nextPosition,
      ...(duration !== undefined && Number.isFinite(Number(duration))
        ? { duration: Number(duration) }
        : {}),
      start_at,
    };
    dispatch({ type: "UPDATE_CHANNEL", payload: optimistic });
    sendRoomEvent(selectedChannel, userId, "seek", {
      channelId: selectedChannel,
      channel: optimistic,
      position: nextPosition,
      is_playing: nextIsPlaying,
      start_at,
      server_now: start_at,
    });
    try {
      const fields: any = {
        is_playing: nextIsPlaying,
        position: nextPosition,
        force_start_at: true,
      };
      if (duration !== undefined && Number.isFinite(Number(duration))) {
        fields.duration = Number(duration);
      }
      const updated = await updateChannelPlayback(
        selectedChannel,
        fields,
        userId
      );
      if (updated) {
        if (updated.server_now) syncServerClock(updated.server_now);
        dispatch({ type: "UPDATE_CHANNEL", payload: updated });
        sendRoomEvent(selectedChannel, userId, "seek", {
          channelId: selectedChannel,
          channel: updated,
          position: updated.position,
          is_playing: updated.is_playing,
          start_at: updated.start_at,
          server_now: updated.server_now,
        });
        sendRoomEvent(selectedChannel, userId, "channel_state", {
          channelId: selectedChannel,
          channel: updated,
          server_now: updated.server_now,
        });
      }
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error("Failed to sync playback position", error);
      refreshChannelState(selectedChannel);
    }
  };

  const setInviteDefaultRole = async (nextRole) => {
    const safeRole = nextRole === "admin" ? "admin" : "member";
    const optimistic = {
      ...(state[selectedChannel] || {}),
      id: selectedChannel,
      invite_default_role: safeRole,
    };
    dispatch({ type: "UPDATE_CHANNEL", payload: optimistic });
    sendRoomEvent(selectedChannel, userId, "channel_state", {
      channelId: selectedChannel,
      channel: optimistic,
    });
    try {
      const updated = await updateChannelPlayback(
        selectedChannel,
        { invite_default_role: safeRole },
        userId
      );
      if (updated) {
        if (updated.server_now) syncServerClock(updated.server_now);
        dispatch({ type: "UPDATE_CHANNEL", payload: updated });
      }
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error("Failed to update invite default role", error);
      refreshChannelState(selectedChannel);
    }
  };

  const setLoopMode = async (loopMode) => {
    const mode = ["off", "one", "all"].includes(loopMode) ? loopMode : "off";
    const optimistic = {
      ...(state[selectedChannel] || {}),
      id: selectedChannel,
      loop_mode: mode,
    };
    dispatch({ type: "UPDATE_CHANNEL", payload: optimistic });
    sendRoomEvent(selectedChannel, userId, "channel:update", {
      channelId: selectedChannel,
      channel: optimistic,
    });
    try {
      const updated = await updateChannelPlayback(
        selectedChannel,
        { loop_mode: mode },
        userId
      );
      if (updated) {
        dispatch({ type: "UPDATE_CHANNEL", payload: updated });
      }
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error("Failed to update loop mode", error);
      refreshChannelState(selectedChannel);
    }
  };

  const updateTrack = async (trackId, metadata = {}) => {
    const playlist = playlists[selectedChannel];
    const currentChannel = state[selectedChannel] || {};
    const currentTrack =
      tracks[selectedChannel]?.[currentChannel?.track_id] ||
      currentChannel?.tracks;
    const playlistId = playlist?.id ?? currentChannel?.playlist_id;
    const tempTrackId = -Math.max(1, Date.now());
    const start_at = new Date().toISOString();
    const optimisticTrack = {
      id: tempTrackId,
      created_at: start_at,
      track_id: trackId,
      metadata: metadata || {},
      playlist_id: playlistId ?? null,
      user_id: userId,
      position: currentTrack?.position ?? 0,
      is_played: true,
    };
    const optimisticChannel = {
      ...currentChannel,
      id: selectedChannel,
      track_id: tempTrackId,
      playlist_id: playlistId ?? currentChannel?.playlist_id,
      position: 0,
      is_playing: true,
      start_at,
    };
    setTracks(selectedChannel, optimisticTrack);
    dispatch({ type: "UPDATE_CHANNEL", payload: optimisticChannel });
    sendRoomEvent(selectedChannel, userId, "channel:update", {
      channelId: selectedChannel,
      channel: optimisticChannel,
      track: optimisticTrack,
    });
    try {
      const result = await dbPlayTrack({
        trackId,
        metadata,
        playlistId,
        position: currentTrack?.position ?? 0,
        channelId: selectedChannel,
        userId,
      });
      if (result?.track) {
        setTracks(selectedChannel, result.track);
      }
      removeTrack(selectedChannel, tempTrackId);
      if (result?.channel) {
        if (result.channel.server_now) syncServerClock(result.channel.server_now);
        dispatch({ type: "UPDATE_CHANNEL", payload: result.channel });
      }
      sendRoomEvent(selectedChannel, userId, "track_change", {
        channelId: selectedChannel,
        channel: result?.channel || null,
        track: result?.track || null,
        replacedTrackId: tempTrackId,
        server_now: result?.channel?.server_now || null,
      });
      sendRoomEvent(selectedChannel, userId, "channel_state", {
        channelId: selectedChannel,
        channel: result?.channel || null,
        track: result?.track || null,
        replacedTrackId: tempTrackId,
        server_now: result?.channel?.server_now || null,
      });
      sendRoomEvent(selectedChannel, userId, "tracks:update", {
        channelId: selectedChannel,
      });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error("Failed to play track", error);
      removeTrack(selectedChannel, tempTrackId);
      refreshChannelState(selectedChannel);
    }
  };

  const setChannels = (channels) => {
    dispatch({ type: "FETCH_CHANNELS", payload: channels });
  };

  const updateChannel = (payload) => {
    dispatch({ type: "UPDATE_CHANNEL", payload });
  };

  const fetchChannel = async (channelId) => {
    const data = await getChannelFull(channelId);
    if (data) {
      if (data.server_now) syncServerClock(data.server_now);
      dispatch({
        type: "FETCH_CHANNEL",
        payload: { ...data, track_id: data.tracks?.id ?? data.track_id },
      });
      if (data.playlists) {
        setPlaylists(data.playlists);
      }
      if (data.tracks) {
        setTracks(channelId, data.tracks);
      }
    }
  };

  const subscribePresenceChannel = (channelId) => {
    const applyChannelEvent = (payload: any) => {
      if (payload?.server_now) {
        syncServerClock(payload.server_now);
      }
      const nextChannel = payload?.channel;
      if (!nextChannel || Number(nextChannel.id) !== Number(channelId)) {
        return false;
      }
      if (nextChannel.server_now) {
        syncServerClock(nextChannel.server_now);
      }
      if (payload?.track) {
        setTracks(channelId, payload.track);
      }
      if (payload?.replacedTrackId !== undefined && payload?.replacedTrackId !== null) {
        removeTrack(channelId, payload.replacedTrackId);
      }
      dispatch({ type: "UPDATE_CHANNEL", payload: nextChannel });
      if (
        nextChannel.track_id &&
        !tracksRef.current?.[channelId]?.[nextChannel.track_id] &&
        !payload?.track
      ) {
        fetchTrackById(nextChannel.track_id)
          .then((trackRow) => {
            if (trackRow) setTracks(channelId, trackRow);
          })
          .catch(() => {});
      }
      return true;
    };

    const unsubscribe = subscribeRoom(
      channelId,
      userId,
      (event, payload) => {
        if (event === "__connected") {
          refreshChannelState(channelId);
          if (userId) {
            sendRoomEvent(channelId, userId, "sync_request", {
              channelId,
              requesterId: userId,
            });
          }
          return;
        }
        if (event === "sync_request") {
          const current = stateRef.current?.[channelId];
          if (current && userId) {
            const currentTrack = current.track_id
              ? tracksRef.current?.[channelId]?.[current.track_id]
              : null;
            sendRoomEvent(channelId, userId, "channel_state", {
              channelId,
              channel: current,
              track: currentTrack || null,
              server_now: new Date(getServerNow()).toISOString(),
            });
          }
          return;
        }
        if (
          event === "play" ||
          event === "pause" ||
          event === "seek" ||
          event === "track_change" ||
          event === "channel_state" ||
          event === "channel:update"
        ) {
          if (!applyChannelEvent(payload)) {
            refreshChannelState(channelId);
          }
          return;
        }
        if (
          event === "channel:deleted" &&
          Number(payload?.channelId) === Number(channelId)
        ) {
          dispatch({ type: "DELETE_CHANNEL", payload: channelId });
          setSelectedChannel((prev) =>
            Number(prev) === Number(channelId) ? "" : prev
          );
        }
      },
      (presence) => {
        dispatch({
          type: "SET_CHANNEL_PRESENCE",
          payload: { id: channelId, presence },
        });
      }
    );
    const refreshWhenVisible = () => {
      if (!document.hidden) refreshChannelState(channelId);
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("focus", refreshWhenVisible);
    window.addEventListener("online", refreshWhenVisible);
    if (userId) {
      setRoomPresence(channelId, userId, {
        user_id: userId,
        isListening: false,
      });
    }
    channelPresence.current = {
      track: (presenceState) => {
        const isListening = Boolean(presenceState?.isListening);
        setRoomPresence(channelId, userId, {
          user_id: userId,
          isListening,
        });
        return Promise.resolve();
      },
      unsubscribe: () => {
        unsubscribe();
        document.removeEventListener("visibilitychange", refreshWhenVisible);
        window.removeEventListener("focus", refreshWhenVisible);
        window.removeEventListener("online", refreshWhenVisible);
      },
    };
  };

  const setChannelPresenceState = useEventCallback(
    async (isListening) => {
      if (!selectedChannel || !userId) return;
      return channelPresence.current?.track({
        user_id: userId,
        isListening,
      });
    },
    [selectedChannel, userId]
  );

  // STORE
  const value = {
    channels: state,
    status,
    selectedChannel,
    setSelectedChannel,
    setStatus,
    createChannel,
    removeChannel,
    deleteChannel,
    playTrack,
    pauseTrack,
    seekTrack,
    setLoopMode,
    setInviteDefaultRole,
    updateTrack,
    refreshChannelState,
    getServerNow,
    setChannels,
    fetchChannel,
    updateChannel,
    player,
    videoTitle,
    setVideoTitle,
    playerState,
    setPlayerState,
    updateChannelName,
    subscribePresenceChannel,
    channelPresence,
    setChannelPresenceState,
  };
  return (
    <ChannelContext.Provider {...{ value }}>{children}</ChannelContext.Provider>
  );
};

const useChannel = () => {
  const context = useContext(ChannelContext);

  if (context === undefined) {
    throw new Error("usechannel should be use within its provider");
  }

  return context;
};

export default useChannel;
