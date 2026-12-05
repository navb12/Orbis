import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Server as SocketIOServer } from 'socket.io';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MAX_MESSAGE_LENGTH = 300;
const MIN_NAME_LENGTH = 2;
const MAX_NAME_LENGTH = 20;
const HISTORY_LIMIT = 50;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const PRUNE_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 10_000;
const PRESENCE_THROTTLE_MS = 1000;
const DUPLICATE_STREAK_BLOCK = 3;

const ADJECTIVES = [
  'Curious',
  'Silent',
  'Azure',
  'Wandering',
  'Calm',
  'Orbital',
  'Swift',
  'Lunar',
  'Solar',
  'Boreal',
  'Velvet',
  'Amber',
  'Cobalt',
  'Steady',
  'Lucid',
  'Distant',
];

const ANIMALS = [
  'Falcon',
  'Otter',
  'Lynx',
  'Heron',
  'Fox',
  'Osprey',
  'Dolphin',
  'Kestrel',
  'Badger',
  'ibis',
  'Puffin',
  'Panther',
  'Crane',
  'Wolf',
  'Finch',
  'Seal',
].map((a) => a.charAt(0).toUpperCase() + a.slice(1));

const USER_COLORS = [
  '#7dd3fc',
  '#38bdf8',
  '#34d399',
  '#a78bfa',
  '#f472b6',
  '#fbbf24',
  '#60a5fa',
  '#2dd4bf',
  '#fb923c',
  '#c084fc',
];

// Basic profanity word-list masked with asterisks while preserving first letter
const PROFANITY_WORDS = [
  'fuck',
  'fucking',
  'fucked',
  'fucker',
  'shit',
  'shitty',
  'bullshit',
  'bitch',
  'bitches',
  'asshole',
  'bastard',
  'dick',
  'cock',
  'pussy',
  'cunt',
  'whore',
  'slut',
  'fag',
  'faggot',
  'nigger',
  'nigga',
  'retard',
  'retarded',
  'motherfucker',
];

const PROFANITY_REGEX = new RegExp(`\\b(${PROFANITY_WORDS.join('|')})\\b`, 'gi');

function maskProfanity(text) {
  return text.replace(PROFANITY_REGEX, (match) => {
    if (match.length <= 2) return '*'.repeat(match.length);
    return match[0] + '*'.repeat(match.length - 1);
  });
}

function stripHtmlAndControl(input) {
  return String(input ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\r\n?/g, '\n');
}

function normalizeRoomId(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
  if (!cleaned || cleaned.length > 48) return null;
  return cleaned;
}

function generateAnonymousIdentity() {
  const adj = ADJECTIVES[crypto.randomInt(0, ADJECTIVES.length)];
  const animal = ANIMALS[crypto.randomInt(0, ANIMALS.length)];
  const color = USER_COLORS[crypto.randomInt(0, USER_COLORS.length)];
  return {
    name: `${adj} ${animal}`.slice(0, MAX_NAME_LENGTH),
    color,
  };
}

function sanitizeDisplayName(rawName, fallbackName) {
  const cleaned = maskProfanity(
    stripHtmlAndControl(rawName)
      .replace(/\s+/g, ' ')
      .trim()
  );
  if (cleaned.length < MIN_NAME_LENGTH || cleaned.length > MAX_NAME_LENGTH) {
    return fallbackName;
  }
  return cleaned;
}

function sanitizeColor(rawColor, fallbackColor) {
  const trimmed = String(rawColor || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
  return fallbackColor;
}

function createTokenCodec(secret) {
  const key = Buffer.from(secret, 'utf8');

  function sign(payload) {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', key).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  }

  function verify(token) {
    if (typeof token !== 'string') return null;
    const dotIdx = token.indexOf('.');
    if (dotIdx <= 0) return null;
    const encoded = token.slice(0, dotIdx);
    const sig = token.slice(dotIdx + 1);
    if (!encoded || !sig) return null;

    const expected = crypto.createHmac('sha256', key).update(encoded).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length) return null;
    if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;

    try {
      const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
      if (!parsed || typeof parsed.userId !== 'string' || typeof parsed.name !== 'string') {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  return { sign, verify };
}

/**
 * Resolves a client IP strictly in-memory for connection rate limiting;
 * never persisted or exposed to any client.
 */
function getClientIpKey(socket) {
  const xff = socket.handshake.headers['x-forwarded-for'];
  const first = Array.isArray(xff) ? xff[0] : typeof xff === 'string' ? xff.split(',')[0] : '';
  return (first || socket.handshake.address || 'unknown').trim();
}

export function createChatServer({
  httpServer,
  corsOrigin = '*',
  dbPath = process.env.CHAT_DB_PATH || path.join(__dirname, 'data', 'orbis-chat.db'),
  sessionSecret = process.env.CHAT_SESSION_SECRET || '',
  maxConnectionsPerIp = Number(process.env.CHAT_MAX_CONN_PER_IP || 10),
}) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT UNIQUE NOT NULL,
      room_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      user_color TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_messages_room_time
      ON messages (room_id, created_at, seq);

    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      room_id TEXT NOT NULL,
      reporter_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE(message_id, reporter_id)
    );
  `);

  // Persist an auto-generated signing secret locally if env var is unset so sessions survive restarts
  let effectiveSecret = sessionSecret.trim();
  if (!effectiveSecret) {
    const existing = db.prepare(`SELECT value FROM meta WHERE key = 'session_secret'`).get();
    if (existing?.value) {
      effectiveSecret = existing.value;
    } else {
      effectiveSecret = crypto.randomBytes(32).toString('hex');
      db.prepare(`INSERT INTO meta (key, value) VALUES ('session_secret', ?)`).run(effectiveSecret);
    }
  }

  const tokens = createTokenCodec(effectiveSecret);

  const stmtInsertMessage = db.prepare(`
    INSERT INTO messages (id, room_id, user_id, user_name, user_color, text, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const stmtLatestMessages = db.prepare(`
    SELECT id, room_id, user_id, user_name, user_color, text, created_at
    FROM (
      SELECT seq, id, room_id, user_id, user_name, user_color, text, created_at
      FROM messages
      WHERE room_id = ? AND created_at >= ?
      ORDER BY created_at DESC, seq DESC
      LIMIT ?
    )
    ORDER BY created_at ASC, seq ASC
  `);

  const stmtMissedMessages = db.prepare(`
    SELECT id, room_id, user_id, user_name, user_color, text, created_at
    FROM messages
    WHERE room_id = ?
      AND created_at >= ?
      AND (
        CASE
          WHEN EXISTS (SELECT 1 FROM messages WHERE id = ? AND room_id = ?)
            THEN seq > (SELECT seq FROM messages WHERE id = ? AND room_id = ?)
          ELSE created_at > ?
        END
      )
    ORDER BY created_at ASC, seq ASC
    LIMIT 100
  `);

  const stmtInsertReport = db.prepare(`
    INSERT OR IGNORE INTO reports (id, message_id, room_id, reporter_id, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const stmtPruneMessages = db.prepare(`DELETE FROM messages WHERE created_at < ?`);

  // Short in-memory cache of last 50 messages per room
  const roomCache = new Map();
  // Active room presence: roomId -> Map<socketId, userId>
  const roomMembers = new Map();
  // Throttled presence broadcast state: roomId -> { lastSentAt, timer }
  const presenceThrottle = new Map();
  // Ephemeral per-IP connection counts
  const ipConnectionCounts = new Map();
  // Rate limit timestamps: userId -> number[]
  const rateLimitBuckets = new Map();
  // Duplicate-spam tracker: `${userId}:${roomId}` -> { text, count }
  const duplicateTracker = new Map();

  function rowToMessage(row) {
    return {
      id: row.id,
      roomId: row.room_id,
      userId: row.user_id,
      userName: row.user_name,
      userColor: row.user_color,
      text: row.text,
      createdAt: row.created_at,
      kind: 'user',
    };
  }

  function getRoomHistory(roomId) {
    const cutoff = Date.now() - RETENTION_MS;
    const cached = roomCache.get(roomId);
    if (cached) {
      const fresh = cached.filter((m) => m.createdAt >= cutoff);
      if (fresh.length !== cached.length) roomCache.set(roomId, fresh);
      return fresh;
    }

    const rows = stmtLatestMessages.all(roomId, cutoff, HISTORY_LIMIT);
    const messages = rows.map(rowToMessage);
    roomCache.set(roomId, messages);
    return messages;
  }

  function getMissedMessages(roomId, sinceTs, sinceId) {
    const cutoff = Date.now() - RETENTION_MS;
    const safeSince = Math.max(cutoff, Number(sinceTs) || 0);
    const idStr = String(sinceId || '');
    const rows = stmtMissedMessages.all(roomId, cutoff, idStr, roomId, idStr, roomId, safeSince);
    return rows.map(rowToMessage);
  }

  function appendMessageToCache(roomId, message) {
    const list = getRoomHistory(roomId);
    const next = [...list, message];
    if (next.length > HISTORY_LIMIT) {
      next.splice(0, next.length - HISTORY_LIMIT);
    }
    roomCache.set(roomId, next);
  }

  function pruneOldMessages() {
    const cutoff = Date.now() - RETENTION_MS;
    stmtPruneMessages.run(cutoff);
    for (const [roomId, msgs] of roomCache.entries()) {
      const kept = msgs.filter((m) => m.createdAt >= cutoff);
      if (kept.length === 0) roomCache.delete(roomId);
      else if (kept.length !== msgs.length) roomCache.set(roomId, kept);
    }
  }

  pruneOldMessages();
  const pruneTimer = setInterval(pruneOldMessages, PRUNE_INTERVAL_MS);
  pruneTimer.unref?.();

  function getRoomPresenceCount(roomId) {
    const members = roomMembers.get(roomId);
    if (!members || members.size === 0) return 0;
    return new Set(members.values()).size;
  }

  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: corsOrigin === '*' ? true : corsOrigin.split(',').map((s) => s.trim()),
      methods: ['GET', 'POST'],
    },
    maxHttpBufferSize: 16 * 1024,
  });

  function broadcastPresence(roomId) {
    const now = Date.now();
    let state = presenceThrottle.get(roomId);
    if (!state) {
      state = { lastSentAt: 0, timer: null };
      presenceThrottle.set(roomId, state);
    }

    const emitNow = () => {
      state.lastSentAt = Date.now();
      state.timer = null;
      const count = getRoomPresenceCount(roomId);
      io.to(roomId).emit('presence_update', { roomId, count });
      if (count === 0) {
        roomMembers.delete(roomId);
      }
    };

    const elapsed = now - state.lastSentAt;
    if (elapsed >= PRESENCE_THROTTLE_MS) {
      if (state.timer) {
        clearTimeout(state.timer);
        state.timer = null;
      }
      emitNow();
    } else if (!state.timer) {
      state.timer = setTimeout(emitNow, PRESENCE_THROTTLE_MS - elapsed);
      state.timer.unref?.();
    }
  }

  function leaveCurrentRoom(socket, notifyLeave = false) {
    const prevRoomId = socket.data.roomId;
    if (!prevRoomId) return;

    socket.leave(prevRoomId);
    socket.data.roomId = null;

    const members = roomMembers.get(prevRoomId);
    if (members) {
      members.delete(socket.id);
    }

    if (notifyLeave && socket.data.user) {
      socket.to(prevRoomId).emit('new_message', {
        id: `sys-${crypto.randomUUID()}`,
        roomId: prevRoomId,
        userId: 'system',
        userName: 'System',
        userColor: '#64748b',
        text: `${socket.data.user.name} left`,
        createdAt: Date.now(),
        kind: 'system',
      });
    }

    broadcastPresence(prevRoomId);
  }

  // Enforce per-IP connection limit before establishing socket
  io.use((socket, next) => {
    const ipKey = getClientIpKey(socket);
    const active = ipConnectionCounts.get(ipKey) || 0;
    if (active >= maxConnectionsPerIp) {
      next(new Error('Too many concurrent connections from your network.'));
      return;
    }

    ipConnectionCounts.set(ipKey, active + 1);
    socket.data.ipKey = ipKey;

    const auth = socket.handshake.auth || {};
    const verified = tokens.verify(auth.sessionToken);
    const fallback = generateAnonymousIdentity();

    if (verified) {
      socket.data.user = {
        userId: verified.userId,
        name: sanitizeDisplayName(verified.name, fallback.name),
        color: sanitizeColor(verified.color, fallback.color),
      };
    } else {
      const userId = `u_${crypto.randomUUID()}`;
      socket.data.user = {
        userId,
        name: sanitizeDisplayName(auth.desiredName, fallback.name),
        color: sanitizeColor(auth.desiredColor, fallback.color),
      };
    }

    socket.data.sessionToken = tokens.sign(socket.data.user);
    next();
  });

  io.on('connection', (socket) => {
    socket.emit('session_ready', {
      sessionToken: socket.data.sessionToken,
      userId: socket.data.user.userId,
      name: socket.data.user.name,
      color: socket.data.user.color,
    });

    socket.on('update_name', (payload, ack) => {
      const rawName = typeof payload?.name === 'string' ? payload.name : '';
      const stripped = maskProfanity(stripHtmlAndControl(rawName).replace(/\s+/g, ' ').trim());

      if (stripped.length < MIN_NAME_LENGTH || stripped.length > MAX_NAME_LENGTH) {
        ack?.({
          ok: false,
          error: `Display name must be ${MIN_NAME_LENGTH} to ${MAX_NAME_LENGTH} characters.`,
        });
        return;
      }

      socket.data.user = {
        ...socket.data.user,
        name: stripped,
      };
      socket.data.sessionToken = tokens.sign(socket.data.user);

      ack?.({
        ok: true,
        name: socket.data.user.name,
        sessionToken: socket.data.sessionToken,
      });
    });

    socket.on('join_room', (payload, ack) => {
      const roomId = normalizeRoomId(payload?.roomId);
      if (!roomId) {
        ack?.({ ok: false, error: 'Invalid country room code.' });
        return;
      }

      const isReconnectIncremental = Boolean(payload?.sinceTs);
      const alreadyInRoom = socket.data.roomId === roomId;

      if (!alreadyInRoom) {
        leaveCurrentRoom(socket, false);
        socket.join(roomId);
        socket.data.roomId = roomId;

        let members = roomMembers.get(roomId);
        if (!members) {
          members = new Map();
          roomMembers.set(roomId, members);
        }
        const hadUserAlready = Array.from(members.values()).includes(socket.data.user.userId);
        members.set(socket.id, socket.data.user.userId);

        if (!isReconnectIncremental && !hadUserAlready) {
          socket.to(roomId).emit('new_message', {
            id: `sys-${crypto.randomUUID()}`,
            roomId,
            userId: 'system',
            userName: 'System',
            userColor: '#64748b',
            text: `${socket.data.user.name} joined`,
            createdAt: Date.now(),
            kind: 'system',
          });
        }
      }

      const messages = isReconnectIncremental
        ? getMissedMessages(roomId, payload.sinceTs, payload.sinceId)
        : getRoomHistory(roomId);

      const presenceCount = getRoomPresenceCount(roomId);

      socket.emit('history', {
        roomId,
        messages,
        incremental: isReconnectIncremental,
      });

      // Immediately update the joining client and throttled-broadcast to the room
      socket.emit('presence_update', { roomId, count: presenceCount });
      broadcastPresence(roomId);

      ack?.({ ok: true, roomId, count: presenceCount });
    });

    socket.on('leave_room', (payload, ack) => {
      const requestedRoom = payload?.roomId ? normalizeRoomId(payload.roomId) : socket.data.roomId;
      if (socket.data.roomId && (!requestedRoom || socket.data.roomId === requestedRoom)) {
        leaveCurrentRoom(socket, false);
      }
      ack?.({ ok: true });
    });

    socket.on('send_message', (payload, ack) => {
      const roomId = normalizeRoomId(payload?.roomId || socket.data.roomId);
      if (!roomId || socket.data.roomId !== roomId) {
        ack?.({ ok: false, code: 'NOT_IN_ROOM', error: 'Join a country room before sending.' });
        return;
      }

      const user = socket.data.user;
      const rawText = typeof payload?.text === 'string' ? payload.text : '';
      const cleaned = stripHtmlAndControl(rawText).trim();

      if (!cleaned) {
        ack?.({ ok: false, code: 'EMPTY', error: 'Message cannot be empty.' });
        return;
      }

      if (cleaned.length > MAX_MESSAGE_LENGTH) {
        ack?.({
          ok: false,
          code: 'TOO_LONG',
          error: `Messages are limited to ${MAX_MESSAGE_LENGTH} characters.`,
        });
        return;
      }

      // Rate limiting: max 5 messages per 10 seconds per user
      const now = Date.now();
      const timestamps = (rateLimitBuckets.get(user.userId) || []).filter(
        (ts) => now - ts < RATE_LIMIT_WINDOW_MS
      );
      if (timestamps.length >= RATE_LIMIT_MAX) {
        rateLimitBuckets.set(user.userId, timestamps);
        ack?.({
          ok: false,
          code: 'RATE_LIMIT',
          error: "You're sending messages too fast. Please wait a few seconds.",
        });
        return;
      }

      // Duplicate-spam check: block repeating the same message 3 times in a row
      const normalizedForDup = cleaned.toLowerCase().replace(/\s+/g, ' ');
      const dupKey = `${user.userId}:${roomId}`;
      const prevDup = duplicateTracker.get(dupKey);
      const nextStreak = prevDup && prevDup.text === normalizedForDup ? prevDup.count + 1 : 1;
      if (nextStreak >= DUPLICATE_STREAK_BLOCK) {
        ack?.({
          ok: false,
          code: 'DUPLICATE_SPAM',
          error: "Please don't repeat the same message multiple times in a row.",
        });
        return;
      }

      // Commit rate limit & duplicate streak
      timestamps.push(now);
      rateLimitBuckets.set(user.userId, timestamps);
      duplicateTracker.set(dupKey, { text: normalizedForDup, count: nextStreak });

      const filteredText = maskProfanity(cleaned);
      const message = {
        id: `m_${crypto.randomUUID()}`,
        roomId,
        userId: user.userId,
        userName: user.name,
        userColor: user.color,
        text: filteredText,
        createdAt: now,
        kind: 'user',
        clientTempId: typeof payload?.clientTempId === 'string' ? payload.clientTempId : undefined,
      };

      stmtInsertMessage.run(
        message.id,
        message.roomId,
        message.userId,
        message.userName,
        message.userColor,
        message.text,
        message.createdAt
      );
      appendMessageToCache(roomId, { ...message, clientTempId: undefined });

      io.to(roomId).emit('new_message', message);
      ack?.({ ok: true, message });
    });

    socket.on('report_message', (payload, ack) => {
      const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : '';
      const roomId = normalizeRoomId(payload?.roomId || socket.data.roomId);
      if (!messageId || !roomId) {
        ack?.({ ok: false, error: 'Invalid report target.' });
        return;
      }
      const reason = stripHtmlAndControl(payload?.reason || 'inappropriate').slice(0, 120);
      stmtInsertReport.run(
        `r_${crypto.randomUUID()}`,
        messageId,
        roomId,
        socket.data.user.userId,
        reason,
        Date.now()
      );
      ack?.({ ok: true });
    });

    socket.on('disconnect', () => {
      leaveCurrentRoom(socket, false);
      const ipKey = socket.data.ipKey;
      if (ipKey) {
        const nextCount = (ipConnectionCounts.get(ipKey) || 1) - 1;
        if (nextCount <= 0) ipConnectionCounts.delete(ipKey);
        else ipConnectionCounts.set(ipKey, nextCount);
      }
    });
  });

  return {
    io,
    close() {
      clearInterval(pruneTimer);
      for (const state of presenceThrottle.values()) {
        if (state.timer) clearTimeout(state.timer);
      }
      io.close();
      db.close();
    },
  };
}
