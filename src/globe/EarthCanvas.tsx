import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { Canvas } from '@react-three/fiber';
import * as THREE from 'three';
import { clampPitch, DotMatrixEarth, type GlobeMotionState } from './DotMatrixEarth';
import type { DotMatrixEarthConfig, GlobeHandle } from './types';

export interface EarthCanvasProps {
  config?: DotMatrixEarthConfig;
  className?: string;
  /** Optional React Three Fiber children rendered inside the rotating Earth group */
  children?: ReactNode;
}

const ARROW_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * Full-bleed responsive R3F container managing pointer-capture dragging with inertia
 * and smooth arrow-key rotation without React re-renders during animation frames.
 */
export const EarthCanvas = forwardRef<GlobeHandle, EarthCanvasProps>(function EarthCanvas(
  { config, className, children },
  ref
) {
  const dragSensitivity = config?.dragSensitivity ?? 0.0055;
  const initialLon = config?.initialLon ?? -78;
  const initialLat = config?.initialLat ?? 12;

  const containerRef = useRef<HTMLDivElement>(null);
  const pointerTrackerRef = useRef<{
    pointerId: number | null;
    lastX: number;
    lastY: number;
    lastMoveTime: number;
  }>({
    pointerId: null,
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
    targetYaw: null,
    targetPitch: null,
    activeKeys: {
      left: false,
      right: false,
      up: false,
      down: false,
    },
  });

  // Focus globe on initial mount so keyboard arrow controls are immediately available
  useEffect(() => {
    containerRef.current?.focus({ preventScroll: true });
  }, []);

  // Keyboard navigation: handles ArrowLeft/Right/Up/Down smoothly and prevents page scroll
  useEffect(() => {
    const clearKeys = () => {
      motionRef.current.activeKeys.left = false;
      motionRef.current.activeKeys.right = false;
      motionRef.current.activeKeys.up = false;
      motionRef.current.activeKeys.down = false;
    };

    const shouldHandleEvent = (e: KeyboardEvent): boolean => {
      if (!ARROW_KEYS.has(e.key)) return false;
      if (isEditableElement(e.target)) return false;

      const container = containerRef.current;
      if (!container) return false;

      const active = document.activeElement;
      const isGlobeFocused = container === active || container.contains(active);
      const isNeutralFocus = active === null || active === document.body || active === document.documentElement;
      return isGlobeFocused || isNeutralFocus;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!shouldHandleEvent(e)) return;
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
  }, []);

  const handlePointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.style.cursor = 'grabbing';

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if synthetic/unsupported pointer event cannot be captured
    }

    const now = performance.now();
    pointerTrackerRef.current = {
      pointerId: e.pointerId,
      lastX: e.clientX,
      lastY: e.clientY,
      lastMoveTime: now,
    };

    const state = motionRef.current;
    state.isDragging = true;
    state.targetYaw = null;
    state.targetPitch = null;
    state.velYaw = 0;
    state.velPitch = 0;
    state.lastInteractionMs = now;
  }, []);

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const tracker = pointerTrackerRef.current;
      const state = motionRef.current;
      if (!state.isDragging || tracker.pointerId !== e.pointerId) return;

      const now = performance.now();
      const dx = e.clientX - tracker.lastX;
      const dy = e.clientY - tracker.lastY;
      const dt = Math.max(0.004, (now - tracker.lastMoveTime) / 1000);

      tracker.lastX = e.clientX;
      tracker.lastY = e.clientY;
      tracker.lastMoveTime = now;

      const deltaYaw = dx * dragSensitivity;
      const deltaPitch = dy * dragSensitivity;

      state.yaw += deltaYaw;
      state.pitch = clampPitch(state.pitch + deltaPitch);
      state.lastInteractionMs = now;

      // Smoothed instantaneous velocity (rad/s) for natural release inertia
      const instVelYaw = THREE.MathUtils.clamp(deltaYaw / dt, -9, 9);
      const instVelPitch = THREE.MathUtils.clamp(deltaPitch / dt, -9, 9);
      state.velYaw = THREE.MathUtils.lerp(state.velYaw, instVelYaw, 0.55);
      state.velPitch = THREE.MathUtils.lerp(state.velPitch, instVelPitch, 0.55);
    },
    [dragSensitivity]
  );

  const finishPointerDrag = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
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
    e.currentTarget.style.cursor = 'grab';

    // If pointer stopped moving before release, suppress residual inertia fling
    if (now - tracker.lastMoveTime > 75) {
      state.velYaw = 0;
      state.velPitch = 0;
    }
  }, []);

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      role="application"
      aria-label="Interactive 3D Dot-Matrix Earth. Drag with mouse or touch, or use arrow keys to rotate."
      className={className}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPointerDrag}
      onPointerCancel={finishPointerDrag}
      onLostPointerCapture={finishPointerDrag}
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
        <DotMatrixEarth ref={ref} config={config} motionRef={motionRef}>
          {children}
        </DotMatrixEarth>
      </Canvas>
    </div>
  );
});
