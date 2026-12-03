import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { latLonToVector3 } from './coordinates';
import type { CountryRecord } from './countryData';

export interface PinManagerProps {
  /** Currently selected country (only one pin at a time) */
  country: CountryRecord | null;
  /** Globe sphere radius */
  radius: number;
  /** Incremented/changed when zoom finishes to trigger the drop-in animation */
  dropTriggerKey: number;
  /** Whether the zoom transition is currently active (waits to drop until zoom ends) */
  isZooming: boolean;
  /** Direct DOM ref to the HTML country label pill overlaid on the canvas */
  labelDomRef: RefObject<HTMLDivElement | null>;
}

const UP = new THREE.Vector3(0, 1, 0);

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

/**
 * Renders a single glowing 3D pin attached to the selected country's anchor
 * coordinates inside the rotating Earth group, with drop-in animation, pulsing
 * ring, far-side fade, and projected DOM label positioning at 60fps.
 */
export function PinManager({
  country,
  radius,
  dropTriggerKey,
  isZooming,
  labelDomRef,
}: PinManagerProps) {
  const { camera, size } = useThree();

  const anchorGroupRef = useRef<THREE.Group>(null);
  const dropGroupRef = useRef<THREE.Group>(null);
  const pulseRingRef = useRef<THREE.Mesh>(null);
  const headTipRef = useRef<THREE.Object3D>(null);

  const dropStateRef = useRef({
    started: false,
    elapsed: 0,
    duration: 0.42,
    pulseTime: 0,
  });

  // Materials managed cleanly and disposed on unmount
  const materials = useMemo(() => {
    const stemMat = new THREE.MeshBasicMaterial({
      color: '#7dd3fc',
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    const headMat = new THREE.MeshBasicMaterial({
      color: '#f0f9ff',
      transparent: true,
      opacity: 1,
      depthWrite: false,
    });
    const headGlowMat = new THREE.MeshBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const baseDotMat = new THREE.MeshBasicMaterial({
      color: '#bae6fd',
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    const pulseRingMat = new THREE.MeshBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    return { stemMat, headMat, headGlowMat, baseDotMat, pulseRingMat };
  }, []);

  const geometries = useMemo(() => {
    const stemGeo = new THREE.CylinderGeometry(0.0014, 0.0009, 0.044, 10);
    stemGeo.translate(0, 0.022, 0);
    const headGeo = new THREE.SphereGeometry(0.0052, 16, 16);
    const headGlowGeo = new THREE.SphereGeometry(0.0115, 16, 16);
    const baseDotGeo = new THREE.CircleGeometry(0.0038, 16);
    baseDotGeo.rotateX(-Math.PI / 2);
    const pulseRingGeo = new THREE.RingGeometry(0.007, 0.0105, 32);
    pulseRingGeo.rotateX(-Math.PI / 2);
    return { stemGeo, headGeo, headGlowGeo, baseDotGeo, pulseRingGeo };
  }, []);

  useEffect(() => {
    return () => {
      geometries.stemGeo.dispose();
      geometries.headGeo.dispose();
      geometries.headGlowGeo.dispose();
      geometries.baseDotGeo.dispose();
      geometries.pulseRingGeo.dispose();
      materials.stemMat.dispose();
      materials.headMat.dispose();
      materials.headGlowMat.dispose();
      materials.baseDotMat.dispose();
      materials.pulseRingMat.dispose();
    };
  }, [geometries, materials]);

  // Precompute local anchor transform on the sphere surface for the active country
  const anchorTransform = useMemo(() => {
    if (!country) return null;
    const pos = latLonToVector3(country.centroid.lat, country.centroid.lon, radius);
    const normal = pos.clone().normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(UP, normal);
    return { pos, normal, quat };
  }, [country, radius]);

  // Reset drop animation whenever country changes or zoom finishes
  useEffect(() => {
    const labelEl = labelDomRef.current;
    if (!country) {
      if (labelEl) labelEl.style.opacity = '0';
      return;
    }

    if (isZooming) {
      dropStateRef.current.started = false;
      dropStateRef.current.elapsed = 0;
      if (labelEl) labelEl.style.opacity = '0';
    } else {
      dropStateRef.current.started = true;
      dropStateRef.current.elapsed = 0;
    }
  }, [country, dropTriggerKey, isZooming, labelDomRef]);

  const scratch = useMemo(
    () => ({
      worldPos: new THREE.Vector3(),
      worldNormal: new THREE.Vector3(),
      toCam: new THREE.Vector3(),
      headWorld: new THREE.Vector3(),
      projected: new THREE.Vector3(),
      parentWorldQuat: new THREE.Quaternion(),
    }),
    []
  );

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const anchor = anchorGroupRef.current;
    const dropGroup = dropGroupRef.current;
    const labelEl = labelDomRef.current;

    if (!anchor || !dropGroup || !anchorTransform || !country) {
      if (labelEl) labelEl.style.opacity = '0';
      return;
    }

    const drop = dropStateRef.current;
    if (!drop.started) {
      anchor.visible = false;
      if (labelEl) labelEl.style.opacity = '0';
      return;
    }

    // Advance drop-in animation
    drop.elapsed = Math.min(drop.duration, drop.elapsed + dt);
    const rawDropT = drop.elapsed / drop.duration;
    const dropScaleT = Math.min(1, rawDropT);
    const dropEase = easeOutBack(dropScaleT);
    const dropAltitude = (1 - Math.min(1, rawDropT * 1.15)) * 0.075;
    const dropFade = Math.min(1, rawDropT * 2.4);

    // Compute world-space facing relative to camera to fade smoothly on the far hemisphere
    anchor.getWorldPosition(scratch.worldPos);
    if (anchor.parent) {
      anchor.parent.getWorldQuaternion(scratch.parentWorldQuat);
      scratch.worldNormal
        .copy(anchorTransform.normal)
        .applyQuaternion(scratch.parentWorldQuat)
        .normalize();
    } else {
      scratch.worldNormal.copy(anchorTransform.normal);
    }

    scratch.toCam.copy(camera.position).sub(scratch.worldPos).normalize();
    const facing = scratch.worldNormal.dot(scratch.toCam);
    const horizonFade = THREE.MathUtils.smoothstep(facing, -0.02, 0.16);
    const totalFade = dropFade * horizonFade;

    if (totalFade <= 0.01) {
      anchor.visible = false;
      if (labelEl) labelEl.style.opacity = '0';
      return;
    }

    anchor.visible = true;

    // Keep pin visually crisp across close (Singapore) and wide (Russia) zoom levels
    const camDist = camera.position.length();
    const distScale = THREE.MathUtils.clamp(camDist * 0.48, 0.72, 1.35);
    anchor.scale.setScalar(distScale);

    dropGroup.position.set(0, Math.max(0, dropAltitude), 0);
    dropGroup.scale.setScalar(THREE.MathUtils.clamp(dropEase, 0.25, 1.08));

    // Pulsing ring wave
    drop.pulseTime = (drop.pulseTime + dt * 0.85) % 1;
    if (pulseRingRef.current) {
      const ringScale = 0.8 + drop.pulseTime * 2.5;
      pulseRingRef.current.scale.setScalar(ringScale);
      materials.pulseRingMat.opacity = (1 - drop.pulseTime) * 0.72 * totalFade;
    }

    materials.stemMat.opacity = 0.92 * totalFade;
    materials.headMat.opacity = 1.0 * totalFade;
    materials.headGlowMat.opacity = 0.48 * totalFade;
    materials.baseDotMat.opacity = 0.95 * totalFade;

    // Project pin head into screen coordinates for crisp DOM label next to the pin
    if (labelEl && headTipRef.current) {
      headTipRef.current.getWorldPosition(scratch.headWorld);
      scratch.projected.copy(scratch.headWorld).project(camera);

      const x = (scratch.projected.x * 0.5 + 0.5) * size.width;
      const y = (-scratch.projected.y * 0.5 + 0.5) * size.height;

      labelEl.style.transform = `translate3d(${(x + 12).toFixed(1)}px, ${(y - 14).toFixed(1)}px, 0)`;
      labelEl.style.opacity = String(totalFade);
    }
  });

  if (!country || !anchorTransform) return null;

  return (
    <group
      ref={anchorGroupRef}
      position={anchorTransform.pos}
      quaternion={anchorTransform.quat}
    >
      {/* Surface anchor dot & pulsing telemetry ring */}
      <mesh geometry={geometries.baseDotGeo} material={materials.baseDotMat} position={[0, 0.002, 0]} />
      <mesh
        ref={pulseRingRef}
        geometry={geometries.pulseRingGeo}
        material={materials.pulseRingMat}
        position={[0, 0.0025, 0]}
      />

      {/* Animated drop-in stem + glowing head */}
      <group ref={dropGroupRef}>
        <mesh geometry={geometries.stemGeo} material={materials.stemMat} />
        <mesh geometry={geometries.headGeo} material={materials.headMat} position={[0, 0.045, 0]} />
        <mesh
          ref={headTipRef}
          geometry={geometries.headGlowGeo}
          material={materials.headGlowMat}
          position={[0, 0.045, 0]}
        />
      </group>
    </group>
  );
}
