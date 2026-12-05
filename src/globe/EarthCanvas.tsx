import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { Canvas } from '@react-three/fiber';
import * as THREE from 'three';
import { chatStore, deriveCountryRoomId } from '../chat/chatStore';
import { computeGlobeLayoutMetrics, type GlobeLayoutMetrics } from '../layout/layoutManager';
import { createCameraControllerState } from './cameraController';
import type { CountryRecord } from './countryData';
import {
  clampPitch,
  DotMatrixEarth,
  type DotMatrixEarthInternalControls,
  type GlobeMotionState,
} from './DotMatrixEarth';
import type { DotMatrixEarthConfig, GlobeHandle } from './types';

export interface EarthCanvasProps {
  config?: DotMatrixEarthConfig;
  className?: string;
  selectedCountry?: CountryRecord | null;
  layoutMetricsRef?: MutableRefObject<GlobeLayoutMetrics>;
  getFocusedLayoutMetrics?: () => GlobeLayoutMetrics;
  onCountrySelect?: (country: CountryRecord) => void;
  onClearSelection?: () => void;
  /** Optional React Three Fiber children rendered inside the rotating Earth group */
  children?: ReactNode;
}

const ARROW_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
const CLICK_MAX_DISTANCE_PX = 5;
const CLICK_MAX_DURATION_MS = 300;
const DRAG_ENGAGE_THRESHOLD_PX = 3;

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * Full-bleed responsive R3F container managing pointer-capture dragging with inertia,
 * arrow-key rotation, country raycast hover/click detection, smooth spherical zoom,
 * and floating pin/hover labels without React re-renders during animation frames.
 */
export const EarthCanvas = forwardRef<GlobeHandle, EarthCanvasProps>(function EarthCanvas(
  {
    config,
    className,
    selectedCountry = null,
    layoutMetricsRef,
    getFocusedLayoutMetrics,
    onCountrySelect,
    onClearSelection,
    children,
  },
  ref
) {
  const dragSensitivity = config?.dragSensitivity ?? 0.0055;
  const initialLon = config?.initialLon ?? -78;
  const initialLat = config?.initialLat ?? 12;

  const containerRef = useRef<HTMLDivElement>(null);
  const hoverTooltipRef = useRef<HTMLDivElement>(null);
  const pinLabelRef = useRef<HTMLDivElement>(null);
  const pinPresenceRef = useRef<HTMLSpanElement>(null);
  const internalControlsRef = useRef<DotMatrixEarthInternalControls | null>(null);
  const globeHandleRef = useRef<GlobeHandle | null>(null);
  const oceanHintTimerRef = useRef<number | null>(null);

  const [isZooming, setIsZooming] = useState(false);
  const [pinDropKey, setPinDropKey] = useState(0);
  const [oceanHintPos, setOceanHintPos] = useState<{ x: number; y: number } | null>(null);

  const pointerTrackerRef = useRef<{
    pointerId: number | null;
    downX: number;
    downY: number;
    downTime: number;
    maxTravelSq: number;
    dragEngaged: boolean;
    lastX: number;
    lastY: number;
    lastMoveTime: number;
  }>({
    pointerId: null,
    downX: 0,
    downY: 0,
    downTime: 0,
    maxTravelSq: 0,
    dragEngaged: false,
    lastX: 0,
    lastY: 0,
    lastMoveTime: 0,
  });

  const motionRef = useRef<GlobeMotionState>({
    yaw: THREE.MathUtils.degToRad(-initialLon),
    pitch: clampPitch(THREE.MathUtils.degToRad(initialLat)),
    velYaw: 0,
    velPitch: 0,
    isDragging: false,
    lastInteractionMs: 0,
    autoBlend: 1,
    activeKeys: {
      left: false,
      right: false,
      up: false,
      down: false,
    },
    isCountryFocused: false,
    cameraCtrl: createCameraControllerState(3.55),
    layoutMetrics:
      layoutMetricsRef?.current ??
      computeGlobeLayoutMetrics({
        viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1280,
        viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 720,
        hasSelectedCountry: Boolean(selectedCountry),
        chatCollapsed: false,
        mobileSnap: 'half',
      }),
    getFocusedLayoutMetrics,
  });

  // Keep motionRef synced with the external layoutMetricsRef without triggering R3F re-renders
  if (layoutMetricsRef) {
    motionRef.current.layoutMetrics = layoutMetricsRef.current;
  }
  motionRef.current.getFocusedLayoutMetrics = getFocusedLayoutMetrics;

  // Update the pin's live online count directly in the DOM so chat presence updates stay 60fps
  useEffect(() => {
    const span = pinPresenceRef.current;
    if (!span) return;
    const targetRoomId = selectedCountry
      ? deriveCountryRoomId(selectedCountry.isoNumeric, selectedCountry.name, selectedCountry.id)
      : null;

    return chatStore.subscribePresence((roomId, count) => {
      if (!targetRoomId || roomId !== targetRoomId || count <= 0) {
        span.textContent = '';
      } else {
        span.textContent = ` · ${count} online`;
      }
    });
  }, [selectedCountry]);

  const handleBackToGlobe = useCallback(() => {
    setIsZooming(false);
    internalControlsRef.current?.resetToGlobe();
    onClearSelection?.();
  }, [onClearSelection]);

  useImperativeHandle(
    ref,
    () => ({
      latLonToLocalPosition: (lat, lon, altitudeOffset) =>
        globeHandleRef.current!.latLonToLocalPosition(lat, lon, altitudeOffset),
      focusCoordinates: (coords) => globeHandleRef.current?.focusCoordinates(coords),
      focusCountry: (country) => {
        setIsZooming(true);
        internalControlsRef.current?.focusCountry(country, () => {
          setIsZooming(false);
          setPinDropKey((k) => k + 1);
        });
      },
      resetView: handleBackToGlobe,
    }),
    [handleBackToGlobe]
  );

  // Sync external clear of selectedCountry (e.g., panel close button)
  const prevSelectedRef = useRef<CountryRecord | null>(selectedCountry);
  useEffect(() => {
    const prev = prevSelectedRef.current;
    prevSelectedRef.current = selectedCountry;
    if (prev && !selectedCountry) {
      setIsZooming(false);
      internalControlsRef.current?.resetToGlobe();
    }
  }, [selectedCountry]);

  // Focus globe on initial mount so keyboard controls work immediately
  useEffect(() => {
    containerRef.current?.focus({ preventScroll: true });
    return () => {
      if (oceanHintTimerRef.current !== null) {
        window.clearTimeout(oceanHintTimerRef.current);
      }
    };
  }, []);

  // Keyboard navigation: Arrow keys rotate; Escape exits focused country view
  useEffect(() => {
    const clearKeys = () => {
      motionRef.current.activeKeys.left = false;
      motionRef.current.activeKeys.right = false;
      motionRef.current.activeKeys.up = false;
      motionRef.current.activeKeys.down = false;
    };

    const shouldHandleArrowEvent = (e: KeyboardEvent): boolean => {
      if (!ARROW_KEYS.has(e.key)) return false;
      if (isEditableElement(e.target)) return false;

      const container = containerRef.current;
      if (!container) return false;

      const active = document.activeElement;
      const isGlobeFocused = container === active || container.contains(active);
      const isNeutralFocus =
        active === null || active === document.body || active === document.documentElement;
      return isGlobeFocused || isNeutralFocus;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && selectedCountry) {
        e.preventDefault();
        handleBackToGlobe();
        return;
      }

      if (!shouldHandleArrowEvent(e)) return;
      e.preventDefault();

      const keys = motionRef.current.activeKeys;
      if (e.key === 'ArrowLeft') keys.left = true;
      else if (e.key === 'ArrowRight') keys.right = true;
      else if (e.key === 'ArrowUp') keys.up = true;
      else if (e.key === 'ArrowDown') keys.down = true;
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (!ARROW_KEYS.has(e.key)) return;
      const keys = motionRef.current.activeKeys;
      if (e.key === 'ArrowLeft') keys.left = false;
      else if (e.key === 'ArrowRight') keys.right = false;
      else if (e.key === 'ArrowUp') keys.up = false;
      else if (e.key === 'ArrowDown') keys.down = false;
    };

    window.addEventListener('keydown', handleKeyDown, { passive: false });
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', clearKeys);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', clearKeys);
      clearKeys();
    };
  }, [handleBackToGlobe, selectedCountry]);

  const hideHoverTooltip = useCallback(() => {
    internalControlsRef.current?.setHoveredCountryIndex(0);
    if (hoverTooltipRef.current) {
      hoverTooltipRef.current.style.opacity = '0';
    }
    if (containerRef.current && !motionRef.current.isDragging) {
      containerRef.current.style.cursor = 'grab';
    }
  }, []);

  const updateHoverAtPointer = useCallback((clientX: number, clientY: number) => {
    const controls = internalControlsRef.current;
    const container = containerRef.current;
    const tooltip = hoverTooltipRef.current;
    if (!controls || !container || !tooltip) return;

    const pick = controls.pickAtClientPoint(clientX, clientY);
    if (pick.country) {
      controls.setHoveredCountryIndex(pick.country.index);
      container.style.cursor = 'pointer';

      const rect = container.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      tooltip.textContent = pick.country.name;
      tooltip.style.transform = `translate3d(${(x + 14).toFixed(1)}px, ${(y - 12).toFixed(1)}px, 0)`;
      tooltip.style.opacity = '1';
    } else {
      controls.setHoveredCountryIndex(0);
      container.style.cursor = 'grab';
      tooltip.style.opacity = '0';
    }
  }, []);

  const showOceanHint = useCallback((clientX: number, clientY: number) => {
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    setOceanHintPos({
      x: clientX - rect.left,
      y: clientY - rect.top,
    });
    if (oceanHintTimerRef.current !== null) {
      window.clearTimeout(oceanHintTimerRef.current);
    }
    oceanHintTimerRef.current = window.setTimeout(() => {
      setOceanHintPos(null);
      oceanHintTimerRef.current = null;
    }, 1350);
  }, []);

  const handlePointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if synthetic/unsupported pointer event cannot be captured
    }

    const now = performance.now();
    pointerTrackerRef.current = {
      pointerId: e.pointerId,
      downX: e.clientX,
      downY: e.clientY,
      downTime: now,
      maxTravelSq: 0,
      dragEngaged: false,
      lastX: e.clientX,
      lastY: e.clientY,
      lastMoveTime: now,
    };

    const state = motionRef.current;
    state.isDragging = true;
    state.velYaw = 0;
    state.velPitch = 0;
    state.lastInteractionMs = now;
  }, []);

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const tracker = pointerTrackerRef.current;
      const state = motionRef.current;

      // Hover path (when not dragging with mouse)
      if (!state.isDragging) {
        if (e.pointerType !== 'touch') {
          updateHoverAtPointer(e.clientX, e.clientY);
        }
        return;
      }

      if (tracker.pointerId !== e.pointerId) return;

      const totalDx = e.clientX - tracker.downX;
      const totalDy = e.clientY - tracker.downY;
      const distSq = totalDx * totalDx + totalDy * totalDy;
      if (distSq > tracker.maxTravelSq) {
        tracker.maxTravelSq = distSq;
      }

      // Hold a small 3px deadzone before engaging drag so crisp clicks don't jitter
      if (!tracker.dragEngaged) {
        if (tracker.maxTravelSq <= DRAG_ENGAGE_THRESHOLD_PX * DRAG_ENGAGE_THRESHOLD_PX) {
          return;
        }
        tracker.dragEngaged = true;
        tracker.lastX = e.clientX;
        tracker.lastY = e.clientY;
        tracker.lastMoveTime = performance.now();
        state.cameraCtrl.transition.active = false;
        e.currentTarget.style.cursor = 'grabbing';
        if (hoverTooltipRef.current) {
          hoverTooltipRef.current.style.opacity = '0';
        }
      }

      const now = performance.now();
      const dx = e.clientX - tracker.lastX;
      const dy = e.clientY - tracker.lastY;
      const dt = Math.max(0.004, (now - tracker.lastMoveTime) / 1000);

      tracker.lastX = e.clientX;
      tracker.lastY = e.clientY;
      tracker.lastMoveTime = now;

      // Scale drag sensitivity smoothly when zoomed close so fine movement stays accurate
      const zoomScale = THREE.MathUtils.clamp(state.cameraCtrl.currentDistance / 3.55, 0.36, 1.0);
      const effectiveSens = dragSensitivity * zoomScale;

      const deltaYaw = dx * effectiveSens;
      const deltaPitch = dy * effectiveSens;

      state.yaw += deltaYaw;
      state.pitch = clampPitch(state.pitch + deltaPitch);
      state.lastInteractionMs = now;

      const instVelYaw = THREE.MathUtils.clamp(deltaYaw / dt, -9, 9);
      const instVelPitch = THREE.MathUtils.clamp(deltaPitch / dt, -9, 9);
      state.velYaw = THREE.MathUtils.lerp(state.velYaw, instVelYaw, 0.55);
      state.velPitch = THREE.MathUtils.lerp(state.velPitch, instVelPitch, 0.55);
    },
    [dragSensitivity, updateHoverAtPointer]
  );

  const finishPointerDrag = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>, allowClick: boolean) => {
      const tracker = pointerTrackerRef.current;
      if (tracker.pointerId !== e.pointerId) return;

      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Safe no-op if pointer capture was already released
      }

      const now = performance.now();
      const state = motionRef.current;
      state.isDragging = false;
      state.lastInteractionMs = now;
      tracker.pointerId = null;

      const pressDuration = now - tracker.downTime;
      const isClick =
        allowClick &&
        tracker.maxTravelSq <= CLICK_MAX_DISTANCE_PX * CLICK_MAX_DISTANCE_PX &&
        pressDuration <= CLICK_MAX_DURATION_MS;

      if (isClick) {
        state.velYaw = 0;
        state.velPitch = 0;

        const pick = internalControlsRef.current?.pickAtClientPoint(e.clientX, e.clientY);
        if (pick?.country) {
          setOceanHintPos(null);
          setIsZooming(true);
          onCountrySelect?.(pick.country);
          internalControlsRef.current?.focusCountry(pick.country, () => {
            setIsZooming(false);
            setPinDropKey((k) => k + 1);
          });
        } else if (pick?.hitGlobe) {
          showOceanHint(e.clientX, e.clientY);
        }
      } else if (now - tracker.lastMoveTime > 75) {
        state.velYaw = 0;
        state.velPitch = 0;
      }

      if (e.pointerType !== 'touch') {
        updateHoverAtPointer(e.clientX, e.clientY);
      } else {
        e.currentTarget.style.cursor = 'grab';
      }
    },
    [onCountrySelect, showOceanHint, updateHoverAtPointer]
  );

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      role="application"
      aria-label="Interactive 3D Dot-Matrix Earth. Drag to rotate, use arrow keys, or click any country."
      className={className}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => finishPointerDrag(e, true)}
      onPointerCancel={(e) => finishPointerDrag(e, false)}
      onLostPointerCapture={(e) => finishPointerDrag(e, false)}
      onPointerLeave={hideHoverTooltip}
      onDragStart={(e) => e.preventDefault()}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        backgroundColor: '#000000',
        touchAction: 'none',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        outline: 'none',
        cursor: 'grab',
        overflow: 'hidden',
      }}
    >
      <Canvas
        dpr={[1, 2]}
        camera={{ fov: 38, near: 0.1, far: 50, position: [0, 0, 3.55] }}
        gl={{
          antialias: true,
          alpha: false,
          powerPreference: 'high-performance',
        }}
        style={{ display: 'block', width: '100%', height: '100%' }}
      >
        <color attach="background" args={['#000000']} />
        <DotMatrixEarth
          ref={globeHandleRef}
          config={config}
          motionRef={motionRef}
          internalControlsRef={internalControlsRef}
          selectedCountry={selectedCountry}
          isZooming={isZooming}
          pinDropKey={pinDropKey}
          pinLabelRef={pinLabelRef}
        >
          {children}
        </DotMatrixEarth>
      </Canvas>

      {/* Hover country tooltip (positioned via direct DOM transform for 60fps) */}
      <div
        ref={hoverTooltipRef}
        aria-hidden="true"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          opacity: 0,
          pointerEvents: 'none',
          padding: '5px 10px',
          borderRadius: '6px',
          backgroundColor: 'rgba(6, 14, 28, 0.88)',
          border: '1px solid rgba(56, 189, 248, 0.35)',
          color: '#e0f2fe',
          fontSize: '12px',
          fontWeight: 500,
          letterSpacing: '0.02em',
          whiteSpace: 'nowrap',
          backdropFilter: 'blur(8px)',
          boxShadow: '0 4px 16px rgba(0, 0, 0, 0.55)',
          transition: 'opacity 120ms ease',
          zIndex: 15,
        }}
      />

      {/* Projected 3D pin country label (positioned directly in useFrame) */}
      <div
        ref={pinLabelRef}
        aria-hidden="true"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          opacity: 0,
          pointerEvents: 'none',
          padding: '4px 10px',
          borderRadius: '999px',
          backgroundColor: 'rgba(5, 13, 26, 0.9)',
          border: '1px solid rgba(125, 211, 252, 0.55)',
          color: '#f0f9ff',
          fontSize: '12px',
          fontWeight: 600,
          letterSpacing: '0.03em',
          whiteSpace: 'nowrap',
          boxShadow: '0 0 14px rgba(56, 189, 248, 0.35)',
          zIndex: 14,
          display: 'inline-flex',
          alignItems: 'center',
          gap: '2px',
        }}
      >
        <span>{selectedCountry?.name ?? ''}</span>
        <span
          ref={pinPresenceRef}
          style={{
            color: '#7dd3fc',
            fontWeight: 500,
          }}
        />
      </div>

      {/* Subtle ocean-click hint */}
      {oceanHintPos && (
        <div
          aria-live="polite"
          style={{
            position: 'absolute',
            left: `${oceanHintPos.x}px`,
            top: `${oceanHintPos.y - 26}px`,
            transform: 'translateX(-50%)',
            pointerEvents: 'none',
            padding: '4px 10px',
            borderRadius: '999px',
            backgroundColor: 'rgba(6, 14, 28, 0.82)',
            border: '1px solid rgba(56, 189, 248, 0.25)',
            color: 'rgba(186, 230, 253, 0.85)',
            fontSize: '11px',
            letterSpacing: '0.02em',
            whiteSpace: 'nowrap',
            zIndex: 16,
          }}
        >
          No country here
        </div>
      )}
    </div>
  );
});
