import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { CountryWorkspace } from './components/CountryWorkspace';
import { EarthCanvas, type CountryRecord, type GlobeHandle } from './globe';
import {
  computeGlobeLayoutMetrics,
  getLayoutMode,
  shouldAutoCollapseChat,
  type GlobeLayoutMetrics,
  type LayoutMode,
  type MobileSheetSnap,
  type MobileSheetTab,
} from './layout/layoutManager';

function readViewport() {
  if (typeof window === 'undefined') return { width: 1280, height: 720 };
  return { width: window.innerWidth, height: window.innerHeight };
}

export function App() {
  const globeRef = useRef<GlobeHandle>(null);
  const [selectedCountry, setSelectedCountry] = useState<CountryRecord | null>(null);

  const [viewport, setViewport] = useState(readViewport);
  const [chatCollapsed, setChatCollapsed] = useState(() =>
    shouldAutoCollapseChat(readViewport().width)
  );
  const [mobileTab, setMobileTab] = useState<MobileSheetTab>('info');
  const [mobileSnap, setMobileSnap] = useState<MobileSheetSnap>('half');
  const mobileDragHeightRef = useRef<number | null>(null);
  const prevModeRef = useRef<LayoutMode>(getLayoutMode(viewport.width));

  useEffect(() => {
    const handleResize = () => {
      const next = readViewport();
      setViewport(next);

      const nextMode = getLayoutMode(next.width);
      const prevMode = prevModeRef.current;
      if (nextMode !== prevMode) {
        prevModeRef.current = nextMode;
        if (nextMode === 'compact-desktop') {
          setChatCollapsed(true);
        } else if (nextMode === 'wide-desktop') {
          setChatCollapsed(false);
        }
      }
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const currentMetrics = computeGlobeLayoutMetrics({
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    hasSelectedCountry: selectedCountry !== null,
    chatCollapsed,
    mobileSnap,
    mobileDragHeightPx: mobileDragHeightRef.current,
  });

  const layoutMetricsRef = useRef<GlobeLayoutMetrics>(currentMetrics);
  layoutMetricsRef.current = currentMetrics;

  const getFocusedLayoutMetrics = useCallback(
    () =>
      computeGlobeLayoutMetrics({
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        hasSelectedCountry: true,
        chatCollapsed,
        mobileSnap,
        mobileDragHeightPx: mobileDragHeightRef.current,
      }),
    [viewport.width, viewport.height, chatCollapsed, mobileSnap]
  );

  const handleMobileDragHeightChange = useCallback(
    (heightPx: number | null) => {
      mobileDragHeightRef.current = heightPx;
      layoutMetricsRef.current = computeGlobeLayoutMetrics({
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        hasSelectedCountry: selectedCountry !== null,
        chatCollapsed,
        mobileSnap,
        mobileDragHeightPx: heightPx,
      });
    },
    [viewport.width, viewport.height, selectedCountry, chatCollapsed, mobileSnap]
  );

  const handleCountrySelect = useCallback((country: CountryRecord) => {
    setSelectedCountry(country);
  }, []);

  const handleBackToGlobe = useCallback(() => {
    setSelectedCountry(null);
  }, []);

  const handleToggleChatCollapse = useCallback(() => {
    setChatCollapsed((prev) => !prev);
  }, []);

  const rootStyle = {
    '--orbis-left-occupied': `${currentMetrics.leftOccupiedPx}px`,
  } as CSSProperties;

  return (
    <main className="orbis-root" style={rootStyle}>
      <EarthCanvas
        ref={globeRef}
        selectedCountry={selectedCountry}
        layoutMetricsRef={layoutMetricsRef}
        getFocusedLayoutMetrics={getFocusedLayoutMetrics}
        onCountrySelect={handleCountrySelect}
        onClearSelection={handleBackToGlobe}
      />

      {selectedCountry && (
        <button
          type="button"
          className="orbis-floating-back-btn"
          onClick={handleBackToGlobe}
          aria-label="Back to full globe view"
        >
          ← Back to globe <span className="orbis-esc-hint">Esc</span>
        </button>
      )}

      <CountryWorkspace
        country={selectedCountry}
        isMobile={currentMetrics.isMobile}
        viewportHeight={viewport.height}
        chatCollapsed={chatCollapsed}
        onToggleChatCollapse={handleToggleChatCollapse}
        mobileTab={mobileTab}
        onMobileTabChange={setMobileTab}
        mobileSnap={mobileSnap}
        onMobileSnapChange={setMobileSnap}
        onMobileDragHeightChange={handleMobileDragHeightChange}
        onClose={handleBackToGlobe}
      />
    </main>
  );
}

export default App;
