import { useEffect } from 'react';
import { chatStore, deriveCountryRoomId } from '../chat/chatStore';
import type { CountryRecord } from '../globe';
import { useCountryData } from '../hooks/useCountryData';
import type { MobileSheetSnap, MobileSheetTab } from '../layout/layoutManager';
import { ChatPanel } from './ChatPanel';
import { CountryPanel } from './CountryPanel';
import { MobileCountrySheet } from './MobileCountrySheet';

export interface CountryWorkspaceProps {
  country: CountryRecord | null;
  isMobile: boolean;
  viewportHeight: number;
  chatCollapsed: boolean;
  onToggleChatCollapse: () => void;
  mobileTab: MobileSheetTab;
  onMobileTabChange: (tab: MobileSheetTab) => void;
  mobileSnap: MobileSheetSnap;
  onMobileSnapChange: (snap: MobileSheetSnap) => void;
  onMobileDragHeightChange: (heightPx: number | null) => void;
  onClose: () => void;
}

/**
 * Hosts country info panels and live chat outside EarthCanvas so API responses,
 * relative time ticks, and streaming chat messages never re-render the 3D globe.
 */
export function CountryWorkspace({
  country,
  isMobile,
  viewportHeight,
  chatCollapsed,
  onToggleChatCollapse,
  mobileTab,
  onMobileTabChange,
  mobileSnap,
  onMobileSnapChange,
  onMobileDragHeightChange,
  onClose,
}: CountryWorkspaceProps) {
  const countryData = useCountryData(country);
  const basicsData = countryData.basics.data;

  // Join/leave country chat rooms on country selection changes
  useEffect(() => {
    if (!country) {
      chatStore.leaveRoom();
      return;
    }
    const roomId = deriveCountryRoomId(country.isoNumeric, country.name, country.id);
    chatStore.enterCountryRoom(roomId, country.name);
  }, [country]);

  // Track whether chat UI is currently visible so unread count updates accurately
  useEffect(() => {
    const visible =
      Boolean(country) &&
      (isMobile ? mobileTab === 'chat' && mobileSnap !== 'peek' : !chatCollapsed);
    chatStore.setChatVisible(visible);
  }, [country, isMobile, chatCollapsed, mobileTab, mobileSnap]);

  if (isMobile) {
    return (
      <MobileCountrySheet
        country={country}
        countryData={countryData}
        activeTab={mobileTab}
        onTabChange={onMobileTabChange}
        snap={mobileSnap}
        onSnapChange={onMobileSnapChange}
        onDragHeightChange={onMobileDragHeightChange}
        viewportHeight={viewportHeight}
        onClose={onClose}
      />
    );
  }

  return (
    <>
      <ChatPanel
        country={country}
        flagUrl={basicsData?.flagUrl}
        flagAlt={basicsData?.flagAlt}
        collapsed={chatCollapsed}
        onToggleCollapse={onToggleChatCollapse}
        variant="desktop"
      />
      <CountryPanel
        country={country}
        countryData={countryData}
        onClose={onClose}
      />
    </>
  );
}
