import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  chatStore,
  useChatStore,
} from '../chat/chatStore';
import type { CountryRecord } from '../globe';

export interface ChatPanelProps {
  country: CountryRecord | null;
  flagUrl?: string | null;
  flagAlt?: string;
  collapsed: boolean;
  onToggleCollapse: () => void;
  /** 'desktop' renders the left glass panel + collapsed edge tab; 'mobile-tab' renders inside the bottom sheet */
  variant?: 'desktop' | 'mobile-tab';
}

const MAX_CHARS = 300;
const NEAR_BOTTOM_THRESHOLD_PX = 64;
const GROUP_WINDOW_MS = 3 * 60 * 1000;

function formatRelativeTime(ts: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function ChatSkeleton() {
  return (
    <div className="orbis-chat-skeleton" aria-busy="true" aria-label="Loading chat history">
      <div className="orbis-chat-skel-row">
        <div className="orbis-skeleton-line" style={{ width: '34%', height: '10px' }} />
        <div className="orbis-skeleton-line" style={{ width: '76%', height: '32px' }} />
      </div>
      <div className="orbis-chat-skel-row orbis-chat-skel-row--own">
        <div className="orbis-skeleton-line" style={{ width: '58%', height: '28px' }} />
      </div>
      <div className="orbis-chat-skel-row">
        <div className="orbis-skeleton-line" style={{ width: '28%', height: '10px' }} />
        <div className="orbis-skeleton-line" style={{ width: '82%', height: '40px' }} />
      </div>
    </div>
  );
}

export function ChatPanel({
  country,
  flagUrl,
  flagAlt,
  collapsed,
  onToggleCollapse,
  variant = 'desktop',
}: ChatPanelProps) {
  const messages = useChatStore((s) => s.messages);
  const historyLoading = useChatStore((s) => s.historyLoading);
  const presenceCount = useChatStore((s) => s.presenceCount);
  const unreadCount = useChatStore((s) => s.unreadCount);
  const connectionStatus = useChatStore((s) => s.connectionStatus);
  const identity = useChatStore((s) => s.identity);
  const mutedUsers = useChatStore((s) => s.mutedUsers);
  const reportedIds = useChatStore((s) => s.reportedIds);
  const notice = useChatStore((s) => s.notice);

  const [draft, setDraft] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [showNewMsgPill, setShowNewMsgPill] = useState(false);

  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState(identity.name);
  const [nameError, setNameError] = useState<string | null>(null);
  const [savingName, setSavingName] = useState(false);
  const [showMutedDrawer, setShowMutedDrawer] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const prevMsgCountRef = useRef(0);
  const prevCountryIdRef = useRef<string | null>(null);

  // Tick relative timestamps every 30s
  useEffect(() => {
    if (!country) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [country]);

  // Reset local scroll/edit state when switching countries
  useEffect(() => {
    const nextId = country?.id ?? null;
    if (prevCountryIdRef.current !== nextId) {
      prevCountryIdRef.current = nextId;
      prevMsgCountRef.current = 0;
      setIsNearBottom(true);
      setShowNewMsgPill(false);
      setEditingName(false);
      setNameError(null);
      setDraft('');
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }
    }
  }, [country]);

  useEffect(() => {
    if (!editingName) {
      setNameInput(identity.name);
    }
  }, [identity.name, editingName]);

  const visibleMessages = useMemo(
    () =>
      messages.filter((msg) => {
        if (msg.kind === 'system') return true;
        return !mutedUsers[msg.userId];
      }),
    [messages, mutedUsers]
  );

  // Auto-scroll when user is near bottom; otherwise show "New messages" pill
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const count = visibleMessages.length;
    const hadNew = count > prevMsgCountRef.current;
    prevMsgCountRef.current = count;

    if (!hadNew) return;

    const lastMsg = visibleMessages[visibleMessages.length - 1];
    const isOwnLatest =
      lastMsg &&
      (lastMsg.userId === identity.userId || lastMsg.userId === identity.clientId);

    if (isNearBottom || isOwnLatest) {
      requestAnimationFrame(() => {
        if (scrollRef.current) {
          scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        }
      });
      setShowNewMsgPill(false);
    } else {
      setShowNewMsgPill(true);
    }
  }, [visibleMessages, isNearBottom, identity.userId, identity.clientId]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distanceFromBottom <= NEAR_BOTTOM_THRESHOLD_PX;
    setIsNearBottom(near);
    if (near) {
      setShowNewMsgPill(false);
    }
  };

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setIsNearBottom(true);
    setShowNewMsgPill(false);
  };

  const adjustTextareaHeight = (el: HTMLTextAreaElement) => {
    el.style.height = 'auto';
    // Up to ~4 lines (approx 92px)
    el.style.height = `${Math.min(92, Math.max(36, el.scrollHeight))}px`;
  };

  const handleSubmit = async () => {
    if (connectionStatus !== 'connected') return;
    const trimmed = draft.trim();
    if (!trimmed || trimmed.length > MAX_CHARS) return;

    setDraft('');
    if (textareaRef.current) {
      textareaRef.current.style.height = '36px';
    }
    await chatStore.sendMessage(trimmed);
  };

  const handleTextareaKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const handleSaveName = async () => {
    setSavingName(true);
    setNameError(null);
    const res = await chatStore.updateDisplayName(nameInput);
    setSavingName(false);
    if (res.ok) {
      setEditingName(false);
    } else {
      setNameError(res.error || 'Invalid name');
    }
  };

  const mutedEntries = Object.entries(mutedUsers);
  const isDisconnected = connectionStatus !== 'connected';
  const remainingChars = MAX_CHARS - draft.length;
  const showCharCounter = draft.length >= 220;
  const isOpen = country !== null;

  const statusLabel =
    connectionStatus === 'connected'
      ? 'Connected'
      : connectionStatus === 'reconnecting'
        ? 'Reconnecting...'
        : connectionStatus === 'connecting'
          ? 'Connecting...'
          : 'Disconnected';

  const chatBody = country ? (
    <div className="orbis-chat-inner">
      {/* Header (desktop shows flag, country, live count, collapse toggle) */}
      {variant === 'desktop' && (
        <header className="orbis-chat-header">
          <div className="orbis-chat-title-group">
            {flagUrl ? (
              <img src={flagUrl} alt={flagAlt || `${country.name} flag`} className="orbis-flag-img" />
            ) : (
              <div className="orbis-flag-placeholder" aria-hidden="true" />
            )}
            <div className="orbis-chat-title-meta">
              <h2 className="orbis-chat-title">{country.name}</h2>
              <div className="orbis-presence-line">
                <span className="orbis-presence-dot" aria-hidden="true" />
                <span>
                  {presenceCount} {presenceCount === 1 ? 'person' : 'people'} here
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            className="orbis-chat-collapse-btn"
            onClick={onToggleCollapse}
            title="Collapse chat"
            aria-label="Collapse chat panel"
          >
            «
          </button>
        </header>
      )}

      {/* Identity & Connection strip */}
      <div className="orbis-chat-subbar">
        {editingName ? (
          <form
            className="orbis-name-edit-form"
            onSubmit={(e) => {
              e.preventDefault();
              void handleSaveName();
            }}
          >
            <input
              type="text"
              className="orbis-name-input"
              value={nameInput}
              minLength={2}
              maxLength={20}
              autoFocus
              disabled={savingName}
              onChange={(e) => setNameInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setEditingName(false);
                  setNameError(null);
                  setNameInput(identity.name);
                }
              }}
              aria-label="Display name"
            />
            <button type="submit" className="orbis-mini-btn" disabled={savingName}>
              Save
            </button>
            <button
              type="button"
              className="orbis-mini-btn orbis-mini-btn--ghost"
              onClick={() => {
                setEditingName(false);
                setNameError(null);
                setNameInput(identity.name);
              }}
            >
              Cancel
            </button>
          </form>
        ) : (
          <div className="orbis-identity-pill">
            <span className="orbis-identity-label">You:</span>
            <span className="orbis-identity-name" style={{ color: identity.color }}>
              {identity.name}
            </span>
            <button
              type="button"
              className="orbis-edit-name-btn"
              onClick={() => {
                setNameInput(identity.name);
                setNameError(null);
                setEditingName(true);
              }}
              title="Change display name"
              aria-label="Change display name"
            >
              ✎
            </button>
          </div>
        )}

        <div className="orbis-conn-status" title={statusLabel}>
          <span
            className={`orbis-conn-dot orbis-conn-dot--${connectionStatus}`}
            aria-hidden="true"
          />
          <span className="orbis-conn-text">{statusLabel}</span>
        </div>
      </div>

      {nameError && <div className="orbis-chat-inline-error">{nameError}</div>}

      {mutedEntries.length > 0 && (
        <div className="orbis-muted-bar">
          <span>
            {mutedEntries.length} muted {mutedEntries.length === 1 ? 'user' : 'users'}
          </span>
          <button
            type="button"
            className="orbis-muted-toggle-btn"
            onClick={() => setShowMutedDrawer((v) => !v)}
          >
            {showMutedDrawer ? 'Hide' : 'Manage'}
          </button>
        </div>
      )}

      {showMutedDrawer && mutedEntries.length > 0 && (
        <div className="orbis-muted-drawer">
          {mutedEntries.map(([uid, uname]) => (
            <div key={uid} className="orbis-muted-item">
              <span>{uname}</span>
              <button
                type="button"
                className="orbis-mini-btn orbis-mini-btn--ghost"
                onClick={() => chatStore.unmuteUser(uid)}
              >
                Unmute
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Message List */}
      <div className="orbis-chat-scroll-wrap">
        <div
          ref={scrollRef}
          className="orbis-chat-messages"
          onScroll={handleScroll}
          role="log"
          aria-live="polite"
          aria-label={`${country.name} live chat messages`}
        >
          {historyLoading && visibleMessages.length === 0 && <ChatSkeleton />}

          {!historyLoading && visibleMessages.length === 0 && (
            <div className="orbis-chat-empty">
              <p>No one has said anything in {country.name} yet. Be the first.</p>
            </div>
          )}

          {visibleMessages.map((msg, idx) => {
            if (msg.kind === 'system') {
              return (
                <div key={msg.id} className="orbis-chat-system-msg">
                  <span>{msg.text}</span>
                </div>
              );
            }

            const prev = idx > 0 ? visibleMessages[idx - 1] : null;
            const isGrouped =
              Boolean(prev) &&
              prev!.kind === 'user' &&
              prev!.userId === msg.userId &&
              msg.createdAt - prev!.createdAt <= GROUP_WINDOW_MS;

            const isOwn =
              msg.userId === identity.userId || msg.userId === identity.clientId;
            const isReported = Boolean(reportedIds[msg.id]);

            return (
              <div
                key={msg.clientTempId || msg.id}
                className={`orbis-chat-row ${isOwn ? 'orbis-chat-row--own' : 'orbis-chat-row--other'} ${
                  isGrouped ? 'orbis-chat-row--grouped' : ''
                }`}
              >
                {!isGrouped && (
                  <div className="orbis-chat-msg-meta">
                    <span
                      className="orbis-chat-sender"
                      style={{ color: isOwn ? '#bae6fd' : msg.userColor }}
                    >
                      {isOwn ? `${identity.name} (you)` : msg.userName}
                    </span>
                    <span className="orbis-chat-time">
                      {formatRelativeTime(msg.createdAt, nowMs)}
                    </span>
                  </div>
                )}

                <div
                  className={`orbis-chat-bubble ${
                    isOwn ? 'orbis-chat-bubble--own' : 'orbis-chat-bubble--other'
                  } ${msg.status === 'sending' ? 'orbis-chat-bubble--sending' : ''} ${
                    msg.status === 'failed' ? 'orbis-chat-bubble--failed' : ''
                  }`}
                >
                  <p className="orbis-chat-text">{msg.text}</p>

                  {msg.status === 'sending' && (
                    <span className="orbis-msg-status-note">Sending...</span>
                  )}

                  {msg.status === 'failed' && (
                    <div className="orbis-msg-failed-bar">
                      <span>{msg.errorMessage || 'Failed to send'}</span>
                      {msg.clientTempId && (
                        <div className="orbis-msg-failed-actions">
                          <button
                            type="button"
                            className="orbis-msg-action-btn"
                            onClick={() => void chatStore.retryMessage(msg.clientTempId!)}
                          >
                            Retry
                          </button>
                          <button
                            type="button"
                            className="orbis-msg-action-btn"
                            onClick={() => chatStore.dismissFailedMessage(msg.clientTempId!)}
                          >
                            Dismiss
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {!isOwn && msg.status === 'sent' && (
                  <div className="orbis-chat-msg-actions">
                    <button
                      type="button"
                      className="orbis-msg-action-link"
                      disabled={isReported}
                      onClick={() => void chatStore.reportMessage(msg.id)}
                    >
                      {isReported ? 'Reported' : 'Report'}
                    </button>
                    <button
                      type="button"
                      className="orbis-msg-action-link"
                      onClick={() => chatStore.muteUser(msg.userId, msg.userName)}
                    >
                      Mute user
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {showNewMsgPill && (
          <button
            type="button"
            className="orbis-new-messages-pill"
            onClick={scrollToBottom}
          >
            New messages ↓
          </button>
        )}
      </div>

      {/* Notice / Rate-limit banner */}
      {notice && (
        <div className="orbis-chat-notice" role="status">
          <span>{notice}</span>
          <button
            type="button"
            className="orbis-chat-notice-close"
            onClick={() => chatStore.clearNotice()}
            aria-label="Dismiss notice"
          >
            ×
          </button>
        </div>
      )}

      {/* Composer */}
      <form
        className="orbis-chat-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void handleSubmit();
        }}
      >
        <div className="orbis-chat-input-wrap">
          <textarea
            ref={textareaRef}
            className="orbis-chat-textarea"
            rows={1}
            maxLength={MAX_CHARS}
            value={draft}
            disabled={isDisconnected}
            placeholder={
              isDisconnected
                ? 'Reconnecting to chat...'
                : `Message ${country.name}...`
            }
            onChange={(e) => {
              setDraft(e.target.value);
              adjustTextareaHeight(e.target);
            }}
            onKeyDown={handleTextareaKeyDown}
            aria-label={`Message ${country.name} chat`}
          />
          <button
            type="submit"
            className="orbis-chat-send-btn"
            disabled={isDisconnected || draft.trim().length === 0 || draft.length > MAX_CHARS}
            aria-label="Send message"
          >
            Send
          </button>
        </div>
        <div className="orbis-chat-composer-meta">
          <span className="orbis-composer-hint">Enter to send · Shift+Enter for newline</span>
          {showCharCounter && (
            <span
              className={`orbis-char-counter ${
                remainingChars <= 20 ? 'orbis-char-counter--warn' : ''
              }`}
            >
              {draft.length}/{MAX_CHARS}
            </span>
          )}
        </div>
      </form>
    </div>
  ) : null;

  if (variant === 'mobile-tab') {
    return <div className="orbis-chat-mobile-body">{chatBody}</div>;
  }

  return (
    <>
      {/* Full left glass panel */}
      <aside
        className={`orbis-chat-panel ${isOpen && !collapsed ? 'orbis-chat-panel--open' : ''}`}
        aria-hidden={!isOpen || collapsed}
        aria-label={country ? `${country.name} live chat` : 'Country live chat'}
      >
        {chatBody}
      </aside>

      {/* Collapsed slim edge tab */}
      {isOpen && collapsed && (
        <button
          type="button"
          className="orbis-chat-collapsed-tab"
          onClick={onToggleCollapse}
          aria-label={`Expand ${country?.name ?? ''} chat${unreadCount > 0 ? `, ${unreadCount} unread` : ''}`}
          title="Expand chat"
        >
          <span className="orbis-collapsed-tab-arrow" aria-hidden="true">
            »
          </span>
          <span className="orbis-collapsed-tab-label">Chat</span>
          {unreadCount > 0 && (
            <span className="orbis-unread-badge">{unreadCount > 99 ? '99+' : unreadCount}</span>
          )}
          <span className="orbis-collapsed-tab-online" title={`${presenceCount} online`}>
            <span className="orbis-presence-dot" aria-hidden="true" />
            {presenceCount}
          </span>
        </button>
      )}
    </>
  );
}
