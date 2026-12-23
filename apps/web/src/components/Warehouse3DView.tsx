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
import {
  getBlockTexture,
  getEntityTexture,
  getItemTexture,
  tickAnimatedBlockTextures
} from '@/lib/textures';
import {
  buildOfficialMinecraftChest,
  buildOfficialMinecraftPlayer,
  type MinecraftPlayerRig
} from '@/lib/mcModels';
import { mcAudio } from '@/lib/mcAudio';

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

const WORKER_ACCENTS = ['#ef4444', '#10b981', '#f59e0b', '#a855f7'];
const WORKER_SKINS = ['player_steve', 'player_kai', 'player_ari', 'player_makena'];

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
        rig: MinecraftPlayerRig;
        targetPos: THREE.Vector3;
        targetYaw: number;
        status: WorkerSnapshot['status'];
        heldItem: string | null;
        stepAccum: number;
      }
    >
  >(new Map());

  const camTransitionRef = useRef<{
    active: boolean;
    pos: THREE.Vector3;
    target: THREE.Vector3;
    fov: number;
  }>({
    active: false,
    pos: new THREE.Vector3(),
    target: new THREE.Vector3(),
    fov: 46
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
    scene.fog = new THREE.Fog('#0c0b0a', 30, 74);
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
    renderer.toneMappingExposure = 1.06;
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

    const onControlStart = () => {
      camTransitionRef.current.active = false;
    };
    controls.addEventListener('start', onControlStart);

    // Warm museum-diorama studio lighting
    const hemi = new THREE.HemisphereLight('#fff7ed', '#1c1917', 0.98);
    const keyLight = new THREE.DirectionalLight('#fff3e2', 1.12);
    keyLight.position.set(
      blueprint.origin.x + blueprint.width + 10,
      blueprint.origin.y + 20,
      blueprint.origin.z + blueprint.depth + 12
    );
    const rimLight = new THREE.DirectionalLight('#fb923c', 0.28);
    rimLight.position.set(
      blueprint.origin.x - 12,
      blueprint.origin.y + 8,
      blueprint.origin.z - 8
    );
    const innerGlow = new THREE.PointLight('#fed7aa', 0.85, 22, 1.5);
    innerGlow.position.set(
      blueprint.origin.x + blueprint.width / 2,
      blueprint.origin.y + 4.2,
      blueprint.origin.z + blueprint.depth / 2
    );
    scene.add(hemi, keyLight, rimLight, innerGlow);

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

    const highlightMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1.08, 1.08, 1.08),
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

    const hoverMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1.04, 1.04, 1.04),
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
      mcAudio.unlock();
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

    // Must be `click`, not `pointerup`: the inventory <dialog> light-dismisses on pointerup, so
    // opening it there closes it again within the same left click.
    const onClick = (e: MouseEvent) => {
      if (ambientRef.current) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
      const cid = findHitContainerId(e.clientX, e.clientY);
      if (cid) {
        void mcAudio.play('ui_click', { volume: 0.25 });
        onSelectRef.current?.(cid);
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);
    renderer.domElement.addEventListener('click', onClick);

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

      // Animate official multi-frame Minecraft textures (e.g., sea_lantern)
      tickAnimatedBlockTextures(elapsed);

      if (ambientRef.current) {
        const angle = Math.sin(elapsed * 0.22) * 0.32;
        const cx = blueprint.origin.x + blueprint.width / 2;
        const cz = blueprint.origin.z + blueprint.depth / 2;
        camera.position.set(
          cx + Math.sin(angle) * 16.5,
          blueprint.origin.y + 6.4,
          cz + Math.cos(angle) * 15.5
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

      // Smoothly animate official Minecraft player rigs from real 20Hz Mineflayer walking coordinates
      for (const wv of workerVisualsRef.current.values()) {
        const { rig } = wv;
        const prevPos = rig.root.position.clone();
        const distToTarget = prevPos.distanceTo(wv.targetPos);
        const followRate = distToTarget > 4 ? 14 : 16;
        rig.root.position.lerp(wv.targetPos, Math.min(1, dt * followRate));
        const stepDist = prevPos.distanceTo(rig.root.position);
        const speed = dt > 0 ? stepDist / dt : 0;

        // Play subtle authentic stone footsteps synchronized to actual walking distance!
        if (!ambientRef.current && stepDist > 0.01 && stepDist < 1.5) {
          wv.stepAccum += stepDist;
          if (wv.stepAccum >= 1.55) {
            wv.stepAccum = 0;
            void mcAudio.play('step_stone', { volume: 0.12, minIntervalMs: 180 });
          }
        }

        let desiredYaw = wv.targetYaw + Math.PI;
        if (distToTarget > 0.15 && wv.status === 'moving') {
          desiredYaw = Math.atan2(
            wv.targetPos.x - prevPos.x,
            wv.targetPos.z - prevPos.z
          );
        }
        const diff = ((desiredYaw - rig.root.rotation.y + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
        rig.root.rotation.y += diff * Math.min(1, dt * 14);

        const isMoving = speed > 0.35 || (wv.status === 'moving' && distToTarget > 0.08);
        const swing = isMoving ? Math.sin(elapsed * 11) * 0.65 : 0;
        rig.leftLegPivot.rotation.x += (swing - rig.leftLegPivot.rotation.x) * Math.min(1, dt * 18);
        rig.rightLegPivot.rotation.x += (-swing - rig.rightLegPivot.rotation.x) * Math.min(1, dt * 18);
        rig.leftArmPivot.rotation.x += (-swing * 0.6 - rig.leftArmPivot.rotation.x) * Math.min(1, dt * 18);

        const rightArmTarget =
          wv.status === 'operating' || wv.status === 'building'
            ? -1.05 + Math.sin(elapsed * 16) * 0.35
            : swing * 0.6;
        rig.rightArmPivot.rotation.x += (rightArmTarget - rig.rightArmPivot.rotation.x) * Math.min(1, dt * 18);
      }

      // Animate authentic Minecraft chest lids strictly from real container_opened events
      for (const [cid, lid] of chestLidsRef.current.entries()) {
        const targetAngle = activeOpenRef.current.has(cid) ? -Math.PI / 2.2 : 0;
        lid.rotation.x += (targetAngle - lid.rotation.x) * Math.min(1, dt * 14);
      }

      if (highlightMesh.visible) {
        const pulse = 1 + Math.sin(elapsed * 4.5) * 0.03;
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
      renderer.domElement.removeEventListener('click', onClick);
      controls.dispose();
      renderer.dispose();
    };
  }, [blueprint]);

  // Incrementally sync real placed blocks with authentic Minecraft textures & models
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
        const chestTex = getEntityTexture('chest_normal', '#9c6b30');
        const { root: chestRoot, lidPivot } = buildOfficialMinecraftChest(chestTex, containerId);
        chestRoot.position.set(blk.x + 0.5, blk.y, blk.z + 0.5);

        const rotY =
          blk.facing === 'south'
            ? 0
            : blk.facing === 'north'
              ? Math.PI
              : blk.facing === 'east'
                ? Math.PI / 2
                : -Math.PI / 2;
        chestRoot.rotation.y = rotY;

        chestLidsRef.current.set(containerId, lidPivot);
        containerHitTargetsRef.current.push(chestRoot);
        group.add(chestRoot);
        blockMeshesRef.current.set(key, chestRoot);
        continue;
      }

      if (blk.block === 'barrel' && containerId) {
        const sideMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('barrel_side'), roughness: 0.78 });
        const topMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('barrel_top'), roughness: 0.78 });
        const botMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('barrel_bottom'), roughness: 0.78 });
        // Orient barrel opening lid toward facing direction (west into room!)
        const barrelMaterials =
          blk.facing === 'west'
            ? [botMat, topMat, sideMat, sideMat, sideMat, sideMat]
            : [sideMat, sideMat, topMat, botMat, sideMat, sideMat];
        const mesh = new THREE.Mesh(boxGeo, barrelMaterials);
        mesh.position.set(blk.x + 0.5, blk.y + 0.5, blk.z + 0.5);
        mesh.userData = { containerId };
        containerHitTargetsRef.current.push(mesh);
        group.add(mesh);
        blockMeshesRef.current.set(key, mesh);
        continue;
      }

      if (blk.block === 'quartz_block') {
        const sideMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('quartz_block_side'), roughness: 0.8 });
        const topMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('quartz_block_top'), roughness: 0.8 });
        const botMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('quartz_block_bottom'), roughness: 0.8 });
        const mesh = new THREE.Mesh(boxGeo, [sideMat, sideMat, topMat, botMat, sideMat, sideMat]);
        mesh.position.set(blk.x + 0.5, blk.y + 0.5, blk.z + 0.5);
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
        emissiveIntensity: isLight ? 0.5 : 0
      });
      const mesh = new THREE.Mesh(boxGeo, mat);
      mesh.position.set(blk.x + 0.5, blk.y + 0.5, blk.z + 0.5);
      group.add(mesh);
      blockMeshesRef.current.set(key, mesh);
    }
  }, [placedBlocks, blueprint]);

  // Sync live Mineflayer workers with official Steve / Kai / Ari / Makena Minecraft skins
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    const seen = new Set<string>();
    workers.forEach((w, idx) => {
      if (w.status === 'disconnected') return;
      seen.add(w.id);

      let vis = workerVisualsRef.current.get(w.id);
      if (!vis) {
        const skinTex = getEntityTexture(WORKER_SKINS[idx % WORKER_SKINS.length], '#64748b');
        const tag = makeNametagSprite(w.username, WORKER_ACCENTS[idx % WORKER_ACCENTS.length]);
        const rig = buildOfficialMinecraftPlayer(skinTex, tag);
        rig.root.position.set(w.pos.x, w.pos.y, w.pos.z);
        scene.add(rig.root);
        vis = {
          rig,
          targetPos: new THREE.Vector3(w.pos.x, w.pos.y, w.pos.z),
          targetYaw: w.yaw,
          status: w.status,
          heldItem: null,
          stepAccum: 0
        };
        workerVisualsRef.current.set(w.id, vis);
      }

      vis.targetPos.set(w.pos.x, w.pos.y, w.pos.z);
      vis.targetYaw = w.yaw;
      vis.status = w.status;

      if (w.heldItem !== vis.heldItem) {
        vis.heldItem = w.heldItem;
        if (w.heldItem) {
          const itemMat = vis.rig.heldMesh.material as THREE.MeshBasicMaterial;
          itemMat.map = getItemTexture(w.heldItem);
          itemMat.needsUpdate = true;
          vis.rig.heldMesh.visible = true;
        } else {
          vis.rig.heldMesh.visible = false;
        }
      }
    });

    for (const [id, vis] of workerVisualsRef.current.entries()) {
      if (!seen.has(id)) {
        scene.remove(vis.rig.root);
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
