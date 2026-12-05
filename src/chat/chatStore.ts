import { useRef, useSyncExternalStore } from 'react';
import {
  defaultChatService,
  type ChatConnectionStatus,
  type ChatMessageDTO,
  type ChatService,
} from './chatService';

const IDENTITY_STORAGE_KEY = 'orbis.chat.identity.v1';
const MUTED_STORAGE_KEY = 'orbis.chat.muted.v1';

const ANON_ADJECTIVES = [
  'Curious',
  'Silent',
  'Azure',
  'Wandering',
  'Calm',
  'Orbital',
  'Swift',
  'Lunar',
  'Solar',
  'Velvet',
  'Amber',
  'Cobalt',
  'Steady',
  'Lucid',
];

const ANON_ANIMALS = [
  'Falcon',
  'Otter',
  'Lynx',
  'Heron',
  'Fox',
  'Osprey',
  'Dolphin',
  'Kestrel',
  'Badger',
  'Puffin',
  'Panther',
  'Crane',
  'Wolf',
  'Finch',
];

const ANON_COLORS = [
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

export interface ChatIdentity {
  clientId: string;
  userId: string | null;
  name: string;
  color: string;
  sessionToken: string | null;
}

export interface ChatMessageItem extends ChatMessageDTO {
  status: 'sending' | 'sent' | 'failed';
  errorMessage?: string;
}

export interface ChatStoreState {
  activeRoomId: string | null;
  activeCountryName: string | null;
  messages: ChatMessageItem[];
  historyLoading: boolean;
  presenceCount: number;
  unreadCount: number;
  connectionStatus: ChatConnectionStatus;
  identity: ChatIdentity;
  mutedUsers: Record<string, string>;
  reportedIds: Record<string, true>;
  notice: string | null;
  isChatVisible: boolean;
}

function randomItem<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function generateClientUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `c_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
}

function loadOrCreateIdentity(): ChatIdentity {
  try {
    const raw = window.localStorage.getItem(IDENTITY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ChatIdentity>;
      if (parsed && typeof parsed.clientId === 'string' && typeof parsed.name === 'string') {
        return {
          clientId: parsed.clientId,
          userId: typeof parsed.userId === 'string' ? parsed.userId : null,
          name: parsed.name.slice(0, 20),
          color: typeof parsed.color === 'string' ? parsed.color : randomItem(ANON_COLORS),
          sessionToken: typeof parsed.sessionToken === 'string' ? parsed.sessionToken : null,
        };
      }
    }
  } catch {
    // Ignore storage errors (private browsing / restricted storage)
  }

  const fresh: ChatIdentity = {
    clientId: generateClientUuid(),
    userId: null,
    name: `${randomItem(ANON_ADJECTIVES)} ${randomItem(ANON_ANIMALS)}`.slice(0, 20),
    color: randomItem(ANON_COLORS),
    sessionToken: null,
  };
  saveIdentity(fresh);
  return fresh;
}

function saveIdentity(identity: ChatIdentity): void {
  try {
    window.localStorage.setItem(IDENTITY_STORAGE_KEY, JSON.stringify(identity));
  } catch {
    // Ignore storage errors
  }
}

function loadMutedUsers(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(MUTED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, string>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveMutedUsers(muted: Record<string, string>): void {
  try {
    window.localStorage.setItem(MUTED_STORAGE_KEY, JSON.stringify(muted));
  } catch {
    // Ignore storage errors
  }
}

function sortAndDedupeMessages(list: ChatMessageItem[]): ChatMessageItem[] {
  const byKey = new Map<string, ChatMessageItem>();
  for (const msg of list) {
    const key = msg.id || msg.clientTempId || `${msg.createdAt}-${msg.userId}`;
    const existing = byKey.get(key);
    if (!existing || msg.status === 'sent') {
      byKey.set(key, msg);
    }
  }
  return Array.from(byKey.values()).sort((a, b) => a.createdAt - b.createdAt);
}

export function deriveCountryRoomId(isoNumeric: string | null, name: string, fallbackId: string): string {
  if (isoNumeric && /^[0-9A-Za-z_-]+$/.test(isoNumeric)) {
    return `ISO_${isoNumeric.toUpperCase()}`;
  }
  const slug = (fallbackId || name)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return slug ? `ISO_${slug}` : 'ISO_GLOBAL';
}

export function createChatStore(service: ChatService = defaultChatService) {
  let state: ChatStoreState = {
    activeRoomId: null,
    activeCountryName: null,
    messages: [],
    historyLoading: false,
    presenceCount: 0,
    unreadCount: 0,
    connectionStatus: service.getStatus(),
    identity: loadOrCreateIdentity(),
    mutedUsers: loadMutedUsers(),
    reportedIds: {},
    notice: null,
    isChatVisible: true,
  };

  const listeners = new Set<() => void>();
  const presenceListeners = new Set<(roomId: string | null, count: number) => void>();
  let noticeTimer: number | null = null;
  let lastConfirmedServerMsg: { id: string; createdAt: number } | null = null;
  let hasJoinedSinceConnect = false;

  function emit() {
    listeners.forEach((cb) => cb());
  }

  function emitPresence() {
    presenceListeners.forEach((cb) => cb(state.activeRoomId, state.presenceCount));
  }

  function setState(patch: Partial<ChatStoreState>) {
    const prevPresence = state.presenceCount;
    const prevRoom = state.activeRoomId;
    state = { ...state, ...patch };
    emit();
    if (prevPresence !== state.presenceCount || prevRoom !== state.activeRoomId) {
      emitPresence();
    }
  }

  function showNotice(message: string, durationMs = 4200) {
    if (noticeTimer !== null) {
      window.clearTimeout(noticeTimer);
    }
    setState({ notice: message });
    noticeTimer = window.setTimeout(() => {
      noticeTimer = null;
      setState({ notice: null });
    }, durationMs);
  }

  function ensureConnected() {
    service.connect({
      sessionToken: state.identity.sessionToken ?? undefined,
      desiredName: state.identity.name,
      desiredColor: state.identity.color,
    });
  }

  // Subscribe to transport events once at module level (outside R3F render loop)
  service.onSession((session) => {
    const nextIdentity: ChatIdentity = {
      ...state.identity,
      userId: session.userId,
      name: session.name,
      color: session.color,
      sessionToken: session.sessionToken,
    };
    saveIdentity(nextIdentity);
    setState({ identity: nextIdentity });
  });

  service.onStatus((nextStatus) => {
    const prevStatus = state.connectionStatus;
    if (prevStatus === nextStatus) return;

    let nextMessages = state.messages;
    if (state.activeRoomId) {
      if (nextStatus === 'reconnecting' && prevStatus === 'connected') {
        nextMessages = [
          ...state.messages,
          {
            id: `sys-lost-${Date.now()}`,
            roomId: state.activeRoomId,
            userId: 'system',
            userName: 'System',
            userColor: '#64748b',
            text: 'Connection lost. Reconnecting...',
            createdAt: Date.now(),
            kind: 'system',
            status: 'sent',
          },
        ];
      } else if (nextStatus === 'connected' && prevStatus === 'reconnecting') {
        nextMessages = [
          ...state.messages,
          {
            id: `sys-restored-${Date.now()}`,
            roomId: state.activeRoomId,
            userId: 'system',
            userName: 'System',
            userColor: '#64748b',
            text: 'Connection restored',
            createdAt: Date.now(),
            kind: 'system',
            status: 'sent',
          },
        ];
      }
    }

    setState({ connectionStatus: nextStatus, messages: nextMessages });

    // On reconnect, rejoin current room and fetch only missed messages
    if (nextStatus === 'connected' && state.activeRoomId) {
      const joinOpts =
        hasJoinedSinceConnect && lastConfirmedServerMsg
          ? { sinceTs: lastConfirmedServerMsg.createdAt, sinceId: lastConfirmedServerMsg.id }
          : undefined;
      hasJoinedSinceConnect = true;
      void service.join(state.activeRoomId, joinOpts).then((res) => {
        if (res.ok && typeof res.count === 'number') {
          setState({ presenceCount: res.count });
        }
      });
    }
  });

  service.onHistory((payload) => {
    if (payload.roomId !== state.activeRoomId) return;

    const incoming: ChatMessageItem[] = payload.messages.map((m) => ({
      ...m,
      status: 'sent',
    }));

    const lastServer = incoming[incoming.length - 1];
    if (lastServer) {
      lastConfirmedServerMsg = { id: lastServer.id, createdAt: lastServer.createdAt };
    }

    const merged = payload.incremental
      ? sortAndDedupeMessages([...state.messages, ...incoming])
      : sortAndDedupeMessages([
          ...incoming,
          ...state.messages.filter((m) => m.status !== 'sent' || m.kind === 'system'),
        ]);

    setState({
      messages: merged,
      historyLoading: false,
    });
  });

  service.onMessage((msg) => {
    if (msg.roomId !== state.activeRoomId) return;

    if (msg.kind === 'user') {
      lastConfirmedServerMsg = { id: msg.id, createdAt: msg.createdAt };
    }

    const isMuted = msg.kind === 'user' && Boolean(state.mutedUsers[msg.userId]);
    const existingIdx = state.messages.findIndex(
      (item) =>
        item.id === msg.id || (msg.clientTempId && item.clientTempId === msg.clientTempId)
    );

    let nextMessages: ChatMessageItem[];
    if (existingIdx >= 0) {
      nextMessages = [...state.messages];
      nextMessages[existingIdx] = { ...msg, status: 'sent' };
      nextMessages = sortAndDedupeMessages(nextMessages);
    } else {
      nextMessages = sortAndDedupeMessages([...state.messages, { ...msg, status: 'sent' }]);
    }

    const isOwnMessage = msg.userId === state.identity.userId;
    const shouldCountUnread =
      !state.isChatVisible && msg.kind === 'user' && !isOwnMessage && !isMuted && existingIdx < 0;

    setState({
      messages: nextMessages,
      unreadCount: shouldCountUnread ? state.unreadCount + 1 : state.unreadCount,
    });
  });

  service.onPresence((payload) => {
    if (payload.roomId !== state.activeRoomId) return;
    if (payload.count !== state.presenceCount) {
      setState({ presenceCount: payload.count });
    }
  });

  return {
    getState: () => state,

    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    subscribePresence: (listener: (roomId: string | null, count: number) => void) => {
      presenceListeners.add(listener);
      listener(state.activeRoomId, state.presenceCount);
      return () => {
        presenceListeners.delete(listener);
      };
    },

    enterCountryRoom(roomId: string, countryName: string) {
      if (state.activeRoomId === roomId) return;

      const prevRoom = state.activeRoomId;
      if (prevRoom) {
        void service.leave(prevRoom);
      }

      lastConfirmedServerMsg = null;
      hasJoinedSinceConnect = false;
      ensureConnected();

      setState({
        activeRoomId: roomId,
        activeCountryName: countryName,
        messages: [],
        historyLoading: true,
        presenceCount: 0,
        unreadCount: 0,
        notice: null,
      });

      if (service.getStatus() === 'connected') {
        hasJoinedSinceConnect = true;
        void service.join(roomId).then((res) => {
          if (state.activeRoomId !== roomId) return;
          if (!res.ok) {
            setState({ historyLoading: false });
          } else if (typeof res.count === 'number') {
            setState({ presenceCount: res.count });
          }
        });
      }
    },

    leaveRoom() {
      const prevRoom = state.activeRoomId;
      if (prevRoom) {
        void service.leave(prevRoom);
      }
      lastConfirmedServerMsg = null;
      hasJoinedSinceConnect = false;
      setState({
        activeRoomId: null,
        activeCountryName: null,
        messages: [],
        historyLoading: false,
        presenceCount: 0,
        unreadCount: 0,
        notice: null,
      });
    },

    setChatVisible(visible: boolean) {
      if (state.isChatVisible === visible && (!visible || state.unreadCount === 0)) return;
      setState({
        isChatVisible: visible,
        unreadCount: visible ? 0 : state.unreadCount,
      });
    },

    async sendMessage(rawText: string) {
      const roomId = state.activeRoomId;
      if (!roomId) return;

      const trimmed = rawText.trim();
      if (!trimmed) return;
      if (trimmed.length > 300) {
        showNotice('Messages cannot exceed 300 characters.');
        return;
      }

      const clientTempId = `tmp_${generateClientUuid()}`;
      const optimistic: ChatMessageItem = {
        id: clientTempId,
        clientTempId,
        roomId,
        userId: state.identity.userId ?? state.identity.clientId,
        userName: state.identity.name,
        userColor: state.identity.color,
        text: trimmed,
        createdAt: Date.now(),
        kind: 'user',
        status: 'sending',
      };

      setState({
        messages: [...state.messages, optimistic],
      });

      const res = await service.send(roomId, trimmed, clientTempId);
      if (state.activeRoomId !== roomId) return;

      if (res.ok && res.message) {
        lastConfirmedServerMsg = { id: res.message.id, createdAt: res.message.createdAt };
        const updated = state.messages.map((item) =>
          item.clientTempId === clientTempId || item.id === res.message!.id
            ? { ...res.message!, status: 'sent' as const }
            : item
        );
        setState({ messages: sortAndDedupeMessages(updated) });
      } else {
        const errMsg = res.error || 'Failed to send message';
        if (res.code === 'RATE_LIMIT' || res.code === 'DUPLICATE_SPAM') {
          showNotice(errMsg);
        }
        setState({
          messages: state.messages.map((item) =>
            item.clientTempId === clientTempId
              ? { ...item, status: 'failed', errorMessage: errMsg }
              : item
          ),
        });
      }
    },

    async retryMessage(clientTempId: string) {
      const target = state.messages.find((m) => m.clientTempId === clientTempId);
      if (!target || !state.activeRoomId) return;

      setState({
        messages: state.messages.filter((m) => m.clientTempId !== clientTempId),
      });
      await this.sendMessage(target.text);
    },

    dismissFailedMessage(clientTempId: string) {
      setState({
        messages: state.messages.filter((m) => m.clientTempId !== clientTempId),
      });
    },

    async updateDisplayName(nextName: string): Promise<{ ok: boolean; error?: string }> {
      const cleaned = nextName.replace(/\s+/g, ' ').trim();
      if (cleaned.length < 2 || cleaned.length > 20) {
        return { ok: false, error: 'Name must be 2 to 20 characters.' };
      }

      if (service.getStatus() === 'connected') {
        const res = await service.updateName(cleaned);
        if (!res.ok) {
          return { ok: false, error: res.error || 'Could not update name.' };
        }
        const updated: ChatIdentity = {
          ...state.identity,
          name: res.name ?? cleaned,
          sessionToken: res.sessionToken ?? state.identity.sessionToken,
        };
        saveIdentity(updated);
        setState({ identity: updated });
        return { ok: true };
      }

      const updated: ChatIdentity = { ...state.identity, name: cleaned };
      saveIdentity(updated);
      setState({ identity: updated });
      return { ok: true };
    },

    muteUser(userId: string, userName: string) {
      if (!userId || userId === state.identity.userId) return;
      const nextMuted = { ...state.mutedUsers, [userId]: userName };
      saveMutedUsers(nextMuted);
      setState({ mutedUsers: nextMuted });
      showNotice(`Muted ${userName} locally.`, 2800);
    },

    unmuteUser(userId: string) {
      if (!state.mutedUsers[userId]) return;
      const nextMuted = { ...state.mutedUsers };
      delete nextMuted[userId];
      saveMutedUsers(nextMuted);
      setState({ mutedUsers: nextMuted });
    },

    async reportMessage(messageId: string) {
      if (!state.activeRoomId || state.reportedIds[messageId]) return;
      const res = await service.reportMessage(state.activeRoomId, messageId);
      if (res.ok) {
        setState({
          reportedIds: { ...state.reportedIds, [messageId]: true },
        });
        showNotice('Message reported. Thank you.', 2800);
      } else {
        showNotice(res.error || 'Could not submit report.', 2800);
      }
    },

    clearNotice() {
      setState({ notice: null });
    },
  };
}

export const chatStore = createChatStore();

export function useChatStore<T>(selector: (state: ChatStoreState) => T): T {
  const cacheRef = useRef<{ state: ChatStoreState | null; value: T }>({
    state: null,
    value: undefined as T,
  });

  return useSyncExternalStore(
    chatStore.subscribe,
    () => {
      const nextState = chatStore.getState();
      if (cacheRef.current.state === nextState) {
        return cacheRef.current.value;
      }
      const nextVal = selector(nextState);
      cacheRef.current.state = nextState;
      cacheRef.current.value = nextVal;
      return nextVal;
    },
    () => selector(chatStore.getState())
  );
}
