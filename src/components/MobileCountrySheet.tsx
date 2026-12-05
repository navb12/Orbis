import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useChatStore } from '../chat/chatStore';
import type { CountryRecord } from '../globe';
import type { UseCountryDataResult } from '../hooks/useCountryData';
import {
  getMobileSheetHeightPx,
  type MobileSheetSnap,
  type MobileSheetTab,
} from '../layout/layoutManager';
import { ChatPanel } from './ChatPanel';
import { CountryPanel } from './CountryPanel';

export interface MobileCountrySheetProps {
  country: CountryRecord | null;
  countryData: UseCountryDataResult;
  activeTab: MobileSheetTab;
  onTabChange: (tab: MobileSheetTab) => void;
  snap: MobileSheetSnap;
  onSnapChange: (snap: MobileSheetSnap) => void;
  onDragHeightChange: (heightPx: number | null) => void;
  viewportHeight: number;
  onClose: () => void;
}

export function MobileCountrySheet({
  country,
  countryData,
  activeTab,
  onTabChange,
  snap,
  onSnapChange,
  onDragHeightChange,
  viewportHeight,
  onClose,
}: MobileCountrySheetProps) {
  const presenceCount = useChatStore((s) => s.presenceCount);
  const unreadCount = useChatStore((s) => s.unreadCount);

  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const dragRef = useRef<{
    pointerId: number | null;
    startY: number;
    startHeight: number;
    moved: boolean;
  }>({
    pointerId: null,
    startY: 0,
    startHeight: 0,
    moved: false,
  });

  const isOpen = country !== null;
  const targetHeight = getMobileSheetHeightPx(snap, viewportHeight);
  const currentHeight = dragHeight ?? targetHeight;

  const peekH = getMobileSheetHeightPx('peek', viewportHeight);
  const halfH = getMobileSheetHeightPx('half', viewportHeight);
  const fullH = getMobileSheetHeightPx('full', viewportHeight);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore unsupported capture
    }
    dragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startHeight: currentHeight,
      moved: false,
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current.pointerId !== e.pointerId) return;
    const dy = dragRef.current.startY - e.clientY;
    if (Math.abs(dy) > 4) {
      dragRef.current.moved = true;
    }
    const nextH = Math.max(peekH, Math.min(fullH, dragRef.current.startHeight + dy));
    setDragHeight(nextH);
    onDragHeightChange(nextH);
  };

  const finishDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current.pointerId !== e.pointerId) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }

    const wasClick = !dragRef.current.moved;
    const finalH = dragHeight ?? currentHeight;
    dragRef.current.pointerId = null;
    setDragHeight(null);
    onDragHeightChange(null);

    if (wasClick) {
      const nextSnap: MobileSheetSnap =
        snap === 'peek' ? 'half' : snap === 'half' ? 'full' : 'peek';
      onSnapChange(nextSnap);
      return;
    }

    const candidates: Array<{ key: MobileSheetSnap; h: number }> = [
      { key: 'peek', h: peekH },
      { key: 'half', h: halfH },
      { key: 'full', h: fullH },
    ];
    candidates.sort((a, b) => Math.abs(a.h - finalH) - Math.abs(b.h - finalH));
    onSnapChange(candidates[0].key);
  };

  const basicsData = countryData.basics.data;

  return (
    <section
      className={`orbis-mobile-sheet ${isOpen ? 'orbis-mobile-sheet--open' : ''} ${
        dragHeight !== null ? 'orbis-mobile-sheet--dragging' : ''
      }`}
      style={{ height: `${currentHeight}px` }}
      aria-hidden={!isOpen}
      aria-label={country ? `${country.name} details and chat` : 'Country bottom sheet'}
    >
      {/* Drag handle */}
      <div
        className="orbis-sheet-drag-zone"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        role="slider"
        aria-label="Drag to resize bottom sheet"
        aria-valuemin={peekH}
        aria-valuemax={fullH}
        aria-valuenow={Math.round(currentHeight)}
        tabIndex={0}
      >
        <div className="orbis-sheet-handle-bar" aria-hidden="true" />
      </div>

      {country && (
        <div className="orbis-mobile-sheet-inner">
          {/* Compact header */}
          <header className="orbis-mobile-sheet-header">
            <div className="orbis-panel-title-group">
              {basicsData?.flagUrl ? (
                <img
                  src={basicsData.flagUrl}
                  alt={basicsData.flagAlt}
                  className="orbis-flag-img orbis-flag-img--sm"
                />
              ) : (
                <div className="orbis-flag-placeholder orbis-flag-placeholder--sm" aria-hidden="true" />
              )}
              <div className="orbis-mobile-title-wrap">
                <h2 className="orbis-country-title orbis-country-title--sm">
                  {basicsData?.name ?? country.name}
                </h2>
                <div className="orbis-presence-line">
                  <span className="orbis-presence-dot" aria-hidden="true" />
                  <span>
                    {presenceCount} {presenceCount === 1 ? 'person' : 'people'} here
                  </span>
                </div>
              </div>
            </div>

            <div className="orbis-mobile-header-actions">
              <div className="orbis-sheet-tabs" role="tablist" aria-label="Sheet view">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'info'}
                  className={`orbis-sheet-tab ${activeTab === 'info' ? 'orbis-sheet-tab--active' : ''}`}
                  onClick={() => {
                    onTabChange('info');
                    if (snap === 'peek') onSnapChange('half');
                  }}
                >
                  Info
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'chat'}
                  className={`orbis-sheet-tab ${activeTab === 'chat' ? 'orbis-sheet-tab--active' : ''}`}
                  onClick={() => {
                    onTabChange('chat');
                    if (snap === 'peek') onSnapChange('half');
                  }}
                >
                  Chat
                  {activeTab !== 'chat' && unreadCount > 0 && (
                    <span className="orbis-tab-unread">{unreadCount > 99 ? '99+' : unreadCount}</span>
                  )}
                </button>
              </div>

              <button
                type="button"
                className="orbis-back-btn orbis-back-btn--compact"
                onClick={onClose}
                aria-label="Back to globe"
              >
                ✕
              </button>
            </div>
          </header>

          {/* Tab content (hidden when snapped to peek) */}
          {snap !== 'peek' && (
            <div className="orbis-mobile-sheet-body">
              {activeTab === 'info' ? (
                <CountryPanel
                  country={country}
                  countryData={countryData}
                  onClose={onClose}
                  embedded
                />
              ) : (
                <ChatPanel
                  country={country}
                  flagUrl={basicsData?.flagUrl}
                  flagAlt={basicsData?.flagAlt}
                  collapsed={false}
                  onToggleCollapse={() => {}}
                  variant="mobile-tab"
                />
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
