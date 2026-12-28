import crypto from "crypto";
import http from "http";
import { Server, Socket } from "socket.io";

const PORT = Number(process.env.REALTIME_PORT || 4001);
const HOST = process.env.REALTIME_HOST || "127.0.0.1";
const JWT_SECRET = process.env.REALTIME_JWT_SECRET || "";
const INTERNAL_SECRET = process.env.INTERNAL_BROADCAST_SECRET || "";

const ROOM_EVENTS = new Set([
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
]);

if (!JWT_SECRET) {
  console.warn(
    "[realtime] WARNING: REALTIME_JWT_SECRET is not set. Handshake auth will reject all connections."
  );
}
if (!INTERNAL_SECRET) {
  console.warn(
    "[realtime] WARNING: INTERNAL_BROADCAST_SECRET is not set. /internal/broadcast will reject all requests."
  );
}

const allowedOrigins = new Set(
  [
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.NEXT_PUBLIC_BASE_URL,
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    ...(process.env.REALTIME_ALLOWED_ORIGINS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  ].filter(Boolean) as string[]
);

const isOriginAllowed = (origin?: string) => {
  if (!origin) return true;
  return allowedOrigins.has(origin);
};

/* ----------------------------- JWT Verification ---------------------------- */

interface JwtPayload {
  userId?: string;
  channelId?: string;
  room?: string;
  iat?: number;
  exp?: number;
}

const base64UrlDecode = (str: string) => {
  const normalized = str.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4;
  return Buffer.from(
    pad ? normalized + "=".repeat(4 - pad) : normalized,
    "base64"
  );
};

const verifyJwt = (token: string, secret: string): JwtPayload | null => {
  if (!token || !secret) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto
    .createHmac("sha256", secret)
    .update(signingInput)
    .digest();
  const actualSig = base64UrlDecode(sigB64);
  if (
    expectedSig.length !== actualSig.length ||
    !crypto.timingSafeEqual(expectedSig, actualSig)
  ) {
    return null;
  }
  try {
    const header = JSON.parse(base64UrlDecode(headerB64).toString("utf8"));
    if (header?.alg !== "HS256") return null;
    const payload = JSON.parse(
      base64UrlDecode(payloadB64).toString("utf8")
    ) as JwtPayload;
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp === "number" && payload.exp < now) return null;
    if (!payload.userId) return null;
    return payload;
  } catch {
    return null;
  }
};

/* ------------------------------ Presence Map ------------------------------- */

interface PresenceEntry {
  user_id: string;
  isListening: boolean;
  socketId: string;
  updatedAt: number;
  [key: string]: any;
}

// room -> socketId -> PresenceEntry
const roomPresence = new Map<string, Map<string, PresenceEntry>>();

const getNormalizedPresence = (room: string) => {
  const sockets = roomPresence.get(room);
  if (!sockets) return [];
  const byUser = new Map<string, any>();
  sockets.forEach((entry) => {
    byUser.set(String(entry.user_id), {
      ...entry,
      isListening: Boolean(entry.isListening ?? entry.is_listening),
    });
  });
  return Array.from(byUser.values());
};

const emitPresence = (io: Server, room: string) => {
  io.to(room).emit("presence:sync", {
    room,
    presence: getNormalizedPresence(room),
  });
};

const removeSocketPresence = (io: Server, socketId: string, room?: string) => {
  const targets = room ? [room] : Array.from(roomPresence.keys());
  targets.forEach((r) => {
    const sockets = roomPresence.get(r);
    if (sockets && sockets.delete(socketId)) {
      if (sockets.size === 0) roomPresence.delete(r);
      emitPresence(io, r);
    }
  });
};

/* ------------------------------ HTTP Server -------------------------------- */

const readJsonBody = (req: http.IncomingMessage): Promise<any> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        req.destroy();
        reject(new Error("Payload too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });

const emitRoomEvent = (
  io: Server,
  room: string,
  event: string,
  payload: any,
  excludeSocketId?: string
) => {
  const envelope = {
    event,
    room,
    payload: payload ?? {},
    serverNow: Date.now(),
  };
  if (excludeSocketId) {
    io.to(room).except(excludeSocketId).emit("room:event", envelope);
  } else {
    io.to(room).emit("room:event", envelope);
  }
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);

  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        ok: true,
        rooms: roomPresence.size,
        uptimeSeconds: Math.round(process.uptime()),
        serverNow: new Date().toISOString(),
      })
    );
    return;
  }

  if (req.method === "POST" && url.pathname === "/internal/broadcast") {
    const secret = String(req.headers["x-internal-secret"] || "");
    if (!INTERNAL_SECRET || secret !== INTERNAL_SECRET) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    try {
      const body = await readJsonBody(req);
      const room = typeof body?.room === "string" ? body.room : "";
      const event = typeof body?.event === "string" ? body.event : "";
      const payload = body?.payload ?? {};
      if (!room || !event) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Missing room or event" }));
        return;
      }
      emitRoomEvent(io, room, event, {
        ...payload,
        server_now: payload?.server_now || new Date().toISOString(),
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid request" }));
    }
    return;
  }

  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
});

/* ---------------------------- Socket.IO Server ----------------------------- */

const io = new Server(server, {
  cors: {
    origin: (origin, callback) => {
      if (isOriginAllowed(origin)) callback(null, true);
      else callback(new Error("Origin not allowed by CORS"));
    },
    methods: ["GET", "POST"],
    credentials: true,
  },
  transports: ["websocket", "polling"],
  pingInterval: 25000,
  pingTimeout: 20000,
});

io.use((socket: Socket, next) => {
  const token =
    typeof socket.handshake.auth?.token === "string"
      ? socket.handshake.auth.token
      : "";
  const claims = verifyJwt(token, JWT_SECRET);
  if (!claims) {
    next(new Error("Unauthorized: invalid or expired realtime token"));
    return;
  }
  socket.data.userId = String(claims.userId);
  socket.data.allowedRoom = claims.room || null;
  next();
});

io.on("connection", (socket: Socket) => {
  const userId = String(socket.data.userId);

  socket.on(
    "join_room",
    (data: { room?: string; channelId?: string | number; presence?: any }) => {
      const room =
        data?.room ||
        (data?.channelId !== undefined ? `room:${data.channelId}` : "");
      if (!room || !room.startsWith("room:")) return;
      if (socket.data.allowedRoom && socket.data.allowedRoom !== room) return;

      socket.join(room);

      let map = roomPresence.get(room);
      if (!map) {
        map = new Map();
        roomPresence.set(room, map);
      }
      const meta = data?.presence || {};
      map.set(socket.id, {
        ...meta,
        user_id: userId,
        isListening: Boolean(meta.isListening ?? meta.is_listening),
        socketId: socket.id,
        updatedAt: Date.now(),
      });
      emitPresence(io, room);
    }
  );

  socket.on(
    "leave_room",
    (data: { room?: string; channelId?: string | number }) => {
      const room =
        data?.room ||
        (data?.channelId !== undefined ? `room:${data.channelId}` : "");
      if (!room) return;
      socket.leave(room);
      removeSocketPresence(io, socket.id, room);
    }
  );

  socket.on(
    "presence:update",
    (data: { room?: string; channelId?: string | number; meta?: any }) => {
      const room =
        data?.room ||
        (data?.channelId !== undefined ? `room:${data.channelId}` : "");
      if (!room || !socket.rooms.has(room)) return;
      let map = roomPresence.get(room);
      if (!map) {
        map = new Map();
        roomPresence.set(room, map);
      }
      const prev = map.get(socket.id) || {
        user_id: userId,
        isListening: false,
        socketId: socket.id,
        updatedAt: Date.now(),
      };
      const meta = data?.meta || {};
      map.set(socket.id, {
        ...prev,
        ...meta,
        user_id: userId,
        isListening: Boolean(
          meta.isListening ?? meta.is_listening ?? prev.isListening
        ),
        socketId: socket.id,
        updatedAt: Date.now(),
      });
      emitPresence(io, room);
    }
  );

  socket.on(
    "sync_request",
    (data: { room?: string; channelId?: string | number }) => {
      const room =
        data?.room ||
        (data?.channelId !== undefined ? `room:${data.channelId}` : "");
      if (!room || !socket.rooms.has(room)) return;
      emitRoomEvent(
        io,
        room,
        "sync_request",
        {
          channelId: data?.channelId ?? room.replace(/^room:/, ""),
          requesterId: userId,
        },
        socket.id
      );
    }
  );

  socket.on(
    "room:event",
    (data: { room?: string; event?: string; payload?: any }) => {
      const room = typeof data?.room === "string" ? data.room : "";
      const event = typeof data?.event === "string" ? data.event : "";
      if (!room || !ROOM_EVENTS.has(event)) return;
      if (!socket.rooms.has(room)) {
        if (socket.data.allowedRoom && socket.data.allowedRoom !== room) return;
        socket.join(room);
      }
      emitRoomEvent(io, room, event, data?.payload ?? {}, socket.id);
    }
  );

  socket.on("disconnect", () => {
    removeSocketPresence(io, socket.id);
  });
});

/* ---------------------------- Graceful Shutdown ---------------------------- */

let shuttingDown = false;
const shutdown = (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[realtime] Received ${signal}, shutting down...`);
  io.close();
  server.close(() => process.exit(0));
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

server.listen(PORT, HOST, () => {
  console.log(`[realtime] Socket.IO listening on http://${HOST}:${PORT}`);
});
