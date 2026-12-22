'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type {
  ContainerSnapshot,
  PlacedBlockSnapshot,
  RoomBlueprint,
  WorkerSnapshot
} from '@redisnt/shared';
import { getBlockTexture } from '@/lib/textures';

export type CameraMode = 'point_x' | 'top_down';

interface Warehouse3DViewProps {
  blueprint: RoomBlueprint;
  placedBlocks: PlacedBlockSnapshot[];
  containers: ContainerSnapshot[];
  workers: WorkerSnapshot[];
  cameraMode: CameraMode;
  cameraResetNonce: number;
  selectedContainerId: string | null;
  activeOpenContainers: Set<string>;
  ambientPreview?: boolean;
  onSelectContainer?: (containerId: string) => void;
}

interface HoveredInfo {
  id: string;
  label: string;
  blockKind: string;
  usedSlots: number;
  x: number;
  y: number;
}

const WORKER_COLORS = ['#ef4444', '#10b981', '#f59e0b', '#a855f7'];

function makeNametagSprite(label: string, accent: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgba(12, 11, 10, 0.84)';
  ctx.beginPath();
  ctx.roundRect(16, 12, 224, 38, 10);
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = '#f5f0e8';
  ctx.font = '600 22px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 128, 32);

  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(1.75, 0.44, 1);
  return sprite;
}

function buildWorkerMesh(username: string, colorHex: string): {
  root: THREE.Group;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  rightArm: THREE.Mesh;
  heldMesh: THREE.Mesh;
} {
  const root = new THREE.Group();

  const skinMat = new THREE.MeshStandardMaterial({ color: '#eec39a', roughness: 0.78 });
  const hairMat = new THREE.MeshStandardMaterial({ color: '#292018', roughness: 0.9 });
  const shirtMat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.65 });
  const pantsMat = new THREE.MeshStandardMaterial({ color: '#272420', roughness: 0.85 });

  // Head + Hair cap
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.46, 0.46), skinMat);
  head.position.y = 1.52;
  root.add(head);

  const hair = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.14, 0.48), hairMat);
  hair.position.y = 1.71;
  root.add(hair);

  // Eyes (facing +Z in local space)
  const eyeMat = new THREE.MeshBasicMaterial({ color: '#141210' });
  const leftEye = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.02), eyeMat);
  leftEye.position.set(-0.1, 1.53, 0.235);
  const rightEye = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.02), eyeMat);
  rightEye.position.set(0.1, 1.53, 0.235);
  root.add(leftEye, rightEye);

  // Torso
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.64, 0.24), shirtMat);
  torso.position.y = 0.96;
  root.add(torso);

  // Arms
  const leftArm = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.6, 0.18), shirtMat);
  leftArm.position.set(-0.33, 0.96, 0);
  const rightArm = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.6, 0.18), shirtMat);
  rightArm.position.set(0.33, 0.96, 0);
  root.add(leftArm, rightArm);

  // Held item block
  const heldMesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.24, 0.24, 0.24),
    new THREE.MeshStandardMaterial({ color: '#fbbf24', emissive: '#92400e', emissiveIntensity: 0.4 })
  );
  heldMesh.position.set(0.35, 0.72, 0.24);
  heldMesh.visible = false;
  root.add(heldMesh);

  // Legs
  const leftLeg = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.64, 0.2), pantsMat);
  leftLeg.position.set(-0.12, 0.32, 0);
  const rightLeg = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.64, 0.2), pantsMat);
  rightLeg.position.set(0.12, 0.32, 0);
  root.add(leftLeg, rightLeg);

  const tag = makeNametagSprite(username, colorHex);
  tag.position.set(0, 2.22, 0);
  root.add(tag);

  return { root, leftLeg, rightLeg, rightArm, heldMesh };
}

export function Warehouse3DView({
  blueprint,
  placedBlocks,
  containers,
  workers,
  cameraMode,
  cameraResetNonce,
  selectedContainerId,
  activeOpenContainers,
  ambientPreview = false,
  onSelectContainer
}: Warehouse3DViewProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState<HoveredInfo | null>(null);

  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const blocksGroupRef = useRef<THREE.Group | null>(null);
  const blockMeshesRef = useRef<Map<string, THREE.Object3D>>(new Map());
  const chestLidsRef = useRef<Map<string, THREE.Object3D>>(new Map());
  const containerHitTargetsRef = useRef<THREE.Object3D[]>([]);
  const highlightMeshRef = useRef<THREE.Mesh | null>(null);
  const hoverMeshRef = useRef<THREE.Mesh | null>(null);
  const workerVisualsRef = useRef<
    Map<
      string,
      {
        root: THREE.Group;
        leftLeg: THREE.Mesh;
        rightLeg: THREE.Mesh;
        rightArm: THREE.Mesh;
        heldMesh: THREE.Mesh;
        targetPos: THREE.Vector3;
        targetYaw: number;
        status: WorkerSnapshot['status'];
      }
    >
  >(new Map());

  // Smooth camera flight target (lerps smoothly instead of jarring snap!)
  const camTransitionRef = useRef<{
    active: boolean;
    pos: THREE.Vector3;
    target: THREE.Vector3;
    fov: number;
  }>({
    active: false,
    pos: new THREE.Vector3(),
    target: new THREE.Vector3(),
    fov: 50
  });

  const activeOpenRef = useRef<Set<string>>(activeOpenContainers);
  const containersRef = useRef<ContainerSnapshot[]>(containers);
  const onSelectRef = useRef(onSelectContainer);
  const ambientRef = useRef(ambientPreview);

  useEffect(() => {
    activeOpenRef.current = activeOpenContainers;
  }, [activeOpenContainers]);

  useEffect(() => {
    containersRef.current = containers;
  }, [containers]);

  useEffect(() => {
    onSelectRef.current = onSelectContainer;
  }, [onSelectContainer]);

  useEffect(() => {
    ambientRef.current = ambientPreview;
  }, [ambientPreview]);

  // Trigger smooth camera choreography whenever cameraMode or reset changes
  useEffect(() => {
    const pose = cameraMode === 'point_x' ? blueprint.pointX : blueprint.topDownCamera;
    camTransitionRef.current = {
      active: true,
      pos: new THREE.Vector3(pose.position.x, pose.position.y, pose.position.z),
      target: new THREE.Vector3(pose.target.x, pose.target.y, pose.target.z),
      fov: pose.fov
    };
  }, [cameraMode, cameraResetNonce, blueprint]);

  // Initialize Three.js WebGL stage once per blueprint origin
  useEffect(() => {
    const containerEl = mountRef.current;
    if (!containerEl) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0c0b0a');
    scene.fog = new THREE.Fog('#0c0b0a', 30, 72);
    sceneRef.current = scene;

    const width = containerEl.clientWidth || window.innerWidth;
    const height = containerEl.clientHeight || window.innerHeight;

    const camera = new THREE.PerspectiveCamera(blueprint.pointX.fov, width / height, 0.1, 140);
    camera.position.set(
      blueprint.pointX.position.x,
      blueprint.pointX.position.y,
      blueprint.pointX.position.z
    );
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    containerEl.innerHTML = '';
    containerEl.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(
      blueprint.pointX.target.x,
      blueprint.pointX.target.y,
      blueprint.pointX.target.z
    );
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.maxDistance = 42;
    controls.minDistance = 4.5;
    controls.maxPolarAngle = Math.PI / 2 - 0.04;
    controls.update();
    controlsRef.current = controls;

    // Cancel smooth camera flight if user starts dragging manually
    const onControlStart = () => {
      camTransitionRef.current.active = false;
    };
    controls.addEventListener('start', onControlStart);

    // Warm museum-diorama studio lighting
    const hemi = new THREE.HemisphereLight('#fff6eb', '#1c1917', 0.95);
    const keyLight = new THREE.DirectionalLight('#fff2df', 1.1);
    keyLight.position.set(
      blueprint.origin.x + blueprint.width + 10,
      blueprint.origin.y + 20,
      blueprint.origin.z + blueprint.depth + 12
    );
    const rimLight = new THREE.DirectionalLight('#fb923c', 0.32);
    rimLight.position.set(
      blueprint.origin.x - 12,
      blueprint.origin.y + 8,
      blueprint.origin.z - 8
    );
    // Warm interior lantern glow inside the warehouse
    const innerGlow = new THREE.PointLight('#fed7aa', 0.9, 22, 1.5);
    innerGlow.position.set(
      blueprint.origin.x + blueprint.width / 2,
      blueprint.origin.y + 4.2,
      blueprint.origin.z + blueprint.depth / 2
    );
    scene.add(hemi, keyLight, rimLight, innerGlow);

    // Subtle architectural world floor grid fading into obsidian fog
    const grid = new THREE.GridHelper(64, 64, '#292524', '#171513');
    grid.position.set(
      blueprint.origin.x + blueprint.width / 2,
      blueprint.origin.y - 0.02,
      blueprint.origin.z + blueprint.depth / 2
    );
    scene.add(grid);

    const blocksGroup = new THREE.Group();
    scene.add(blocksGroup);
    blocksGroupRef.current = blocksGroup;
    blockMeshesRef.current.clear();
    chestLidsRef.current.clear();
    containerHitTargetsRef.current = [];
    workerVisualsRef.current.clear();

    // Selected container crimson highlight frame
    const highlightMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1.12, 1.12, 1.12),
      new THREE.MeshBasicMaterial({
        color: '#ef4444',
        wireframe: true,
        transparent: true,
        opacity: 0.92
      })
    );
    highlightMesh.visible = false;
    scene.add(highlightMesh);
    highlightMeshRef.current = highlightMesh;

    // Hover container warm-white highlight frame
    const hoverMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1.06, 1.06, 1.06),
      new THREE.MeshBasicMaterial({
        color: '#faf5eb',
        wireframe: true,
        transparent: true,
        opacity: 0.55
      })
    );
    hoverMesh.visible = false;
    scene.add(hoverMesh);
    hoverMeshRef.current = hoverMesh;

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const findHitContainerId = (clientX: number, clientY: number): string | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(containerHitTargetsRef.current, true);
      if (hits.length === 0) return null;
      let obj: THREE.Object3D | null = hits[0].object;
      while (obj) {
        if (typeof obj.userData?.containerId === 'string') {
          return obj.userData.containerId;
        }
        obj = obj.parent;
      }
      return null;
    };

    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (ambientRef.current) return;
      const cid = findHitContainerId(e.clientX, e.clientY);
      if (!cid) {
        hoverMesh.visible = false;
        renderer.domElement.style.cursor = 'grab';
        setHovered((prev) => (prev ? null : prev));
        return;
      }
      const snap = containersRef.current.find((c) => c.id === cid);
      if (snap) {
        hoverMesh.position.set(snap.pos.x + 0.5, snap.pos.y + 0.5, snap.pos.z + 0.5);
        hoverMesh.visible = true;
        renderer.domElement.style.cursor = 'pointer';
        setHovered({
          id: snap.id,
          label: snap.label,
          blockKind: snap.blockKind,
          usedSlots: snap.usedSlots,
          x: e.clientX,
          y: e.clientY
        });
      }
    };

    const onPointerLeave = () => {
      hoverMesh.visible = false;
      setHovered(null);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (ambientRef.current) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
      const cid = findHitContainerId(e.clientX, e.clientY);
      if (cid) {
        onSelectRef.current?.(cid);
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    const resizeObserver = new ResizeObserver(() => {
      if (!containerEl) return;
      const w = containerEl.clientWidth || window.innerWidth;
      const h = containerEl.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(containerEl);

    let animId = 0;
    const clock = new THREE.Clock();

    const animate = () => {
      animId = requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.1);
      const elapsed = clock.elapsedTime;

      // Ambient slow orbit when on landing screen
      if (ambientRef.current) {
        const angle = Math.sin(elapsed * 0.22) * 0.32;
        const cx = blueprint.origin.x + blueprint.width / 2;
        const cz = blueprint.origin.z + blueprint.depth / 2;
        camera.position.set(
          cx + Math.sin(angle) * 16,
          blueprint.origin.y + 7.2,
          cz + Math.cos(angle) * 15
        );
        controls.target.set(cx, blueprint.origin.y + 1.8, cz);
      } else if (camTransitionRef.current.active) {
        const t = Math.min(1, dt * 6.5);
        camera.position.lerp(camTransitionRef.current.pos, t);
        controls.target.lerp(camTransitionRef.current.target, t);
        if (Math.abs(camera.fov - camTransitionRef.current.fov) > 0.05) {
          camera.fov += (camTransitionRef.current.fov - camera.fov) * t;
          camera.updateProjectionMatrix();
        }
        if (
          camera.position.distanceTo(camTransitionRef.current.pos) < 0.05 &&
          controls.target.distanceTo(camTransitionRef.current.target) < 0.05
        ) {
          camTransitionRef.current.active = false;
        }
      }

      // Smoothly animate Minecraft workers from real 20Hz Mineflayer walking coordinates
      for (const wv of workerVisualsRef.current.values()) {
        const prevPos = wv.root.position.clone();
        const distToTarget = prevPos.distanceTo(wv.targetPos);
        // Smooth follow without snapping; crisp walking stride proportional to real speed
        const followRate = distToTarget > 4 ? 14 : 16;
        wv.root.position.lerp(wv.targetPos, Math.min(1, dt * followRate));
        const stepDist = prevPos.distanceTo(wv.root.position);
        const speed = dt > 0 ? stepDist / dt : 0;

        // If moving, orient body smoothly along direction of travel; otherwise face real Minecraft yaw
        let desiredYaw = wv.targetYaw + Math.PI;
        if (distToTarget > 0.15 && wv.status === 'moving') {
          desiredYaw = Math.atan2(
            wv.targetPos.x - prevPos.x,
            wv.targetPos.z - prevPos.z
          );
        }
        const diff = ((desiredYaw - wv.root.rotation.y + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
        wv.root.rotation.y += diff * Math.min(1, dt * 14);

        const isMoving = speed > 0.35 || (wv.status === 'moving' && distToTarget > 0.08);
        const swing = isMoving ? Math.sin(elapsed * 11) * 0.62 : 0;
        wv.leftLeg.rotation.x += (swing - wv.leftLeg.rotation.x) * Math.min(1, dt * 18);
        wv.rightLeg.rotation.x += (-swing - wv.rightLeg.rotation.x) * Math.min(1, dt * 18);
        const armTarget =
          wv.status === 'operating' || wv.status === 'building'
            ? -1.05 + Math.sin(elapsed * 16) * 0.32
            : -swing * 0.55;
        wv.rightArm.rotation.x += (armTarget - wv.rightArm.rotation.x) * Math.min(1, dt * 18);
      }

      // Animate hinged chest lids strictly from real container_opened events
      for (const [cid, lid] of chestLidsRef.current.entries()) {
        const targetAngle = activeOpenRef.current.has(cid) ? -Math.PI / 2.5 : 0;
        lid.rotation.x += (targetAngle - lid.rotation.x) * Math.min(1, dt * 14);
      }

      if (highlightMesh.visible) {
        const pulse = 1 + Math.sin(elapsed * 4.5) * 0.035;
        highlightMesh.scale.set(pulse, pulse, pulse);
      }

      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(animId);
      resizeObserver.disconnect();
      controls.removeEventListener('start', onControlStart);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      controls.dispose();
      renderer.dispose();
    };
  }, [blueprint]);

  // Incrementally sync real placed blocks into 3D scene
  useEffect(() => {
    const group = blocksGroupRef.current;
    if (!group) return;

    const containerPosLookup = new Map<string, string>();
    for (const c of blueprint.containers) {
      containerPosLookup.set(`${c.pos.x},${c.pos.y},${c.pos.z}`, c.id);
    }

    const boxGeo = new THREE.BoxGeometry(1, 1, 1);

    for (const blk of placedBlocks) {
      const key = `${blk.x},${blk.y},${blk.z}`;
      if (blockMeshesRef.current.has(key)) continue;

      const containerId = containerPosLookup.get(key);

      if (blk.block === 'chest' && containerId) {
        const chestRoot = new THREE.Group();
        chestRoot.position.set(blk.x + 0.5, blk.y, blk.z + 0.5);
        chestRoot.userData = { containerId };

        const rotY =
          blk.facing === 'south'
            ? 0
            : blk.facing === 'north'
              ? Math.PI
              : blk.facing === 'east'
                ? Math.PI / 2
                : -Math.PI / 2;
        chestRoot.rotation.y = rotY;

        const frontMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('chest_front'), roughness: 0.72 });
        const sideMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('chest_side'), roughness: 0.72 });
        const topMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('chest_top'), roughness: 0.72 });

        const baseMaterials = [sideMat, sideMat, topMat, topMat, frontMat, sideMat];
        const baseMesh = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.58, 0.88), baseMaterials);
        baseMesh.position.y = 0.29;
        baseMesh.userData = { containerId };
        chestRoot.add(baseMesh);

        const lidPivot = new THREE.Group();
        lidPivot.position.set(0, 0.58, -0.44);
        const lidMesh = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.28, 0.88), baseMaterials);
        lidMesh.position.set(0, 0.14, 0.44);
        lidMesh.userData = { containerId };
        lidPivot.add(lidMesh);
        chestRoot.add(lidPivot);

        chestLidsRef.current.set(containerId, lidPivot);
        containerHitTargetsRef.current.push(chestRoot);
        group.add(chestRoot);
        blockMeshesRef.current.set(key, chestRoot);
        continue;
      }

      if (blk.block === 'barrel' && containerId) {
        const sideMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('barrel_side'), roughness: 0.78 });
        const topMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('barrel_top'), roughness: 0.78 });
        const barrelMaterials = [sideMat, sideMat, topMat, topMat, sideMat, sideMat];
        const mesh = new THREE.Mesh(boxGeo, barrelMaterials);
        mesh.position.set(blk.x + 0.5, blk.y + 0.5, blk.z + 0.5);
        mesh.userData = { containerId };
        containerHitTargetsRef.current.push(mesh);
        group.add(mesh);
        blockMeshesRef.current.set(key, mesh);
        continue;
      }

      const tex = getBlockTexture(blk.block);
      const isLight = blk.block === 'sea_lantern';
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: isLight ? 0.25 : 0.85,
        emissive: isLight ? new THREE.Color('#a5f3fc') : new THREE.Color('#000000'),
        emissiveIntensity: isLight ? 0.55 : 0
      });
      const mesh = new THREE.Mesh(boxGeo, mat);
      mesh.position.set(blk.x + 0.5, blk.y + 0.5, blk.z + 0.5);
      group.add(mesh);
      blockMeshesRef.current.set(key, mesh);
    }
  }, [placedBlocks, blueprint]);

  // Sync live Mineflayer workers into 3D scene
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    const seen = new Set<string>();
    workers.forEach((w, idx) => {
      if (w.status === 'disconnected') return;
      seen.add(w.id);

      let vis = workerVisualsRef.current.get(w.id);
      if (!vis) {
        const built = buildWorkerMesh(w.username, WORKER_COLORS[idx % WORKER_COLORS.length]);
        built.root.position.set(w.pos.x, w.pos.y, w.pos.z);
        scene.add(built.root);
        vis = {
          ...built,
          targetPos: new THREE.Vector3(w.pos.x, w.pos.y, w.pos.z),
          targetYaw: w.yaw,
          status: w.status
        };
        workerVisualsRef.current.set(w.id, vis);
      }
      vis.targetPos.set(w.pos.x, w.pos.y, w.pos.z);
      vis.targetYaw = w.yaw;
      vis.status = w.status;
      vis.heldMesh.visible = Boolean(w.heldItem);
    });

    for (const [id, vis] of workerVisualsRef.current.entries()) {
      if (!seen.has(id)) {
        scene.remove(vis.root);
        workerVisualsRef.current.delete(id);
      }
    }
  }, [workers]);

  // Sync selected container highlight
  useEffect(() => {
    const hm = highlightMeshRef.current;
    if (!hm) return;
    if (!selectedContainerId) {
      hm.visible = false;
      return;
    }
    const spec = containers.find((c) => c.id === selectedContainerId);
    if (!spec) {
      hm.visible = false;
      return;
    }
    hm.position.set(spec.pos.x + 0.5, spec.pos.y + 0.5, spec.pos.z + 0.5);
    hm.visible = true;
  }, [selectedContainerId, containers]);

  return (
    <div className="relative h-full w-full">
      <div ref={mountRef} className="h-full w-full" />

      {/* Subtle hover tooltip anchored to cursor when pointing at a 3D chest/barrel */}
      {hovered && !ambientPreview && (
        <div
          className="hud-glass pointer-events-none fixed z-30 -translate-x-1/2 -translate-y-full rounded-lg px-2.5 py-1.5 text-xs"
          style={{ left: hovered.x, top: hovered.y - 14 }}
        >
          <div className="flex items-center gap-2 font-mono font-medium text-[#f5f0e8]">
            <span>{hovered.label}</span>
            <span className="text-[10px] text-[#a8a095]">{hovered.usedSlots}/27</span>
          </div>
          <div className="text-[10px] text-[#9b9286]">
            Click to inspect {hovered.blockKind}
          </div>
        </div>
      )}
    </div>
  );
}
