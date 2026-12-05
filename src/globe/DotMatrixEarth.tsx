import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import {
  computeCountryZoomDistance,
  computeRestingCameraDistance,
  startCameraFocusTransition,
  startCameraResetTransition,
  stepCameraTransition,
  type CameraControllerState,
} from './cameraController';
import { latLonToVector3, vector3ToLatLon } from './coordinates';
import { findCountryAt, getCountries, type CountryRecord } from './countryData';
import {
  createAtmosphereMaterial,
  createEarthDotMatrixMaterial,
  createOrbitalGuidesMaterial,
} from './dotMatrixShader';
import { buildEarthDotMatrixGeometry, buildOrbitalGuidesGeometry } from './earthGeometry';
import { PinManager } from './PinManager';
import type { DotMatrixEarthConfig, GlobeCoordinates, GlobeHandle, GlobePickResult } from './types';
import type { GlobeLayoutMetrics } from '../layout/layoutManager';

export interface GlobeMotionState {
  yaw: number;
  pitch: number;
  velYaw: number;
  velPitch: number;
  isDragging: boolean;
  lastInteractionMs: number;
  autoBlend: number;
  activeKeys: {
    left: boolean;
    right: boolean;
    up: boolean;
    down: boolean;
  };
  /** True while a country is selected/focused (pauses auto-rotation) */
  isCountryFocused: boolean;
  cameraCtrl: CameraControllerState;
  /** Live target layout metrics (read directly in useFrame at 60fps) */
  layoutMetrics: GlobeLayoutMetrics;
  /** Layout resolver for focused mode before React state commits */
  getFocusedLayoutMetrics?: () => GlobeLayoutMetrics;
}

export interface DotMatrixEarthInternalControls {
  pickAtClientPoint: (clientX: number, clientY: number) => GlobePickResult;
  setHoveredCountryIndex: (index: number) => void;
  focusCountry: (country: CountryRecord, onZoomComplete?: () => void) => void;
  resetToGlobe: (onResetComplete?: () => void) => void;
}

interface DotMatrixEarthProps {
  config?: DotMatrixEarthConfig;
  motionRef: MutableRefObject<GlobeMotionState>;
  internalControlsRef: MutableRefObject<DotMatrixEarthInternalControls | null>;
  selectedCountry: CountryRecord | null;
  isZooming: boolean;
  pinDropKey: number;
  pinLabelRef: RefObject<HTMLDivElement | null>;
  onZoomComplete?: () => void;
  /** Optional slot for future geographical overlays mounted in Earth space */
  children?: ReactNode;
}

const MAX_PITCH = THREE.MathUtils.degToRad(79);
const CAMERA_FOV_DEG = 38;

export function clampPitch(pitch: number): number {
  return Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch));
}

/**
 * 3D Dot-Matrix Earth mesh assembly:
 * - Dark inner occluder sphere (prevents far-side particle clutter)
 * - Geographic dot-matrix particle shell (BufferGeometry + custom LED shader)
 * - Faint orbital telemetry arcs & polar trace
 * - Delicate electric-blue Fresnel atmospheric glow
 * - Attached 3D PinManager for focused countries
 */
export const DotMatrixEarth = forwardRef<GlobeHandle, DotMatrixEarthProps>(function DotMatrixEarth(
  {
    config,
    motionRef,
    internalControlsRef,
    selectedCountry,
    isZooming,
    pinDropKey,
    pinLabelRef,
    onZoomComplete,
    children,
  },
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

  // Ensure country boundary data is precomputed once before geometry build
  useMemo(() => getCountries(), []);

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

  // Sync selected country highlight uniform directly without rebuilding geometry
  useEffect(() => {
    dotMaterial.uniforms.uSelectedCountryIndex.value = selectedCountry ? selectedCountry.index : 0;
  }, [dotMaterial, selectedCountry]);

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

  const scratch = useMemo(
    () => ({
      raycaster: new THREE.Raycaster(),
      ndc: new THREE.Vector2(),
      sphere: new THREE.Sphere(new THREE.Vector3(0, 0, 0), radius),
      hitWorld: new THREE.Vector3(),
      hitLocal: new THREE.Vector3(),
      slerpDir: new THREE.Vector3(),
    }),
    [radius]
  );

  const onZoomCompleteRef = useRef(onZoomComplete);
  onZoomCompleteRef.current = onZoomComplete;

  const lastAppliedViewRef = useRef({ w: 0, h: 0, ox: Number.NaN, oy: Number.NaN });

  useEffect(() => {
    return () => {
      if (camera instanceof THREE.PerspectiveCamera) {
        camera.clearViewOffset();
      }
    };
  }, [camera]);

  // Expose fast raycasting & camera transition controls to EarthCanvas
  useEffect(() => {
    const controls: DotMatrixEarthInternalControls = {
      pickAtClientPoint: (clientX: number, clientY: number): GlobePickResult => {
        const earthGroup = earthGroupRef.current;
        if (!earthGroup) return { hitGlobe: false, coords: null, country: null };

        const rect = gl.domElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          return { hitGlobe: false, coords: null, country: null };
        }

        scratch.ndc.set(
          ((clientX - rect.left) / rect.width) * 2 - 1,
          -((clientY - rect.top) / rect.height) * 2 + 1
        );

        camera.updateMatrixWorld();
        earthGroup.updateMatrixWorld();

        scratch.raycaster.setFromCamera(scratch.ndc, camera);
        const hit = scratch.raycaster.ray.intersectSphere(scratch.sphere, scratch.hitWorld);
        if (!hit) {
          return { hitGlobe: false, coords: null, country: null };
        }

        earthGroup.worldToLocal(scratch.hitLocal.copy(hit));
        const coords = vector3ToLatLon(scratch.hitLocal);
        const country = findCountryAt(coords.lat, coords.lon);
        return { hitGlobe: true, coords, country };
      },

      setHoveredCountryIndex: (index: number) => {
        dotMaterial.uniforms.uHoveredCountryIndex.value = index;
      },

      focusCountry: (country: CountryRecord, cb?: () => void) => {
        const state = motionRef.current;
        const aspect = size.width / Math.max(1, size.height);
        const focusedMetrics = state.getFocusedLayoutMetrics?.() ?? state.layoutMetrics;
        const targetDist = computeCountryZoomDistance(
          country,
          CAMERA_FOV_DEG,
          aspect,
          focusedMetrics.freeWidthPx,
          focusedMetrics.freeHeightPx,
          size.height
        );

        state.velYaw = 0;
        state.velPitch = 0;
        state.isCountryFocused = true;
        state.autoBlend = 0;
        state.lastInteractionMs = performance.now();

        startCameraFocusTransition(
          state.cameraCtrl,
          state.pitch,
          state.yaw,
          country.centroid,
          targetDist,
          1.2,
          () => {
            cb?.();
            onZoomCompleteRef.current?.();
          }
        );
      },

      resetToGlobe: (cb?: () => void) => {
        const state = motionRef.current;
        const aspect = size.width / Math.max(1, size.height);
        const restingDist = computeRestingCameraDistance(radius, CAMERA_FOV_DEG, aspect);

        state.velYaw = 0;
        state.velPitch = 0;
        state.isCountryFocused = false;
        state.lastInteractionMs = performance.now();

        startCameraResetTransition(
          state.cameraCtrl,
          state.pitch,
          state.yaw,
          restingDist,
          0.95,
          cb
        );
      },
    };

    internalControlsRef.current = controls;
    return () => {
      if (internalControlsRef.current === controls) {
        internalControlsRef.current = null;
      }
    };
  }, [camera, dotMaterial, gl, internalControlsRef, motionRef, radius, scratch, size.height, size.width]);

  useImperativeHandle(
    ref,
    () => ({
      latLonToLocalPosition: (lat: number, lon: number, altitudeOffset = 0) =>
        latLonToVector3(lat, lon, radius + altitudeOffset),
      focusCoordinates: (coords: GlobeCoordinates) => {
        const state = motionRef.current;
        state.velYaw = 0;
        state.velPitch = 0;
        state.lastInteractionMs = performance.now();
        startCameraFocusTransition(
          state.cameraCtrl,
          state.pitch,
          state.yaw,
          coords,
          state.cameraCtrl.focusedDistance ?? state.cameraCtrl.currentDistance,
          1.2
        );
      },
      focusCountry: (country: CountryRecord) => {
        internalControlsRef.current?.focusCountry(country);
      },
      resetView: () => {
        const state = motionRef.current;
        const aspect = size.width / Math.max(1, size.height);
        const restingDist = computeRestingCameraDistance(radius, CAMERA_FOV_DEG, aspect);
        state.velYaw = 0;
        state.velPitch = 0;
        state.isCountryFocused = false;
        state.lastInteractionMs = performance.now();
        startCameraFocusTransition(
          state.cameraCtrl,
          state.pitch,
          state.yaw,
          { lat: initialLat, lon: initialLon },
          restingDist,
          1.1
        );
        state.cameraCtrl.focusedDistance = null;
      },
    }),
    [initialLat, initialLon, internalControlsRef, motionRef, radius, size.height, size.width]
  );

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const state = motionRef.current;
    const now = performance.now();

    const aspect = size.width / Math.max(1, size.height);
    const halfFovRad = THREE.MathUtils.degToRad(CAMERA_FOV_DEG * 0.5);
    const tanHalf = Math.tan(halfFovRad);
    const restingCamZ = computeRestingCameraDistance(radius, CAMERA_FOV_DEG, aspect);

    const targetOffsetX = state.isCountryFocused ? state.layoutMetrics.viewOffsetX : 0;
    const targetOffsetY = state.isCountryFocused ? state.layoutMetrics.viewOffsetY : 0;

    // 1. Advance spherical camera transition if active (animating viewOffset alongside zoom)
    const trStep = stepCameraTransition(
      state.cameraCtrl,
      dt,
      MAX_PITCH,
      scratch.slerpDir,
      targetOffsetX,
      targetOffsetY
    );
    if (trStep) {
      state.pitch = trStep.pitch;
      state.yaw = trStep.yaw;
      state.autoBlend = 0;
    } else {
      if (state.cameraCtrl.focusedDistance === null) {
        // Smoothly track responsive resting camera distance on resize when not focused
        state.cameraCtrl.currentDistance = THREE.MathUtils.lerp(
          state.cameraCtrl.currentDistance,
          restingCamZ,
          1 - Math.exp(-8 * dt)
        );
      }
      // Smoothly converge viewOffset on chat collapse/expand, mobile sheet snap/drag, or resize
      const offsetAlpha = 1 - Math.exp(-10 * dt);
      state.cameraCtrl.viewOffsetX = THREE.MathUtils.lerp(
        state.cameraCtrl.viewOffsetX,
        targetOffsetX,
        offsetAlpha
      );
      state.cameraCtrl.viewOffsetY = THREE.MathUtils.lerp(
        state.cameraCtrl.viewOffsetY,
        targetOffsetY,
        offsetAlpha
      );
    }

    if (Math.abs(state.cameraCtrl.viewOffsetX - targetOffsetX) < 0.08) {
      state.cameraCtrl.viewOffsetX = targetOffsetX;
    }
    if (Math.abs(state.cameraCtrl.viewOffsetY - targetOffsetY) < 0.08) {
      state.cameraCtrl.viewOffsetY = targetOffsetY;
    }

    if (camera instanceof THREE.PerspectiveCamera && size.width > 0 && size.height > 0) {
      const ox = state.cameraCtrl.viewOffsetX;
      const oy = state.cameraCtrl.viewOffsetY;
      const prevView = lastAppliedViewRef.current;
      const changed =
        prevView.w !== size.width ||
        prevView.h !== size.height ||
        Math.abs(prevView.ox - ox) > 0.05 ||
        Math.abs(prevView.oy - oy) > 0.05;

      if (changed) {
        prevView.w = size.width;
        prevView.h = size.height;
        prevView.ox = ox;
        prevView.oy = oy;

        if (Math.abs(ox) < 0.05 && Math.abs(oy) < 0.05) {
          camera.clearViewOffset();
        } else {
          camera.setViewOffset(size.width, size.height, ox, oy, size.width, size.height);
        }
      }
    }

    const activeCamZ = state.cameraCtrl.currentDistance;
    if (Math.abs(camera.position.z - activeCamZ) > 0.0005) {
      camera.position.set(0, 0, activeCamZ);
      camera.lookAt(0, 0, 0);
    }

    // Keep LED dot scale proportional to the sphere's rendered pixel diameter (clamped cleanly on deep zoom)
    const pixelRatio = gl.getPixelRatio();
    const spherePxDiameter = (2 * radius * size.height) / (2 * activeCamZ * tanHalf);
    const basePointSize = THREE.MathUtils.clamp((spherePxDiameter / latitudeRows) * 1.08, 2.3, 9.2);

    dotMaterial.uniforms.uTime.value += dt;
    dotMaterial.uniforms.uPixelRatio.value = pixelRatio;
    dotMaterial.uniforms.uBasePointSize.value = basePointSize;
    dotMaterial.uniforms.uCameraDistance.value = activeCamZ;

    guidesMaterial.uniforms.uPixelRatio.value = pixelRatio;
    guidesMaterial.uniforms.uBasePointSize.value = THREE.MathUtils.clamp(basePointSize * 0.48, 1.5, 3.6);
    guidesMaterial.uniforms.uCameraDistance.value = activeCamZ;

    // 2. Smooth keyboard rotation when arrow keys are held
    const keyX = (state.activeKeys.right ? 1 : 0) - (state.activeKeys.left ? 1 : 0);
    const keyY = (state.activeKeys.down ? 1 : 0) - (state.activeKeys.up ? 1 : 0);
    const hasKeyboardInput = keyX !== 0 || keyY !== 0;

    if (hasKeyboardInput && !state.isDragging) {
      state.cameraCtrl.transition.active = false;
      state.lastInteractionMs = now;

      const zoomSpeedScale = THREE.MathUtils.clamp(activeCamZ / restingCamZ, 0.4, 1);
      const mag = Math.hypot(keyX, keyY) || 1;
      const targetVelYaw = (keyX / mag) * keyboardRotateSpeed * zoomSpeedScale;
      const targetVelPitch = (keyY / mag) * keyboardRotateSpeed * zoomSpeedScale;

      const accelAlpha = 1 - Math.exp(-12 * dt);
      state.velYaw = THREE.MathUtils.lerp(state.velYaw, targetVelYaw, accelAlpha);
      state.velPitch = THREE.MathUtils.lerp(state.velPitch, targetVelPitch, accelAlpha);
    }

    // 3. Apply rotational velocity & smooth inertial deceleration when not dragging or transitioning
    if (!state.isDragging && !state.cameraCtrl.transition.active) {
      if (Math.abs(state.velYaw) > 0.0001 || Math.abs(state.velPitch) > 0.0001) {
        state.yaw += state.velYaw * dt;
        const nextPitch = clampPitch(state.pitch + state.velPitch * dt);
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

      // 4. Slow automatic rotation resumes ONLY when not focused on a country and settled
      const isSettled =
        !state.isCountryFocused &&
        !hasKeyboardInput &&
        Math.hypot(state.velYaw, state.velPitch) < 0.035 &&
        now - state.lastInteractionMs > 1100;

      const targetAuto = isSettled ? 1 : 0;
      const blendRate = isSettled ? 0.8 : 6.0;
      state.autoBlend = THREE.MathUtils.lerp(state.autoBlend, targetAuto, 1 - Math.exp(-blendRate * dt));

      if (state.autoBlend > 0.001) {
        state.yaw += autoRotateSpeed * state.autoBlend * dt;
      }
    } else if (state.isDragging) {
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

      {/* Main rotating Earth group — pins and overlays stay glued in Earth space */}
      <group ref={earthGroupRef}>
        <mesh geometry={occluderGeometry} material={occluderMaterial} renderOrder={2} />
        <points geometry={dotGeometry} material={dotMaterial} renderOrder={3} />
        <PinManager
          country={selectedCountry}
          radius={radius}
          dropTriggerKey={pinDropKey}
          isZooming={isZooming}
          labelDomRef={pinLabelRef}
        />
        {children}
      </group>
    </group>
  );
});
