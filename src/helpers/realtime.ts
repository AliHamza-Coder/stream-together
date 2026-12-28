import { io, Socket } from "socket.io-client";

const ENV_REALTIME_URL = process.env.NEXT_PUBLIC_REALTIME_URL || "";

export const isRealtimeConfigured = true;

export const ROOM_EVENTS = [
  "play",
  "pause",
  "seek",
  "track_change",
  "channel_state",
  "sync_request",
  "message:new",
  "message:update",
  "message:reaction",
  "message:delete",
  "channel:update",
  "channel:deleted",
  "tracks:update",
  "members:update",
  "video:reaction",
  "song:feedback",
] as const;

type RoomListener = (event: string, payload: any) => void;
type PresenceListener = (presence: any[]) => void;

interface RoomConnection {
  room: string;
  channelId: any;
  userId: any;
  listeners: Set<RoomListener>;
  presenceListeners: Set<PresenceListener>;
  lastPresence: any[];
  presenceMeta: any;
  pendingEvents: Array<{ event: string; payload: any }>;
  leaveTimer: ReturnType<typeof setTimeout> | null;
  joined: boolean;
}

let socket: Socket | null = null;
let socketUserId: string | null = null;
let connectingPromise: Promise<Socket | null> | null = null;
let hasConnectedOnce = false;
let resolvedUrl: string | null | undefined = undefined;
let configPromise: Promise<string | null> | null = null;

const connections = new Map<string, RoomConnection>();

const roomName = (channelId: any) => `room:${channelId}`;
const roomKey = (channelId: any, userId: any) =>
  `${channelId}:${userId || "anon"}`;

const fetchRealtimeUrl = async (): Promise<string | null> => {
  if (typeof window === "undefined") return null;
  if (resolvedUrl !== undefined) return resolvedUrl;
  if (configPromise) return configPromise;

  configPromise = (async () => {
    try {
      const res = await fetch("/api/realtime/config", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        const url =
          typeof data?.realtimeUrl === "string" && data.realtimeUrl.trim()
            ? data.realtimeUrl.trim().replace(/\/+$/, "")
            : null;
        resolvedUrl = url;
        return url;
      }
    } catch {
      // Offline-safe fallback to env var.
    }
    resolvedUrl = ENV_REALTIME_URL
      ? ENV_REALTIME_URL.replace(/\/+$/, "")
      : null;
    return resolvedUrl;
  })().finally(() => {
    configPromise = null;
  });

  return configPromise;
};

const fetchRealtimeToken = async (userId: any): Promise<string | null> => {
  try {
    const res = await fetch(
      `/api/realtime/token?userId=${encodeURIComponent(String(userId || "anon"))}`,
      { cache: "no-store" }
    );
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data?.token === "string" ? data.token : null;
  } catch {
    return null;
  }
};

const emitToRoom = (room: string, event: string, payload: any) => {
  connections.forEach((conn) => {
    if (conn.room !== room) return;
    conn.listeners.forEach((listener) => {
      try {
        listener(event, payload);
      } catch {
        // A single failing listener should not break other subscribers.
      }
    });
  });
};

const flushRoomQueue = (s: Socket, conn: RoomConnection) => {
  const queued = conn.pendingEvents.splice(0);
  queued.forEach((item) => {
    s.emit("room:event", {
      room: conn.room,
      event: item.event,
      payload: item.payload,
    });
  });
};

const joinRoomOnSocket = (s: Socket, conn: RoomConnection, isReconnect = false) => {
  s.emit("join_room", {
    room: conn.room,
    channelId: conn.channelId,
    presence: conn.presenceMeta,
  });
  conn.joined = true;
  flushRoomQueue(s, conn);
  if (isReconnect) {
    s.emit("sync_request", {
      room: conn.room,
      channelId: conn.channelId,
    });
  }
  emitToRoom(conn.room, "__connected", {
    channelId: conn.channelId,
    reconnected: isReconnect,
    serverNow: Date.now(),
  });
};

const attachSocketListeners = (s: Socket) => {
  s.on("connect", () => {
    const isReconnect = hasConnectedOnce;
    hasConnectedOnce = true;
    connections.forEach((conn) => {
      joinRoomOnSocket(s, conn, isReconnect);
    });
  });

  s.on("disconnect", () => {
    connections.forEach((conn) => {
      conn.joined = false;
    });
  });

  s.on("room:event", (envelope: any) => {
    const { room, event, payload } = envelope || {};
    if (!room || !event) return;
    emitToRoom(room, event, payload ?? {});
  });

  s.on("presence:sync", (data: any) => {
    const { room, presence } = data || {};
    if (!room || !Array.isArray(presence)) return;
    connections.forEach((conn) => {
      if (conn.room !== room) return;
      conn.lastPresence = presence;
      conn.presenceListeners.forEach((listener) => {
        try {
          listener(presence);
        } catch {
          // Ignore listener errors.
        }
      });
    });
  });

  s.on("connect_error", async (err: any) => {
    // Gracefully stay offline-safe when the laptop backend is not running.
    if (err?.message?.includes("Unauthorized") && socketUserId) {
      const freshToken = await fetchRealtimeToken(socketUserId);
      if (freshToken && socket === s) {
        s.auth = { token: freshToken };
      }
    }
  });
};

const ensureSocket = async (userId: any): Promise<Socket | null> => {
  if (typeof window === "undefined") return null;
  const desiredUserId = String(userId || "anon");

  if (socket && socketUserId === desiredUserId) {
    return socket;
  }

  if (socket && socketUserId !== desiredUserId) {
    try {
      socket.disconnect();
    } catch {
      // Ignore disconnect errors when switching user identity.
    }
    socket = null;
    socketUserId = null;
    hasConnectedOnce = false;
  }

  if (connectingPromise) return connectingPromise;

  connectingPromise = (async () => {
    const url = await fetchRealtimeUrl();
    if (!url) return null;

    const token = await fetchRealtimeToken(desiredUserId);
    if (!token) return null;

    const s = io(url, {
      auth: { token },
      transports: ["websocket", "polling"],
      tryAllTransports: false,
      reconnection: true,
      reconnectionAttempts: 6,
      reconnectionDelay: 500,
      reconnectionDelayMax: 4000,
      timeout: 4000,
    });
    socket = s;
    socketUserId = desiredUserId;
    attachSocketListeners(s);
    return s;
  })().finally(() => {
    connectingPromise = null;
  });

  return connectingPromise;
};

const getOrCreateConnection = (
  channelId: any,
  userId: any,
  presenceMeta: any = {}
): RoomConnection | null => {
  if (!channelId) return null;
  const key = roomKey(channelId, userId);
  const existing = connections.get(key);
  if (existing) {
    if (existing.leaveTimer) {
      clearTimeout(existing.leaveTimer);
      existing.leaveTimer = null;
    }
    return existing;
  }

  const conn: RoomConnection = {
    room: roomName(channelId),
    channelId,
    userId,
    listeners: new Set(),
    presenceListeners: new Set(),
    lastPresence: [],
    presenceMeta: {
      user_id: userId,
      isListening: false,
      ...presenceMeta,
    },
    pendingEvents: [],
    leaveTimer: null,
    joined: false,
  };
  connections.set(key, conn);

  ensureSocket(userId).then((s) => {
    if (!s || !connections.has(key)) return;
    if (s.connected && !conn.joined) {
      joinRoomOnSocket(s, conn, false);
    }
  });

  return conn;
};

export const subscribeRoom = (
  channelId: any,
  userId: any,
  listener?: RoomListener,
  presenceListener?: PresenceListener
) => {
  const conn = getOrCreateConnection(channelId, userId);
  if (!conn) return () => {};

  if (listener) conn.listeners.add(listener);
  if (presenceListener) {
    conn.presenceListeners.add(presenceListener);
    if (conn.lastPresence.length) {
      presenceListener(conn.lastPresence);
    }
  }

  if (socket?.connected && conn.joined && listener) {
    listener("__connected", { channelId, serverNow: Date.now() });
  } else {
    ensureSocket(userId).then((s) => {
      if (s?.connected && !conn.joined && connections.has(roomKey(channelId, userId))) {
        joinRoomOnSocket(s, conn, false);
      }
    });
  }

  return () => {
    if (listener) conn.listeners.delete(listener);
    if (presenceListener) conn.presenceListeners.delete(presenceListener);
    if (!conn.listeners.size && !conn.presenceListeners.size) {
      if (conn.leaveTimer) clearTimeout(conn.leaveTimer);
      conn.leaveTimer = setTimeout(() => {
        if (conn.listeners.size || conn.presenceListeners.size) return;
        if (socket?.connected && conn.joined) {
          socket.emit("leave_room", {
            room: conn.room,
            channelId: conn.channelId,
          });
        }
        conn.joined = false;
        connections.delete(roomKey(channelId, userId));
      }, 1500);
    }
  };
};

export const sendRoomEvent = (
  channelId: any,
  userId: any,
  event: string,
  payload: any = {}
) => {
  if (!channelId) return Promise.resolve("skipped");
  const conn = getOrCreateConnection(channelId, userId);
  if (!conn) return Promise.resolve("skipped");

  if (!socket || !socket.connected || !conn.joined) {
    if (conn.pendingEvents.length < 30) {
      conn.pendingEvents.push({ event, payload });
    }
    ensureSocket(userId).then((s) => {
      if (s?.connected && !conn.joined) {
        joinRoomOnSocket(s, conn, false);
      } else if (s?.connected && conn.joined) {
        flushRoomQueue(s, conn);
      }
    });
    return Promise.resolve("queued");
  }

  try {
    socket.emit("room:event", {
      room: conn.room,
      event,
      payload,
    });
    return Promise.resolve("ok");
  } catch {
    return Promise.resolve("error");
  }
};

export const setRoomPresence = (
  channelId: any,
  userId: any,
  meta: any = {}
) => {
  if (!channelId || !userId) return;
  const conn = getOrCreateConnection(channelId, userId, meta);
  if (!conn) return;
  conn.presenceMeta = {
    ...conn.presenceMeta,
    ...meta,
    user_id: userId,
  };
  if (socket?.connected && conn.joined) {
    socket.emit("presence:update", {
      room: conn.room,
      channelId: conn.channelId,
      meta: conn.presenceMeta,
    });
  }
};

export const getRoomPresence = (channelId: any, userId: any) => {
  const conn = connections.get(roomKey(channelId, userId));
  return conn?.lastPresence || [];
};
