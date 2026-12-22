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

interface Warehouse3DViewProps {
  blueprint: RoomBlueprint;
  placedBlocks: PlacedBlockSnapshot[];
  containers: ContainerSnapshot[];
  workers: WorkerSnapshot[];
  selectedContainerId: string | null;
  activeOpenContainers: Set<string>;
  onSelectContainer: (containerId: string) => void;
}

type CameraMode = 'point_x' | 'top_down';

const WORKER_COLORS = ['#06b6d4', '#10b981', '#f59e0b', '#ec4899'];

function makeNametagSprite(label: string, accent: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
  ctx.fillRect(8, 12, 240, 40);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 12, 240, 40);
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 24px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 128, 33);

  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(1.8, 0.45, 1);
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

  const skinMat = new THREE.MeshStandardMaterial({ color: '#f1c27d', roughness: 0.8 });
  const shirtMat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.7 });
  const pantsMat = new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.85 });

  // Head
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.46, 0.46), skinMat);
  head.position.y = 1.52;
  root.add(head);

  // Eyes (facing +Z in local space)
  const eyeMat = new THREE.MeshBasicMaterial({ color: '#0f172a' });
  const leftEye = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.02), eyeMat);
  leftEye.position.set(-0.1, 1.54, 0.235);
  const rightEye = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.02), eyeMat);
  rightEye.position.set(0.1, 1.54, 0.235);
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
    new THREE.MeshStandardMaterial({ color: '#facc15', emissive: '#713f12', emissiveIntensity: 0.35 })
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

  // Nametag
  const tag = makeNametagSprite(username, colorHex);
  tag.position.set(0, 2.18, 0);
  root.add(tag);

  return { root, leftLeg, rightLeg, rightArm, heldMesh };
}

export function Warehouse3DView({
  blueprint,
  placedBlocks,
  containers,
  workers,
  selectedContainerId,
  activeOpenContainers,
  onSelectContainer
}: Warehouse3DViewProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [cameraMode, setCameraMode] = useState<CameraMode>('point_x');

  // Refs for imperative Three.js scene synchronization without recreating WebGL context
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const blocksGroupRef = useRef<THREE.Group | null>(null);
  const blockMeshesRef = useRef<Map<string, THREE.Object3D>>(new Map());
  const chestLidsRef = useRef<Map<string, THREE.Object3D>>(new Map());
  const containerHitTargetsRef = useRef<THREE.Object3D[]>([]);
  const highlightMeshRef = useRef<THREE.Mesh | null>(null);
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
  const activeOpenRef = useRef<Set<string>>(activeOpenContainers);
  const onSelectRef = useRef(onSelectContainer);

  useEffect(() => {
    activeOpenRef.current = activeOpenContainers;
  }, [activeOpenContainers]);

  useEffect(() => {
    onSelectRef.current = onSelectContainer;
  }, [onSelectContainer]);

  // Move camera to named preset
  const applyCameraPreset = (mode: CameraMode) => {
    setCameraMode(mode);
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    const pose = mode === 'point_x' ? blueprint.pointX : blueprint.topDownCamera;
    cam.position.set(pose.position.x, pose.position.y, pose.position.z);
    cam.fov = pose.fov;
    cam.updateProjectionMatrix();
    ctrl.target.set(pose.target.x, pose.target.y, pose.target.z);
    ctrl.update();
  };

  // Initialize Three.js scene once per blueprint origin
  useEffect(() => {
    const containerEl = mountRef.current;
    if (!containerEl) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#090d16');
    scene.fog = new THREE.Fog('#090d16', 28, 65);
    sceneRef.current = scene;

    const width = containerEl.clientWidth || 800;
    const height = containerEl.clientHeight || 480;

    const camera = new THREE.PerspectiveCamera(blueprint.pointX.fov, width / height, 0.1, 120);
    camera.position.set(
      blueprint.pointX.position.x,
      blueprint.pointX.position.y,
      blueprint.pointX.position.z
    );
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = false;
    containerEl.innerHTML = '';
    containerEl.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(
      blueprint.pointX.target.x,
      blueprint.pointX.target.y,
      blueprint.pointX.target.z
    );
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxDistance = 42;
    controls.minDistance = 4;
    controls.update();
    controlsRef.current = controls;

    // Warehouse lighting
    const ambient = new THREE.AmbientLight('#e2e8f0', 0.85);
    const keyLight = new THREE.DirectionalLight('#fff7ed', 0.95);
    keyLight.position.set(
      blueprint.origin.x + blueprint.width + 8,
      blueprint.origin.y + 18,
      blueprint.origin.z + blueprint.depth + 10
    );
    const fillLight = new THREE.DirectionalLight('#38bdf8', 0.35);
    fillLight.position.set(
      blueprint.origin.x - 10,
      blueprint.origin.y + 10,
      blueprint.origin.z - 6
    );
    scene.add(ambient, keyLight, fillLight);

    // Subtle ground grid outside the room for spatial depth
    const grid = new THREE.GridHelper(48, 48, '#1e293b', '#0f172a');
    grid.position.set(
      blueprint.origin.x + blueprint.width / 2,
      blueprint.origin.y - 0.01,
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

    // Selection highlight wireframe cube
    const highlightGeo = new THREE.BoxGeometry(1.12, 1.12, 1.12);
    const highlightMat = new THREE.MeshBasicMaterial({
      color: '#38bdf8',
      wireframe: true,
      transparent: true,
      opacity: 0.9
    });
    const highlightMesh = new THREE.Mesh(highlightGeo, highlightMat);
    highlightMesh.visible = false;
    scene.add(highlightMesh);
    highlightMeshRef.current = highlightMesh;

    // Click raycasting for inspecting chests/barrels
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
    };

    const onPointerUp = (e: PointerEvent) => {
      // Ignore orbit drags
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(containerHitTargetsRef.current, true);
      if (hits.length > 0) {
        let obj: THREE.Object3D | null = hits[0].object;
        while (obj) {
          if (typeof obj.userData?.containerId === 'string') {
            onSelectRef.current(obj.userData.containerId);
            break;
          }
          obj = obj.parent;
        }
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    const resizeObserver = new ResizeObserver(() => {
      if (!containerEl) return;
      const w = containerEl.clientWidth || 800;
      const h = containerEl.clientHeight || 480;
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

      // Smoothly animate Minecraft workers toward real Mineflayer coordinates
      for (const wv of workerVisualsRef.current.values()) {
        const prevPos = wv.root.position.clone();
        wv.root.position.lerp(wv.targetPos, Math.min(1, dt * 10));
        const movedDist = prevPos.distanceTo(wv.root.position);

        // Smooth yaw interpolation
        const diff = ((wv.targetYaw - wv.root.rotation.y + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
        wv.root.rotation.y += diff * Math.min(1, dt * 12);

        const isMoving = movedDist > 0.005 || wv.status === 'moving';
        const swing = isMoving ? Math.sin(elapsed * 12) * 0.55 : 0;
        wv.leftLeg.rotation.x = swing;
        wv.rightLeg.rotation.x = -swing;
        wv.rightArm.rotation.x =
          wv.status === 'operating' || wv.status === 'building'
            ? -0.9 + Math.sin(elapsed * 16) * 0.35
            : -swing * 0.5;
      }

      // Animate hinged chest lids based on real container_opened events
      for (const [cid, lid] of chestLidsRef.current.entries()) {
        const targetAngle = activeOpenRef.current.has(cid) ? -Math.PI / 2.6 : 0;
        lid.rotation.x += (targetAngle - lid.rotation.x) * Math.min(1, dt * 14);
      }

      if (highlightMesh.visible) {
        const pulse = 1 + Math.sin(elapsed * 5) * 0.04;
        highlightMesh.scale.set(pulse, pulse, pulse);
      }

      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(animId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      controls.dispose();
      renderer.dispose();
    };
  }, [blueprint]);

  // Incrementally sync real placed blocks into 3D scene (supports live building!)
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
        // Articulated 2-part Minecraft Chest with real hinged lid!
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

        const frontMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('chest_front'), roughness: 0.75 });
        const sideMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('chest_side'), roughness: 0.75 });
        const topMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('chest_top'), roughness: 0.75 });

        const baseMaterials = [sideMat, sideMat, topMat, topMat, frontMat, sideMat];
        const baseMesh = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.58, 0.88), baseMaterials);
        baseMesh.position.y = 0.29;
        baseMesh.userData = { containerId };
        chestRoot.add(baseMesh);

        // Hinged lid pivot at back edge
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
        const sideMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('barrel_side'), roughness: 0.8 });
        const topMat = new THREE.MeshStandardMaterial({ map: getBlockTexture('barrel_top'), roughness: 0.8 });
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
        roughness: isLight ? 0.3 : 0.85,
        emissive: isLight ? new THREE.Color('#67e8f9') : new THREE.Color('#000000'),
        emissiveIntensity: isLight ? 0.45 : 0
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
    <div className="relative h-full w-full overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
      <div ref={mountRef} className="h-full w-full cursor-grab active:cursor-grabbing" />

      {/* Camera & View Toolbar */}
      <div className="pointer-events-auto absolute left-3 top-3 flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900/90 p-1.5 backdrop-blur-sm">
        <button
          type="button"
          onClick={() => applyCameraPreset('point_x')}
          className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
            cameraMode === 'point_x'
              ? 'bg-cyan-500 text-slate-950'
              : 'text-slate-300 hover:bg-slate-800'
          }`}
        >
          Point X (Open Wall)
        </button>
        <button
          type="button"
          onClick={() => applyCameraPreset('top_down')}
          className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
            cameraMode === 'top_down'
              ? 'bg-cyan-500 text-slate-950'
              : 'text-slate-300 hover:bg-slate-800'
          }`}
        >
          Top-Down Blueprint
        </button>
      </div>

      {/* Live Worker Legend */}
      <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap gap-2">
        {workers.map((w, i) => (
          <div
            key={w.id}
            className="flex items-center gap-2 rounded-md border border-slate-700/80 bg-slate-900/90 px-2.5 py-1 text-xs text-slate-200 backdrop-blur-sm"
          >
            <span
              className="inline-block h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: WORKER_COLORS[i % WORKER_COLORS.length] }}
            />
            <span className="font-mono font-semibold">{w.username}</span>
            <span className="text-slate-400">{w.currentTask || w.status}</span>
          </div>
        ))}
      </div>

      {/* Hint badge */}
      <div className="pointer-events-none absolute right-3 top-3 rounded-md border border-slate-800 bg-slate-900/80 px-2.5 py-1 text-[11px] text-slate-400">
        Click any chest or barrel to inspect real Minecraft slots
      </div>
    </div>
  );
}
