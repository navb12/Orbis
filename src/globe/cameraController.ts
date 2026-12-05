import * as THREE from 'three';
import { latLonToVector3 } from './coordinates';
import type { CountryRecord } from './countryData';
import type { GlobeCoordinates } from './types';

export interface CameraTransition {
  active: boolean;
  elapsed: number;
  duration: number;
  startDir: THREE.Vector3;
  targetDir: THREE.Vector3;
  startDistance: number;
  targetDistance: number;
  startViewOffsetX: number;
  startViewOffsetY: number;
  isResettingToGlobe: boolean;
  onComplete?: () => void;
}

export interface CameraControllerState {
  /** Current camera distance from globe center */
  currentDistance: number;
  /** Target distance when focused on a country, or null in free globe mode */
  focusedDistance: number | null;
  /** Current horizontal PerspectiveCamera view offset in CSS pixels */
  viewOffsetX: number;
  /** Current vertical PerspectiveCamera view offset in CSS pixels */
  viewOffsetY: number;
  /** Active spherical slerp transition */
  transition: CameraTransition;
}

const DEFAULT_TRANSITION_DURATION = 1.2; // ~1.2s per spec
const MIN_ZOOM_DISTANCE = 1.48;
const MAX_ZOOM_DISTANCE = 3.45;

export function createCameraControllerState(initialDistance = 3.55): CameraControllerState {
  return {
    currentDistance: initialDistance,
    focusedDistance: null,
    viewOffsetX: 0,
    viewOffsetY: 0,
    transition: {
      active: false,
      elapsed: 0,
      duration: DEFAULT_TRANSITION_DURATION,
      startDir: new THREE.Vector3(0, 0, 1),
      targetDir: new THREE.Vector3(0, 0, 1),
      startDistance: initialDistance,
      targetDistance: initialDistance,
      startViewOffsetX: 0,
      startViewOffsetY: 0,
      isResettingToGlobe: false,
    },
  };
}

/**
 * Computes the resting (unzoomed) camera distance so the entire globe,
 * atmosphere halo, and orbital rings fit cleanly on desktop and mobile.
 */
export function computeRestingCameraDistance(radius: number, fovDeg: number, aspect: number): number {
  const tanHalf = Math.tan(THREE.MathUtils.degToRad(fovDeg * 0.5));
  return Math.max(3.55, (radius * 1.28) / (tanHalf * Math.min(1, aspect * 0.98)));
}

/**
 * Computes an appropriate camera distance for a country based on its spherical
 * angular radius so large nations (Russia, USA, Brazil) fit comfortably while
 * compact nations (Singapore, Luxembourg) zoom in much closer.
 */
export function computeCountryZoomDistance(
  country: CountryRecord,
  fovDeg: number,
  aspect: number,
  freeWidthPx?: number,
  freeHeightPx?: number,
  fullHeightPx?: number
): number {
  const tanHalf = Math.tan(THREE.MathUtils.degToRad(fovDeg * 0.5));
  let effectiveScale = Math.min(1, aspect * 0.95);
  if (
    freeWidthPx !== undefined &&
    freeHeightPx !== undefined &&
    fullHeightPx !== undefined &&
    fullHeightPx > 0
  ) {
    const widthScale = (freeWidthPx / fullHeightPx) * 0.92;
    const heightScale = (freeHeightPx / fullHeightPx) * 0.92;
    effectiveScale = Math.max(0.32, Math.min(1, widthScale, heightScale));
  }
  const sinA = Math.sin(country.angularRadiusRad);
  const cosA = Math.cos(country.angularRadiusRad);

  const fitDist = cosA + (sinA * 1.48) / (tanHalf * effectiveScale);
  return THREE.MathUtils.clamp(fitDist, MIN_ZOOM_DISTANCE, MAX_ZOOM_DISTANCE);
}

/**
 * Converts current Earth (pitch, yaw) orientation (`Euler('XYZ')`) into the
 * local unit direction vector facing the camera (+Z).
 */
export function orientationToViewDirection(
  pitch: number,
  yaw: number,
  target = new THREE.Vector3()
): THREE.Vector3 {
  const cosPitch = Math.cos(pitch);
  return target
    .set(-cosPitch * Math.sin(yaw), Math.sin(pitch), cosPitch * Math.cos(yaw))
    .normalize();
}

/**
 * Inverse of `orientationToViewDirection`: converts an Earth-local unit
 * direction vector back into North-up (pitch, yaw) angles.
 */
export function viewDirectionToOrientation(
  dir: THREE.Vector3,
  maxPitchRad: number
): { pitch: number; yaw: number } {
  const ny = THREE.MathUtils.clamp(dir.y, -1, 1);
  const pitch = THREE.MathUtils.clamp(Math.asin(ny), -maxPitchRad, maxPitchRad);
  const yaw = -Math.atan2(dir.x, dir.z);
  return { pitch, yaw };
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Spherical linear interpolation (slerp) between two unit vectors along the
 * sphere surface, ensuring the camera path never cuts straight through the globe.
 */
export function slerpUnitVectors(
  a: THREE.Vector3,
  b: THREE.Vector3,
  t: number,
  target = new THREE.Vector3()
): THREE.Vector3 {
  const dot = THREE.MathUtils.clamp(a.dot(b), -1, 1);

  if (dot > 0.99995) {
    return target.copy(a).lerp(b, t).normalize();
  }

  if (dot < -0.99995) {
    // Near-antipodal: pick a perpendicular axis so slerp travels smoothly around the sphere
    const ortho = new THREE.Vector3(0, 1, 0).cross(a);
    if (ortho.lengthSq() < 1e-4) ortho.set(1, 0, 0).cross(a);
    ortho.normalize();
    return target.copy(a).applyAxisAngle(ortho, Math.PI * t).normalize();
  }

  const theta = Math.acos(dot);
  const sinTheta = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / sinTheta;
  const wb = Math.sin(t * theta) / sinTheta;

  return target
    .set(a.x * wa + b.x * wb, a.y * wa + b.y * wb, a.z * wa + b.z * wb)
    .normalize();
}

/**
 * Starts a smooth ~1.2s spherical slerp transition to center and zoom onto
 * the target coordinates. Cancels any in-progress transition cleanly.
 */
export function startCameraFocusTransition(
  ctrl: CameraControllerState,
  currentPitch: number,
  currentYaw: number,
  targetCoords: GlobeCoordinates,
  targetDistance: number,
  duration = DEFAULT_TRANSITION_DURATION,
  onComplete?: () => void
): void {
  orientationToViewDirection(currentPitch, currentYaw, ctrl.transition.startDir);
  latLonToVector3(targetCoords.lat, targetCoords.lon, 1, ctrl.transition.targetDir).normalize();

  ctrl.transition.active = true;
  ctrl.transition.elapsed = 0;
  ctrl.transition.duration = duration;
  ctrl.transition.startDistance = ctrl.currentDistance;
  ctrl.transition.targetDistance = targetDistance;
  ctrl.transition.startViewOffsetX = ctrl.viewOffsetX;
  ctrl.transition.startViewOffsetY = ctrl.viewOffsetY;
  ctrl.transition.isResettingToGlobe = false;
  ctrl.transition.onComplete = onComplete;
  ctrl.focusedDistance = targetDistance;
}

/**
 * Starts a smooth zoom-out transition back to the resting globe distance
 * while keeping or gently clearing focus.
 */
export function startCameraResetTransition(
  ctrl: CameraControllerState,
  currentPitch: number,
  currentYaw: number,
  restingDistance: number,
  duration = 1.0,
  onComplete?: () => void
): void {
  orientationToViewDirection(currentPitch, currentYaw, ctrl.transition.startDir);
  // Keep current direction on reset (just zoom smoothly back out from wherever the user dragged)
  ctrl.transition.targetDir.copy(ctrl.transition.startDir);

  ctrl.transition.active = true;
  ctrl.transition.elapsed = 0;
  ctrl.transition.duration = duration;
  ctrl.transition.startDistance = ctrl.currentDistance;
  ctrl.transition.targetDistance = restingDistance;
  ctrl.transition.startViewOffsetX = ctrl.viewOffsetX;
  ctrl.transition.startViewOffsetY = ctrl.viewOffsetY;
  ctrl.transition.isResettingToGlobe = true;
  ctrl.transition.onComplete = onComplete;
  ctrl.focusedDistance = null;
}

/**
 * Advances an active transition by `dt` seconds. Returns updated orientation and
 * whether the transition finished on this frame.
 */
export function stepCameraTransition(
  ctrl: CameraControllerState,
  dt: number,
  maxPitchRad: number,
  dirScratch: THREE.Vector3,
  targetViewOffsetX = 0,
  targetViewOffsetY = 0
): { pitch: number; yaw: number; completed: boolean } | null {
  const tr = ctrl.transition;
  if (!tr.active) return null;

  tr.elapsed = Math.min(tr.duration, tr.elapsed + dt);
  const rawT = tr.duration > 0 ? tr.elapsed / tr.duration : 1;
  const easedT = easeInOutCubic(rawT);

  slerpUnitVectors(tr.startDir, tr.targetDir, easedT, dirScratch);
  const { pitch, yaw } = viewDirectionToOrientation(dirScratch, maxPitchRad);
  ctrl.currentDistance = THREE.MathUtils.lerp(tr.startDistance, tr.targetDistance, easedT);
  ctrl.viewOffsetX = THREE.MathUtils.lerp(tr.startViewOffsetX, targetViewOffsetX, easedT);
  ctrl.viewOffsetY = THREE.MathUtils.lerp(tr.startViewOffsetY, targetViewOffsetY, easedT);

  const completed = rawT >= 1;
  if (completed) {
    tr.active = false;
    const cb = tr.onComplete;
    tr.onComplete = undefined;
    cb?.();
  }

  return { pitch, yaw, completed };
}
