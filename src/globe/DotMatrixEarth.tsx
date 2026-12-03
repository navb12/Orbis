import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { latLonToVector3 } from './coordinates';
import {
  createAtmosphereMaterial,
  createEarthDotMatrixMaterial,
  createOrbitalGuidesMaterial,
} from './dotMatrixShader';
import { buildEarthDotMatrixGeometry, buildOrbitalGuidesGeometry } from './earthGeometry';
import type { DotMatrixEarthConfig, GlobeCoordinates, GlobeHandle } from './types';

export interface GlobeMotionState {
  yaw: number;
  pitch: number;
  velYaw: number;
  velPitch: number;
  isDragging: boolean;
  lastInteractionMs: number;
  autoBlend: number;
  targetYaw: number | null;
  targetPitch: number | null;
  activeKeys: {
    left: boolean;
    right: boolean;
    up: boolean;
    down: boolean;
  };
}

interface DotMatrixEarthProps {
  config?: DotMatrixEarthConfig;
  motionRef: MutableRefObject<GlobeMotionState>;
  /** Optional slot for future news markers or geographical overlays mounted in Earth space */
  children?: ReactNode;
}

const MAX_PITCH = THREE.MathUtils.degToRad(79);
const CAMERA_FOV_DEG = 38;

export function clampPitch(pitch: number): number {
  return Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch));
}

function normalizeAngle(angle: number): number {
  const twoPi = Math.PI * 2;
  return ((((angle + Math.PI) % twoPi) + twoPi) % twoPi) - Math.PI;
}

/**
 * 3D Dot-Matrix Earth mesh assembly:
 * - Dark inner occluder sphere (prevents far-side particle clutter)
 * - Geographic dot-matrix particle shell (BufferGeometry + custom LED shader)
 * - Faint orbital telemetry arcs & polar trace
 * - Delicate electric-blue Fresnel atmospheric glow
 */
export const DotMatrixEarth = forwardRef<GlobeHandle, DotMatrixEarthProps>(function DotMatrixEarth(
  { config, motionRef, children },
  ref
) {
  const radius = config?.radius ?? 1;
  const latitudeRows = config?.latitudeRows ?? 148;
  const maxLongitudeCols = config?.maxLongitudeCols ?? 296;
  const autoRotateSpeed = config?.autoRotateSpeed ?? 0.055;
  const keyboardRotateSpeed = config?.keyboardRotateSpeed ?? 1.35;
  const inertiaDamping = config?.inertiaDamping ?? 4.8;
  const initialLon = config?.initialLon ?? -78;
  const initialLat = config?.initialLat ?? 12;

  const earthGroupRef = useRef<THREE.Group>(null);
  const guidesGroupRef = useRef<THREE.Group>(null);

  const { camera, size, gl } = useThree();

  // Build Three.js resources once and dispose cleanly on unmount
  const dotGeometry = useMemo(
    () =>
      buildEarthDotMatrixGeometry({
        radius,
        latitudeRows,
        maxLongitudeCols,
      }),
    [radius, latitudeRows, maxLongitudeCols]
  );

  const guidesGeometry = useMemo(() => buildOrbitalGuidesGeometry(radius), [radius]);
  const occluderGeometry = useMemo(() => new THREE.SphereGeometry(radius * 0.992, 64, 48), [radius]);
  const atmosphereGeometry = useMemo(() => new THREE.SphereGeometry(radius * 1.115, 64, 48), [radius]);

  const dotMaterial = useMemo(() => createEarthDotMatrixMaterial(), []);
  const guidesMaterial = useMemo(() => createOrbitalGuidesMaterial(), []);
  const atmosphereMaterial = useMemo(() => createAtmosphereMaterial(), []);
  const occluderMaterial = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#000309',
        depthWrite: true,
      }),
    []
  );

  useEffect(() => {
    return () => {
      dotGeometry.dispose();
      guidesGeometry.dispose();
      occluderGeometry.dispose();
      atmosphereGeometry.dispose();
      dotMaterial.dispose();
      guidesMaterial.dispose();
      atmosphereMaterial.dispose();
      occluderMaterial.dispose();
    };
  }, [
    dotGeometry,
    guidesGeometry,
    occluderGeometry,
    atmosphereGeometry,
    dotMaterial,
    guidesMaterial,
    atmosphereMaterial,
    occluderMaterial,
  ]);

  useImperativeHandle(
    ref,
    () => ({
      latLonToLocalPosition: (lat: number, lon: number, altitudeOffset = 0) =>
        latLonToVector3(lat, lon, radius + altitudeOffset),
      focusCoordinates: (coords: GlobeCoordinates) => {
        const state = motionRef.current;
        state.velYaw = 0;
        state.velPitch = 0;
        state.targetYaw = THREE.MathUtils.degToRad(-coords.lon);
        state.targetPitch = clampPitch(THREE.MathUtils.degToRad(coords.lat));
        state.lastInteractionMs = performance.now();
      },
      resetView: () => {
        const state = motionRef.current;
        state.velYaw = 0;
        state.velPitch = 0;
        state.targetYaw = THREE.MathUtils.degToRad(-initialLon);
        state.targetPitch = clampPitch(THREE.MathUtils.degToRad(initialLat));
        state.lastInteractionMs = performance.now();
      },
    }),
    [initialLat, initialLon, motionRef, radius]
  );

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const state = motionRef.current;
    const now = performance.now();

    // Responsive camera distance: keeps globe prominent & unclipped on desktop and portrait mobile
    const aspect = size.width / Math.max(1, size.height);
    const halfFovRad = THREE.MathUtils.degToRad(CAMERA_FOV_DEG * 0.5);
    const tanHalf = Math.tan(halfFovRad);
    const targetCamZ = Math.max(3.55, (radius * 1.28) / (tanHalf * Math.min(1, aspect * 0.98)));

    if (Math.abs(camera.position.z - targetCamZ) > 0.001) {
      camera.position.set(0, 0, targetCamZ);
      camera.lookAt(0, 0, 0);
    }

    // Keep LED dot scale proportional to the sphere's rendered pixel diameter
    const pixelRatio = gl.getPixelRatio();
    const spherePxDiameter = (2 * radius * size.height) / (2 * targetCamZ * tanHalf);
    const basePointSize = THREE.MathUtils.clamp((spherePxDiameter / latitudeRows) * 1.08, 2.3, 6.4);

    dotMaterial.uniforms.uTime.value += dt;
    dotMaterial.uniforms.uPixelRatio.value = pixelRatio;
    dotMaterial.uniforms.uBasePointSize.value = basePointSize;
    dotMaterial.uniforms.uCameraDistance.value = targetCamZ;

    guidesMaterial.uniforms.uPixelRatio.value = pixelRatio;
    guidesMaterial.uniforms.uBasePointSize.value = THREE.MathUtils.clamp(basePointSize * 0.52, 1.5, 3.4);
    guidesMaterial.uniforms.uCameraDistance.value = targetCamZ;

    // 1. Optional programmatic focus transition (for future geographical selection)
    if (state.targetYaw !== null && state.targetPitch !== null && !state.isDragging) {
      const yawDiff = normalizeAngle(state.targetYaw - state.yaw);
      const pitchDiff = state.targetPitch - state.pitch;
      const lerpAlpha = 1 - Math.exp(-5.5 * dt);
      state.yaw += yawDiff * lerpAlpha;
      state.pitch = clampPitch(state.pitch + pitchDiff * lerpAlpha);

      if (Math.abs(yawDiff) < 0.002 && Math.abs(pitchDiff) < 0.002) {
        state.yaw = state.targetYaw;
        state.pitch = state.targetPitch;
        state.targetYaw = null;
        state.targetPitch = null;
      }
    }

    // 2. Smooth keyboard rotation when arrow keys are held
    const keyX = (state.activeKeys.right ? 1 : 0) - (state.activeKeys.left ? 1 : 0);
    const keyY = (state.activeKeys.down ? 1 : 0) - (state.activeKeys.up ? 1 : 0);
    const hasKeyboardInput = keyX !== 0 || keyY !== 0;

    if (hasKeyboardInput && !state.isDragging) {
      state.targetYaw = null;
      state.targetPitch = null;
      state.lastInteractionMs = now;

      // Normalize diagonal speed so holding two keys feels consistent
      const mag = Math.hypot(keyX, keyY) || 1;
      const targetVelYaw = (keyX / mag) * keyboardRotateSpeed;
      const targetVelPitch = (keyY / mag) * keyboardRotateSpeed;

      const accelAlpha = 1 - Math.exp(-12 * dt);
      state.velYaw = THREE.MathUtils.lerp(state.velYaw, targetVelYaw, accelAlpha);
      state.velPitch = THREE.MathUtils.lerp(state.velPitch, targetVelPitch, accelAlpha);
    }

    // 3. Apply rotational velocity & smooth inertial deceleration when not dragging
    if (!state.isDragging) {
      if (Math.abs(state.velYaw) > 0.0001 || Math.abs(state.velPitch) > 0.0001) {
        state.yaw += state.velYaw * dt;
        const nextPitch = clampPitch(state.pitch + state.velPitch * dt);
        // Zero vertical inertia smoothly if clamped at polar limits
        if (Math.abs(nextPitch - state.pitch) < 1e-6 && Math.abs(state.velPitch) > 0) {
          state.velPitch = 0;
        }
        state.pitch = nextPitch;

        if (!hasKeyboardInput) {
          const decay = Math.exp(-inertiaDamping * dt);
          state.velYaw *= decay;
          state.velPitch *= decay;
          if (Math.abs(state.velYaw) < 0.0008) state.velYaw = 0;
          if (Math.abs(state.velPitch) < 0.0008) state.velPitch = 0;
        }
      }

      // 4. Slow automatic rotation resumes smoothly after interaction & inertia settle
      const isSettled =
        !hasKeyboardInput &&
        state.targetYaw === null &&
        Math.hypot(state.velYaw, state.velPitch) < 0.035 &&
        now - state.lastInteractionMs > 1100;

      const targetAuto = isSettled ? 1 : 0;
      const blendRate = isSettled ? 0.8 : 6.0;
      state.autoBlend = THREE.MathUtils.lerp(state.autoBlend, targetAuto, 1 - Math.exp(-blendRate * dt));

      if (state.autoBlend > 0.001) {
        state.yaw += autoRotateSpeed * state.autoBlend * dt;
      }
    } else {
      state.autoBlend = 0;
    }

    // Apply rotation directly to the Three.js Earth group (zero React re-renders)
    if (earthGroupRef.current) {
      earthGroupRef.current.rotation.order = 'XYZ';
      earthGroupRef.current.rotation.x = state.pitch;
      earthGroupRef.current.rotation.y = state.yaw;
    }

    // Subtle counter-drift on outer telemetry rings for depth
    if (guidesGroupRef.current) {
      guidesGroupRef.current.rotation.x = state.pitch * 0.45;
      guidesGroupRef.current.rotation.y = state.yaw * 0.25;
    }
  });

  return (
    <group>
      {/* Delicate outer Fresnel atmospheric glow (stationary relative to camera) */}
      <mesh geometry={atmosphereGeometry} material={atmosphereMaterial} renderOrder={0} />

      {/* Outer orbital trace rings & polar axis */}
      <group ref={guidesGroupRef}>
        <points geometry={guidesGeometry} material={guidesMaterial} renderOrder={1} />
      </group>

      {/* Main rotating Earth group — future news markers mount cleanly as children here */}
      <group ref={earthGroupRef}>
        <mesh geometry={occluderGeometry} material={occluderMaterial} renderOrder={2} />
        <points geometry={dotGeometry} material={dotMaterial} renderOrder={3} />
        {children}
      </group>
    </group>
  );
});
