import * as THREE from 'three';
import { latLonToVector3 } from './coordinates';
import { findCountryAt } from './countryData';
import { fbm2D, getEarthMaskSampler } from './earthMask';

export interface EarthDotMatrixBuildOptions {
  radius: number;
  latitudeRows: number;
  maxLongitudeCols: number;
}

function hash3D(ix: number, iy: number, iz: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 1274126177);
  n = (n ^ (n >>> 13)) * 1103515245;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function seamlessSphereNoise(nx: number, ny: number, nz: number, scale: number): number {
  // Combine two orthogonal 2D FBM projections of the 3D unit normal so there is no +/-180 seam
  const a = fbm2D(nx * scale + 13.7, ny * scale + nz * scale * 0.65 + 4.1, 3);
  const b = fbm2D(nz * scale + 29.3, nx * scale * 0.7 - ny * scale + 11.9, 3);
  return 0.5 * (a + b);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

/**
 * Generates the spherical dot-matrix BufferGeometry from Natural Earth 50m land/ocean data.
 * Particles are arranged in horizontal latitude scan rows with cos(lat) column density
 * so spacing stays uniform across the sphere without polar bunching.
 */
export function buildEarthDotMatrixGeometry({
  radius,
  latitudeRows,
  maxLongitudeCols,
}: EarthDotMatrixBuildOptions): THREE.BufferGeometry {
  const mask = getEarthMaskSampler();

  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const sizes: number[] = [];
  const intensities: number[] = [];
  const seeds: number[] = [];
  const isLandAttr: number[] = [];
  const countryIndices: number[] = [];

  const tmpPos = new THREE.Vector3();
  const tmpNorm = new THREE.Vector3();

  for (let row = 0; row < latitudeRows; row++) {
    // Map row evenly from -88.2° to +88.2°
    const v = row / (latitudeRows - 1);
    const latDeg = lerp(-88.2, 88.2, v);
    const latRad = (latDeg * Math.PI) / 180;
    const cosLat = Math.cos(latRad);

    const cols = Math.max(10, Math.round(maxLongitudeCols * cosLat));
    // Slight per-row half-step stagger on alternating rows enhances the digital LED matrix feel
    const rowPhase = (row % 2) * (0.5 / cols);
    // Subtle scanline row modulation (kept gentle to preserve legibility)
    const scanlineRowBoost = row % 2 === 0 ? 1.03 : 0.91;

    // Select a few deterministic latitude rows for subtle bright digital scan-streak accents
    const rowHash = hash3D(row, 17, 53);
    const isAccentRow = rowHash > 0.935;

    for (let col = 0; col < cols; col++) {
      const u = col / cols + rowPhase;
      const lonDeg = u * 360 - 180;

      latLonToVector3(latDeg, lonDeg, radius, tmpPos);
      tmpNorm.copy(tmpPos).normalize();

      const { isLand, coastalFactor } = mask.sample(latDeg, lonDeg);
      const matchedCountry = isLand ? findCountryAt(latDeg, lonDeg) : null;

      const dotHash = hash3D(row * 13 + 7, col * 19 + 3, row ^ col);
      const streakHash = hash3D(row, Math.floor(col / 3), 91);

      const macroNoise = seamlessSphereNoise(tmpNorm.x, tmpNorm.y, tmpNorm.z, 3.2);
      const detailNoise = seamlessSphereNoise(tmpNorm.x, tmpNorm.y, tmpNorm.z, 9.5);
      const oceanCurrent = seamlessSphereNoise(tmpNorm.x * 1.4, tmpNorm.y * 3.8, tmpNorm.z * 1.4, 4.5);

      let r = 0;
      let g = 0;
      let b = 0;
      let intensity = 1.0;
      let size = 1.0;

      if (isLand) {
        const absLat = Math.abs(latDeg);

        // Biome palette matching the reference: muted sage green, beige, sandy tan, and icy white
        const sageR = 0.44;
        const sageG = 0.56;
        const sageB = 0.39;

        const oliveR = 0.58;
        const oliveG = 0.66;
        const oliveB = 0.47;

        const beigeR = 0.76;
        const beigeG = 0.74;
        const beigeB = 0.54;

        const sandR = 0.84;
        const sandG = 0.77;
        const sandB = 0.56;

        // Subtropical arid belt (15°..36°), plus western Americas/interior Asia/Australia tendencies
        const aridBelt = Math.exp(-Math.pow((absLat - 25) / 14, 2));
        const warmFactor = clamp01(aridBelt * 0.52 + macroNoise * 0.58 - 0.14);

        // Mix sage -> olive -> beige -> sand smoothly
        const greenMix = clamp01(detailNoise * 1.15 - 0.1);
        const baseGreenR = lerp(sageR, oliveR, greenMix);
        const baseGreenG = lerp(sageG, oliveG, greenMix);
        const baseGreenB = lerp(sageB, oliveB, greenMix);

        const warmMix = clamp01(detailNoise * 0.9 + macroNoise * 0.3);
        const baseWarmR = lerp(beigeR, sandR, warmMix);
        const baseWarmG = lerp(beigeG, sandG, warmMix);
        const baseWarmB = lerp(beigeB, sandB, warmMix);

        r = lerp(baseGreenR, baseWarmR, warmFactor);
        g = lerp(baseGreenG, baseWarmG, warmFactor);
        b = lerp(baseGreenB, baseWarmB, warmFactor);

        // High-latitude / Greenland / polar snow & pale highlights
        const polarBlend = clamp01((absLat - 58) / 22 + (macroNoise - 0.5) * 0.25);
        if (polarBlend > 0) {
          const isSouthPolar = latDeg < -60;
          const iceR = isSouthPolar ? 0.72 : 0.87;
          const iceG = isSouthPolar ? 0.82 : 0.91;
          const iceB = isSouthPolar ? 0.88 : 0.87;
          r = lerp(r, iceR, polarBlend * 0.82);
          g = lerp(g, iceG, polarBlend * 0.82);
          b = lerp(b, iceB, polarBlend * 0.82);
        }

        // Small crisp white/cream digital highlights on coasts and scattered clusters
        const whiteCluster = detailNoise > 0.68 && (coastalFactor > 0.25 || absLat > 55 || dotHash > 0.72);
        if (whiteCluster || (isAccentRow && streakHash > 0.78)) {
          r = lerp(r, 0.96, 0.75);
          g = lerp(g, 0.98, 0.75);
          b = lerp(b, 0.95, 0.75);
          intensity = 1.16;
          size = 1.14;
        } else {
          intensity = lerp(0.76, 1.06, detailNoise * 0.7 + dotHash * 0.3) * scanlineRowBoost;
          size = lerp(0.92, 1.18, dotHash * 0.6 + coastalFactor * 0.4);
        }
      } else {
        // Deep electric-blue oceans with dark unlit voids and sparse white horizontal glints
        const oceanWave = oceanCurrent * 0.65 + detailNoise * 0.35;
        const shelfBoost = coastalFactor * 0.45;
        const densityGate = oceanWave + shelfBoost + (dotHash - 0.5) * 0.38;

        // White illuminated digital highlights (often in tiny 2-3 dot horizontal glints)
        const isWhiteGlint =
          (streakHash > 0.965 && dotHash > 0.55) ||
          (isAccentRow && streakHash > 0.89 && dotHash > 0.45);

        if (isWhiteGlint) {
          r = 0.84;
          g = 0.93;
          b = 1.0;
          intensity = lerp(0.85, 1.18, dotHash);
          size = lerp(0.9, 1.16, dotHash);
        } else if (densityGate < 0.44) {
          // Dark deep-ocean voids create contrast so continents and glowing currents pop
          r = 0.03;
          g = 0.11;
          b = 0.32;
          intensity = lerp(0.06, 0.22, dotHash);
          size = lerp(0.68, 0.86, dotHash);
        } else {
          // Electric blue spectrum: deep cobalt -> electric royal -> luminous cyan-blue
          const blueTone = clamp01((densityGate - 0.44) / 0.58);
          r = lerp(0.05, 0.24, blueTone);
          g = lerp(0.24, 0.58, blueTone);
          b = lerp(0.64, 1.0, blueTone);
          intensity = lerp(0.38, 0.92, blueTone) * scanlineRowBoost;
          size = lerp(0.78, 1.08, blueTone * 0.7 + dotHash * 0.3);
        }
      }

      positions.push(tmpPos.x, tmpPos.y, tmpPos.z);
      normals.push(tmpNorm.x, tmpNorm.y, tmpNorm.z);
      colors.push(r, g, b);
      sizes.push(size);
      intensities.push(intensity);
      seeds.push(dotHash);
      isLandAttr.push(isLand ? 1.0 : 0.0);
      countryIndices.push(matchedCountry ? matchedCountry.index : 0);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('aColor', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
  geometry.setAttribute('aIntensity', new THREE.Float32BufferAttribute(intensities, 1));
  geometry.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
  geometry.setAttribute('aIsLand', new THREE.Float32BufferAttribute(isLandAttr, 1));
  geometry.setAttribute('aCountryIndex', new THREE.Float32BufferAttribute(countryIndices, 1));
  geometry.computeBoundingSphere();

  return geometry;
}

/**
 * Generates delicate dotted orbital/latitudinal trace arcs & polar axis lines
 * matching the faint digital radar-ring aesthetic around the Earth's limb.
 */
export function buildOrbitalGuidesGeometry(radius: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const alphas: number[] = [];
  const colors: number[] = [];

  const ringSpecs = [
    { r: radius * 1.13, tiltX: 0.24, tiltZ: 0.16, count: 170, alpha: 0.32 },
    { r: radius * 1.19, tiltX: -0.19, tiltZ: -0.22, count: 190, alpha: 0.25 },
    { r: radius * 1.09, tiltX: 0.42, tiltZ: -0.14, count: 150, alpha: 0.22 },
    { r: radius * 1.24, tiltX: 0.03, tiltZ: 0.04, count: 210, alpha: 0.28 },
  ];

  const euler = new THREE.Euler();
  const vec = new THREE.Vector3();

  for (let s = 0; s < ringSpecs.length; s++) {
    const spec = ringSpecs[s];
    euler.set(spec.tiltX, 0, spec.tiltZ);
    for (let i = 0; i < spec.count; i++) {
      const h = hash3D(s + 1, i, 71);
      // Leave small organic gaps in the dotted orbital traces
      if (h < 0.22) continue;

      const theta = (i / spec.count) * Math.PI * 2;
      vec.set(Math.cos(theta) * spec.r, 0, Math.sin(theta) * spec.r).applyEuler(euler);
      positions.push(vec.x, vec.y, vec.z);
      alphas.push(spec.alpha * (0.65 + h * 0.55));
      colors.push(0.55, 0.78, 1.0);
    }
  }

  // Subtle vertical polar axis dotted line extending slightly past North & South poles
  const axisSteps = 16;
  for (let side = -1; side <= 1; side += 2) {
    for (let i = 0; i < axisSteps; i++) {
      const t = i / (axisSteps - 1);
      const y = side * radius * (1.01 + t * 0.17);
      positions.push(0, y, 0);
      alphas.push(0.42 * (1 - t * 0.85));
      colors.push(0.65, 0.85, 1.0);
    }
  }

  // Sparse faint background telemetry/star specks in outer black space
  const starCount = 46;
  for (let i = 0; i < starCount; i++) {
    const h1 = hash3D(i, 11, 3);
    const h2 = hash3D(i, 29, 7);
    const h3 = hash3D(i, 47, 13);
    const dist = radius * (1.38 + h1 * 0.95);
    const theta = h2 * Math.PI * 2;
    const phi = Math.acos(2 * h3 - 1);
    positions.push(
      dist * Math.sin(phi) * Math.cos(theta),
      dist * Math.cos(phi),
      dist * Math.sin(phi) * Math.sin(theta)
    );
    alphas.push(0.22 + h1 * 0.45);
    colors.push(0.82, 0.9, 1.0);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aAlpha', new THREE.Float32BufferAttribute(alphas, 1));
  geometry.setAttribute('aColor', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeBoundingSphere();

  return geometry;
}
