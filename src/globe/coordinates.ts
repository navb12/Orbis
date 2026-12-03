import * as THREE from 'three';
import type { GlobeCoordinates } from './types';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Converts geographic latitude/longitude (degrees) into local 3D Cartesian coordinates
 * on the Earth sphere.
 *
 * Convention:
 * - +Y = North Pole (+90° lat)
 * - +Z = Prime Meridian Equator (0° lat, 0° lon)
 * - +X = 90°E Equator
 */
export function latLonToVector3(
  latDeg: number,
  lonDeg: number,
  radius = 1,
  target = new THREE.Vector3()
): THREE.Vector3 {
  const latRad = latDeg * DEG_TO_RAD;
  const lonRad = lonDeg * DEG_TO_RAD;
  const cosLat = Math.cos(latRad);

  return target.set(
    radius * cosLat * Math.sin(lonRad),
    radius * Math.sin(latRad),
    radius * cosLat * Math.cos(lonRad)
  );
}

/**
 * Inverse of `latLonToVector3`: converts a local point on/near the Earth sphere
 * back into geographic latitude and longitude in degrees.
 * Ready for future raycast-based geographical selection.
 */
export function vector3ToLatLon(point: THREE.Vector3): GlobeCoordinates {
  const len = point.length() || 1;
  const nx = point.x / len;
  const ny = Math.min(1, Math.max(-1, point.y / len));
  const nz = point.z / len;

  const lat = Math.asin(ny) * RAD_TO_DEG;
  const lon = Math.atan2(nx, nz) * RAD_TO_DEG;
  return { lat, lon };
}
