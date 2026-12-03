import * as THREE from 'three';

export interface EarthDotMatrixMaterial extends THREE.ShaderMaterial {
  uniforms: {
    uTime: { value: number };
    uPixelRatio: { value: number };
    uBasePointSize: { value: number };
    uCameraDistance: { value: number };
    uHoveredCountryIndex: { value: number };
    uSelectedCountryIndex: { value: number };
  };
}

/**
 * Custom ShaderMaterial rendering thousands of crisp, slightly-rectangular
 * illuminated LED pixels along the spherical surface with subtle scanline
 * modulation and Fresnel electric-blue limb tinting.
 */
export function createEarthDotMatrixMaterial(): EarthDotMatrixMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
      uBasePointSize: { value: 4.2 },
      uCameraDistance: { value: 3.55 },
      uHoveredCountryIndex: { value: 0 },
      uSelectedCountryIndex: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aIntensity;
      attribute float aSeed;
      attribute float aIsLand;
      attribute float aCountryIndex;

      uniform float uPixelRatio;
      uniform float uBasePointSize;
      uniform float uCameraDistance;
      uniform float uHoveredCountryIndex;
      uniform float uSelectedCountryIndex;

      varying vec3 vColor;
      varying float vIntensity;
      varying float vSeed;
      varying float vIsLand;
      varying float vFacing;
      varying vec3 vLocalPos;
      varying float vCountryHighlight;

      void main() {
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        vec3 viewNormal = normalize(normalMatrix * normal);
        vec3 viewDir = normalize(-mvPosition.xyz);

        vFacing = dot(viewNormal, viewDir);
        vColor = aColor;
        vIntensity = aIntensity;
        vSeed = aSeed;
        vIsLand = aIsLand;
        vLocalPos = position;

        float hasHover = step(0.5, uHoveredCountryIndex);
        float isHovered = hasHover * (1.0 - step(0.5, abs(aCountryIndex - uHoveredCountryIndex)));

        float hasSelected = step(0.5, uSelectedCountryIndex);
        float isSelected = hasSelected * (1.0 - step(0.5, abs(aCountryIndex - uSelectedCountryIndex)));

        // 1.0 for hovered, 0.55 for selected, 0.0 otherwise
        vCountryHighlight = max(isHovered, isSelected * 0.55);

        float distScale = uCameraDistance / max(0.5, -mvPosition.z);
        float highlightSizeBoost = mix(1.0, 1.18, vCountryHighlight);
        float pxSize = uBasePointSize * aSize * highlightSizeBoost * uPixelRatio * distScale;

        // Slightly attenuate dots very close to the horizon so the edge softens cleanly
        float limbScale = mix(0.82, 1.0, smoothstep(-0.02, 0.25, vFacing));
        gl_PointSize = clamp(pxSize * limbScale, 1.5 * uPixelRatio, 13.0 * uPixelRatio);

        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;

      varying vec3 vColor;
      varying float vIntensity;
      varying float vSeed;
      varying float vIsLand;
      varying float vFacing;
      varying vec3 vLocalPos;
      varying float vCountryHighlight;

      void main() {
        // Hide rear-hemisphere particles cleanly
        if (vFacing < -0.06) discard;

        // Crisp rounded horizontal LED pixel shape inside gl_PointCoord
        vec2 uv = gl_PointCoord - 0.5;
        vec2 halfBox = vec2(0.27, 0.145);
        vec2 d = abs(uv) - halfBox;
        float boxDist = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);

        float core = 1.0 - smoothstep(-0.04, 0.09, boxDist);
        float halo = exp(-max(0.0, boxDist) * 14.0) * mix(0.32, 0.52, vCountryHighlight);
        float shapeAlpha = clamp(core + halo, 0.0, 1.0);
        if (shapeAlpha < 0.02) discard;

        // Limb fade + Fresnel electric-blue atmospheric edge tint
        float limbFade = smoothstep(-0.05, 0.16, vFacing);
        float fresnel = pow(1.0 - clamp(vFacing, 0.0, 1.0), 2.5);
        vec3 atmosphereBlue = vec3(0.16, 0.56, 1.0);
        float fresnelMix = fresnel * mix(0.75, 0.36, vIsLand);
        vec3 baseColor = mix(vColor, atmosphereBlue, fresnelMix);

        // Subtle, non-flickering horizontal scanline & gentle telemetry sweep
        float scanWave = 0.94 + 0.06 * sin(vLocalPos.y * 145.0 + uTime * 0.55);
        float sweepPhase = fract(vLocalPos.y * 0.35 - uTime * 0.045);
        float sweepBand = exp(-pow(sweepPhase - 0.5, 2.0) * 110.0) * 0.09;

        // Subtle deterministic accent rows with gentle breathing (zero harsh strobing)
        float rowKey = fract(sin(floor(vLocalPos.y * 74.0) * 12.9898) * 43758.5453);
        float rowAccent = step(0.96, rowKey) * (0.04 + 0.03 * sin(uTime * 0.9 + vSeed * 6.2831));

        vec3 litColor =
          baseColor * vIntensity * scanWave +
          vec3(0.45, 0.78, 1.0) * (sweepBand + rowAccent);

        // Luminous cyan-cream highlight for hovered / selected country
        vec3 highlightTint = vec3(0.78, 0.95, 1.0);
        litColor = mix(litColor, highlightTint * 1.18, vCountryHighlight * 0.42);
        litColor *= mix(1.0, 1.38, vCountryHighlight);

        // Boost crisp white core on bright LEDs slightly
        litColor *= mix(0.92, 1.18, core);

        float finalAlpha = shapeAlpha * limbFade;
        gl_FragColor = vec4(litColor, finalAlpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
  }) as EarthDotMatrixMaterial;
}

/**
 * Subtle dotted orbital traces & outer space telemetry dots material.
 */
export function createOrbitalGuidesMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPixelRatio: { value: 1 },
      uBasePointSize: { value: 2.3 },
      uCameraDistance: { value: 3.55 },
    },
    vertexShader: /* glsl */ `
      attribute float aAlpha;
      attribute vec3 aColor;

      uniform float uPixelRatio;
      uniform float uBasePointSize;
      uniform float uCameraDistance;

      varying float vAlpha;
      varying vec3 vColor;

      void main() {
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        vAlpha = aAlpha;
        vColor = aColor;

        float distScale = uCameraDistance / max(0.5, -mvPosition.z);
        gl_PointSize = clamp(uBasePointSize * uPixelRatio * distScale, 1.2 * uPixelRatio, 5.0 * uPixelRatio);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vAlpha;
      varying vec3 vColor;

      void main() {
        vec2 uv = gl_PointCoord - 0.5;
        float dist = length(uv);
        float alpha = smoothstep(0.5, 0.12, dist) * vAlpha;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(vColor, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

/**
 * Delicate electric-blue Fresnel atmospheric halo rendered on a BackSide shell
 * around the globe, occluded in the center by the inner dark sphere.
 */
export function createAtmosphereMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      varying vec3 vNormalView;
      varying vec3 vViewPos;

      void main() {
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPosition.xyz;
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vNormalView;
      varying vec3 vViewPos;

      void main() {
        vec3 viewDir = normalize(vViewPos);
        // BackSide normal faces away from camera; -dot peaks near the inner horizon and drops to 0 at outer rim
        float rim = clamp(-dot(normalize(vNormalView), viewDir), 0.0, 1.0);
        float glow = pow(smoothstep(0.0, 0.44, rim), 2.3) * 0.46;
        vec3 glowColor = mix(vec3(0.05, 0.25, 0.72), vec3(0.24, 0.62, 1.0), smoothstep(0.15, 0.44, rim));
        gl_FragColor = vec4(glowColor * glow, glow);
      }
    `,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}
