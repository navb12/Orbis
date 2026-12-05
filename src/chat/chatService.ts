import { io, type Socket } from 'socket.io-client';

export type ChatConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export interface ChatSessionInfo {
  sessionToken: string;
  userId: string;
  name: string;
  color: string;
}

export interface ChatMessageDTO {
  id: string;
  roomId: string;
  userId: string;
  userName: string;
  userColor: string;
  text: string;
  createdAt: number;
  kind: 'user' | 'system';
  clientTempId?: string;
}

export interface ChatHistoryPayload {
  roomId: string;
  messages: ChatMessageDTO[];
  incremental: boolean;
}

export interface ChatPresencePayload {
  roomId: string;
  count: number;
}

export interface JoinRoomOptions {
  sinceTs?: number;
  sinceId?: string;
}

export interface SendMessageResult {
  ok: boolean;
  message?: ChatMessageDTO;
  code?: string;
  error?: string;
}

export interface UpdateNameResult {
  ok: boolean;
  name?: string;
  sessionToken?: string;
  error?: string;
}

export interface ReportResult {
  ok: boolean;
  error?: string;
}

/**
 * Transport-agnostic chat interface so Socket.IO can be swapped for
 * Supabase Realtime or another provider without touching UI/state logic.
 */
export interface ChatService {
  connect(auth: { sessionToken?: string; desiredName?: string; desiredColor?: string }): void;
  disconnect(): void;
  getStatus(): ChatConnectionStatus;
  join(roomId: string, options?: JoinRoomOptions): Promise<{ ok: boolean; count?: number; error?: string }>;
  leave(roomId?: string): Promise<void>;
  send(roomId: string, text: string, clientTempId: string): Promise<SendMessageResult>;
  updateName(name: string): Promise<UpdateNameResult>;
  reportMessage(roomId: string, messageId: string, reason?: string): Promise<ReportResult>;
  onMessage(cb: (message: ChatMessageDTO) => void): () => void;
  onPresence(cb: (presence: ChatPresencePayload) => void): () => void;
  onHistory(cb: (history: ChatHistoryPayload) => void): () => void;
  onSession(cb: (session: ChatSessionInfo) => void): () => void;
  onStatus(cb: (status: ChatConnectionStatus) => void): () => void;
}

const DEFAULT_SERVER_URL = (import.meta.env.VITE_CHAT_SERVER_URL as string | undefined)?.trim() || undefined;

export function createSocketIoChatService(serverUrl = DEFAULT_SERVER_URL): ChatService {
  let socket: Socket | null = null;
  let status: ChatConnectionStatus = 'disconnected';
  let hasConnectedOnce = false;

  const messageListeners = new Set<(m: ChatMessageDTO) => void>();
  const presenceListeners = new Set<(p: ChatPresencePayload) => void>();
  const historyListeners = new Set<(h: ChatHistoryPayload) => void>();
  const sessionListeners = new Set<(s: ChatSessionInfo) => void>();
  const statusListeners = new Set<(s: ChatConnectionStatus) => void>();

  function setStatus(next: ChatConnectionStatus) {
    if (status === next) return;
    status = next;
    statusListeners.forEach((cb) => cb(next));
  }

  function connect(auth: { sessionToken?: string; desiredName?: string; desiredColor?: string }) {
    if (socket) {
      socket.auth = auth;
      if (!socket.connected) {
        setStatus(hasConnectedOnce ? 'reconnecting' : 'connecting');
        socket.connect();
      }
      return;
    }

    setStatus('connecting');
    socket = io(serverUrl, {
      auth,
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 15000,
      randomizationFactor: 0.4,
      timeout: 10000,
    });

    socket.on('connect', () => {
      hasConnectedOnce = true;
      setStatus('connected');
    });

    socket.on('disconnect', () => {
      setStatus(hasConnectedOnce ? 'reconnecting' : 'disconnected');
    });

    socket.on('connect_error', () => {
      setStatus(hasConnectedOnce ? 'reconnecting' : 'disconnected');
    });

    socket.io.on('reconnect_attempt', () => {
      setStatus('reconnecting');
    });

    socket.on('session_ready', (payload: ChatSessionInfo) => {
      if (socket) {
        socket.auth = {
          ...(typeof socket.auth === 'object' ? socket.auth : {}),
          sessionToken: payload.sessionToken,
          desiredName: payload.name,
          desiredColor: payload.color,
        };
      }
      sessionListeners.forEach((cb) => cb(payload));
    });

    socket.on('history', (payload: ChatHistoryPayload) => {
      historyListeners.forEach((cb) => cb(payload));
    });

    socket.on('new_message', (payload: ChatMessageDTO) => {
      messageListeners.forEach((cb) => cb(payload));
    });

    socket.on('presence_update', (payload: ChatPresencePayload) => {
      presenceListeners.forEach((cb) => cb(payload));
    });
  }

  function disconnect() {
    if (!socket) return;
    socket.removeAllListeners();
    socket.disconnect();
    socket = null;
    hasConnectedOnce = false;
    setStatus('disconnected');
  }

  function join(roomId: string, options?: JoinRoomOptions) {
    return new Promise<{ ok: boolean; count?: number; error?: string }>((resolve) => {
      if (!socket || !socket.connected) {
        resolve({ ok: false, error: 'Not connected to chat server' });
        return;
      }
      socket.timeout(8000).emit(
        'join_room',
        {
          roomId,
          sinceTs: options?.sinceTs,
          sinceId: options?.sinceId,
        },
        (err: Error | null, response?: { ok: boolean; count?: number; error?: string }) => {
          if (err) {
            resolve({ ok: false, error: 'Timed out joining room' });
            return;
          }
          resolve(response ?? { ok: true });
        }
      );
    });
  }

  function leave(roomId?: string) {
    return new Promise<void>((resolve) => {
      if (!socket || !socket.connected) {
        resolve();
        return;
      }
      socket.timeout(4000).emit('leave_room', { roomId }, () => resolve());
    });
  }

  function send(roomId: string, text: string, clientTempId: string) {
    return new Promise<SendMessageResult>((resolve) => {
      if (!socket || !socket.connected) {
        resolve({ ok: false, code: 'OFFLINE', error: 'Reconnecting to chat...' });
        return;
      }
      socket.timeout(8000).emit(
        'send_message',
        { roomId, text, clientTempId },
        (err: Error | null, response?: SendMessageResult) => {
          if (err) {
            resolve({ ok: false, code: 'TIMEOUT', error: 'Message timed out. Retry?' });
            return;
          }
          resolve(response ?? { ok: false, error: 'Unknown send error' });
        }
      );
    });
  }

  function updateName(name: string) {
    return new Promise<UpdateNameResult>((resolve) => {
      if (!socket || !socket.connected) {
        resolve({ ok: false, error: 'Cannot change name while disconnected.' });
        return;
      }
      socket.timeout(5000).emit('update_name', { name }, (err: Error | null, res?: UpdateNameResult) => {
        if (err) {
          resolve({ ok: false, error: 'Timed out updating display name.' });
          return;
        }
        if (res?.ok && res.sessionToken && socket) {
          socket.auth = {
            ...(typeof socket.auth === 'object' ? socket.auth : {}),
            sessionToken: res.sessionToken,
            desiredName: res.name,
          };
        }
        resolve(res ?? { ok: false, error: 'Unable to update name.' });
      });
    });
  }

  function reportMessage(roomId: string, messageId: string, reason = 'inappropriate') {
    return new Promise<ReportResult>((resolve) => {
      if (!socket || !socket.connected) {
        resolve({ ok: false, error: 'Offline' });
        return;
      }
      socket
        .timeout(5000)
        .emit('report_message', { roomId, messageId, reason }, (err: Error | null, res?: ReportResult) => {
          if (err) {
            resolve({ ok: false, error: 'Timed out submitting report' });
            return;
          }
          resolve(res ?? { ok: true });
        });
    });
  }

  return {
    connect,
    disconnect,
    getStatus: () => status,
    join,
    leave,
    send,
    updateName,
    reportMessage,
    onMessage(cb) {
      messageListeners.add(cb);
      return () => messageListeners.delete(cb);
    },
    onPresence(cb) {
      presenceListeners.add(cb);
      return () => presenceListeners.delete(cb);
    },
    onHistory(cb) {
      historyListeners.add(cb);
      return () => historyListeners.delete(cb);
    },
    onSession(cb) {
      sessionListeners.add(cb);
      return () => sessionListeners.delete(cb);
    },
    onStatus(cb) {
      statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
  };
}

export const defaultChatService = createSocketIoChatService();
