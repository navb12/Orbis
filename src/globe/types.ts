import type * as THREE from 'three';
import type { CountryRecord } from './countryData';

export interface GlobeCoordinates {
  /** Latitude in degrees (-90 to +90) */
  lat: number;
  /** Longitude in degrees (-180 to +180) */
  lon: number;
}

export interface DotMatrixEarthConfig {
  /** Sphere radius in world units (default: 1) */
  radius?: number;
  /** Number of horizontal latitude scan rows from pole to pole (default: 148) */
  latitudeRows?: number;
  /** Maximum dots along the equator (default: 296) */
  maxLongitudeCols?: number;
  /** Slow automatic rotation speed in rad/s (default: 0.055) */
  autoRotateSpeed?: number;
  /** Keyboard rotation speed in rad/s (default: 1.35) */
  keyboardRotateSpeed?: number;
  /** Pointer drag sensitivity in radians per pixel (default: 0.0055) */
  dragSensitivity?: number;
  /** Velocity damping factor per second (higher = stops faster) */
  inertiaDamping?: number;
  /** Initial center longitude in degrees (default: -78 for Americas view) */
  initialLon?: number;
  /** Initial center latitude in degrees (default: 12) */
  initialLat?: number;
}

export interface GlobePickResult {
  hitGlobe: boolean;
  coords: GlobeCoordinates | null;
  country: CountryRecord | null;
}

export interface GlobeHandle {
  /** Convert geographic lat/lon to local 3D point on the Earth group */
  latLonToLocalPosition: (lat: number, lon: number, altitudeOffset?: number) => THREE.Vector3;
  /** Focus or smoothly rotate the globe toward target coordinates */
  focusCoordinates: (coords: GlobeCoordinates) => void;
  /** Focus and zoom smoothly to a country record */
  focusCountry: (country: CountryRecord) => void;
  /** Zoom smoothly back out to full globe view and resume auto-rotation */
  resetView: () => void;
}
