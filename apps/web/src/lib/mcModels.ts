import * as THREE from 'three';

interface FaceRect {
  x: number;
  y: number;
  w: number;
  h: number;
  flipY?: boolean;
  flipX?: boolean;
}

interface BoxUVSpec {
  posX: FaceRect; // +X face (viewer's right when looking at -Z, model's left when facing +Z)
  negX: FaceRect; // -X face (model's right when facing +Z)
  posY: FaceRect; // +Y face (top)
  negY: FaceRect; // -Y face (bottom)
  posZ: FaceRect; // +Z face (front)
  negZ: FaceRect; // -Z face (back)
}

/**
 * Creates a Three.js BoxGeometry with exact pixel-accurate Minecraft UV rectangles
 * on all 6 faces (`texW x texH`, pixel origin at top-left).
 */
export function createUVBoxGeometry(
  width: number,
  height: number,
  depth: number,
  uvs: BoxUVSpec,
  texW = 64,
  texH = 64
): THREE.BoxGeometry {
  const geo = new THREE.BoxGeometry(width, height, depth);
  const uvAttr = geo.attributes.uv as THREE.BufferAttribute;

  const faces: FaceRect[] = [uvs.posX, uvs.negX, uvs.posY, uvs.negY, uvs.posZ, uvs.negZ];

  // Small inset (0.04px) prevents mip/rounding bleeding across adjacent atlas faces
  const eps = 0.04;
  faces.forEach((f, idx) => {
    let u0 = (f.x + eps) / texW;
    let u1 = (f.x + f.w - eps) / texW;
    let vTop = 1 - (f.y + eps) / texH;
    let vBot = 1 - (f.y + f.h - eps) / texH;

    if (f.flipX) [u0, u1] = [u1, u0];
    if (f.flipY) [vTop, vBot] = [vBot, vTop];

    const base = idx * 4;
    uvAttr.setXY(base + 0, u0, vTop);
    uvAttr.setXY(base + 1, u1, vTop);
    uvAttr.setXY(base + 2, u0, vBot);
    uvAttr.setXY(base + 3, u1, vBot);
  });

  uvAttr.needsUpdate = true;
  return geo;
}

/**
 * Standard Minecraft 64x64 BoxModel UV unfolding for a part facing +Z.
 */
function mcSkinPartUV(u: number, v: number, w: number, h: number, d: number): BoxUVSpec {
  return {
    posY: { x: u + d, y: v, w, h: d },
    negY: { x: u + d + w, y: v, w, h: d, flipY: true },
    negX: { x: u, y: v + d, w: d, h },
    posZ: { x: u + d, y: v + d, w, h },
    posX: { x: u + d + w, y: v + d, w: d, h },
    negZ: { x: u + d + w + d, y: v + d, w, h }
  };
}

/**
 * Builds an authentic Vanilla Minecraft 1.20.4 Chest 3D model (14x14x14 voxel proportions,
 * 0.875 units wide) with exact `entity/chest/normal.png` UV mapping and a 3D protruding latch!
 */
export function buildOfficialMinecraftChest(
  chestTexture: THREE.Texture,
  containerId: string
): {
  root: THREE.Group;
  lidPivot: THREE.Group;
} {
  const mat = new THREE.MeshStandardMaterial({
    map: chestTexture,
    roughness: 0.72,
    metalness: 0.05
  });

  const root = new THREE.Group();
  root.userData = { containerId };

  // Base: 14 x 10 x 14 px (0.875 x 0.625 x 0.875 blocks)
  const baseGeo = createUVBoxGeometry(
    14 / 16,
    10 / 16,
    14 / 16,
    {
      posY: { x: 14, y: 19, w: 14, h: 14 }, // Dark recessed inside when lid opens!
      negY: { x: 28, y: 19, w: 14, h: 14 },
      negX: { x: 0, y: 33, w: 14, h: 10, flipY: true },
      posZ: { x: 14, y: 33, w: 14, h: 10, flipY: true },
      posX: { x: 28, y: 33, w: 14, h: 10, flipY: true },
      negZ: { x: 42, y: 33, w: 14, h: 10, flipY: true }
    },
    64,
    64
  );
  const baseMesh = new THREE.Mesh(baseGeo, mat);
  baseMesh.position.y = 5 / 16;
  baseMesh.userData = { containerId };
  root.add(baseMesh);

  // Hinged Lid Pivot at back edge (y = 9/16, z = -7/16)
  const lidPivot = new THREE.Group();
  lidPivot.position.set(0, 9 / 16, -7 / 16);

  // Lid: 14 x 5 x 14 px (0.875 x 0.3125 x 0.875 blocks)
  const lidGeo = createUVBoxGeometry(
    14 / 16,
    5 / 16,
    14 / 16,
    {
      posY: { x: 28, y: 0, w: 14, h: 14 }, // Top oak lid
      negY: { x: 14, y: 0, w: 14, h: 14 }, // Dark underside of lid
      negX: { x: 0, y: 14, w: 14, h: 5, flipY: true },
      posZ: { x: 14, y: 14, w: 14, h: 5, flipY: true },
      posX: { x: 28, y: 14, w: 14, h: 5, flipY: true },
      negZ: { x: 42, y: 14, w: 14, h: 5, flipY: true }
    },
    64,
    64
  );
  const lidMesh = new THREE.Mesh(lidGeo, mat);
  lidMesh.position.set(0, 2.5 / 16, 7 / 16);
  lidMesh.userData = { containerId };
  lidPivot.add(lidMesh);

  // Authentic 3D protruding Chest Latch Knob: 2 x 4 x 1 px
  const latchGeo = createUVBoxGeometry(
    2 / 16,
    4 / 16,
    1 / 16,
    {
      posY: { x: 1, y: 0, w: 2, h: 1 },
      negY: { x: 3, y: 0, w: 2, h: 1 },
      negX: { x: 0, y: 1, w: 1, h: 4 },
      posZ: { x: 1, y: 1, w: 2, h: 4 },
      posX: { x: 3, y: 1, w: 1, h: 4 },
      negZ: { x: 4, y: 1, w: 2, h: 4 }
    },
    64,
    64
  );
  const latchMesh = new THREE.Mesh(latchGeo, mat);
  latchMesh.position.set(0, 0, 14.5 / 16);
  latchMesh.userData = { containerId };
  lidPivot.add(latchMesh);

  root.add(lidPivot);
  return { root, lidPivot };
}

export interface MinecraftPlayerRig {
  root: THREE.Group;
  leftLegPivot: THREE.Group;
  rightLegPivot: THREE.Group;
  leftArmPivot: THREE.Group;
  rightArmPivot: THREE.Group;
  heldMesh: THREE.Mesh;
}

/**
 * Builds an authentic Vanilla Minecraft 1.20.4 Player Model (exact 64x64 skin UV mapping
 * for Steve / Kai / Ari / Makena, with shoulder/hip joint pivots and outer hat/jacket layers).
 */
export function buildOfficialMinecraftPlayer(
  skinTexture: THREE.Texture,
  nametagSprite: THREE.Sprite
): MinecraftPlayerRig {
  const px = 0.05625; // 32px tall = 1.80 blocks exact Minecraft Steve height
  const baseMat = new THREE.MeshStandardMaterial({
    map: skinTexture,
    roughness: 0.82,
    metalness: 0.02
  });
  const overlayMat = new THREE.MeshStandardMaterial({
    map: skinTexture,
    transparent: true,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
    roughness: 0.82
  });

  const root = new THREE.Group();

  // Head (8x8x8) + Hat layer (8.6x8.6x8.6)
  const head = new THREE.Mesh(
    createUVBoxGeometry(8 * px, 8 * px, 8 * px, mcSkinPartUV(0, 0, 8, 8, 8)),
    baseMat
  );
  head.position.y = 28 * px;
  root.add(head);

  const hat = new THREE.Mesh(
    createUVBoxGeometry(8.6 * px, 8.6 * px, 8.6 * px, mcSkinPartUV(32, 0, 8, 8, 8)),
    overlayMat
  );
  hat.position.y = 28 * px;
  root.add(hat);

  // Body / Torso (8x12x4) + Jacket layer
  const body = new THREE.Mesh(
    createUVBoxGeometry(8 * px, 12 * px, 4 * px, mcSkinPartUV(16, 16, 8, 12, 4)),
    baseMat
  );
  body.position.y = 18 * px;
  root.add(body);

  const jacket = new THREE.Mesh(
    createUVBoxGeometry(8.5 * px, 12.5 * px, 4.5 * px, mcSkinPartUV(16, 32, 8, 12, 4)),
    overlayMat
  );
  jacket.position.y = 18 * px;
  root.add(jacket);

  // Right Arm (model's right = -X, pivoted cleanly at shoulder y = 22px)
  const rightArmPivot = new THREE.Group();
  rightArmPivot.position.set(-6 * px, 22 * px, 0);
  const rightArm = new THREE.Mesh(
    createUVBoxGeometry(4 * px, 12 * px, 4 * px, mcSkinPartUV(40, 16, 4, 12, 4)),
    baseMat
  );
  rightArm.position.y = -4 * px;
  rightArmPivot.add(rightArm);

  const rightSleeve = new THREE.Mesh(
    createUVBoxGeometry(4.4 * px, 12.4 * px, 4.4 * px, mcSkinPartUV(40, 32, 4, 12, 4)),
    overlayMat
  );
  rightSleeve.position.y = -4 * px;
  rightArmPivot.add(rightSleeve);

  // Held item sprite plane attached to right hand
  const heldMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.36, 0.36),
    new THREE.MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      alphaTest: 0.2,
      side: THREE.DoubleSide
    })
  );
  heldMesh.position.set(0, -9.2 * px, 3.2 * px);
  heldMesh.rotation.y = Math.PI / 5;
  heldMesh.visible = false;
  rightArmPivot.add(heldMesh);
  root.add(rightArmPivot);

  // Left Arm (model's left = +X, pivoted at shoulder y = 22px)
  const leftArmPivot = new THREE.Group();
  leftArmPivot.position.set(6 * px, 22 * px, 0);
  const leftArm = new THREE.Mesh(
    createUVBoxGeometry(4 * px, 12 * px, 4 * px, mcSkinPartUV(32, 48, 4, 12, 4)),
    baseMat
  );
  leftArm.position.y = -4 * px;
  leftArmPivot.add(leftArm);

  const leftSleeve = new THREE.Mesh(
    createUVBoxGeometry(4.4 * px, 12.4 * px, 4.4 * px, mcSkinPartUV(48, 48, 4, 12, 4)),
    overlayMat
  );
  leftSleeve.position.y = -4 * px;
  leftArmPivot.add(leftSleeve);
  root.add(leftArmPivot);

  // Right Leg (-X, pivoted at hip y = 12px)
  const rightLegPivot = new THREE.Group();
  rightLegPivot.position.set(-2 * px, 12 * px, 0);
  const rightLeg = new THREE.Mesh(
    createUVBoxGeometry(4 * px, 12 * px, 4 * px, mcSkinPartUV(0, 16, 4, 12, 4)),
    baseMat
  );
  rightLeg.position.y = -6 * px;
  rightLegPivot.add(rightLeg);

  const rightPants = new THREE.Mesh(
    createUVBoxGeometry(4.35 * px, 12.35 * px, 4.35 * px, mcSkinPartUV(0, 32, 4, 12, 4)),
    overlayMat
  );
  rightPants.position.y = -6 * px;
  rightLegPivot.add(rightPants);
  root.add(rightLegPivot);

  // Left Leg (+X, pivoted at hip y = 12px)
  const leftLegPivot = new THREE.Group();
  leftLegPivot.position.set(2 * px, 12 * px, 0);
  const leftLeg = new THREE.Mesh(
    createUVBoxGeometry(4 * px, 12 * px, 4 * px, mcSkinPartUV(16, 48, 4, 12, 4)),
    baseMat
  );
  leftLeg.position.y = -6 * px;
  leftLegPivot.add(leftLeg);

  const leftPants = new THREE.Mesh(
    createUVBoxGeometry(4.35 * px, 12.35 * px, 4.35 * px, mcSkinPartUV(0, 48, 4, 12, 4)),
    overlayMat
  );
  leftPants.position.y = -6 * px;
  leftLegPivot.add(leftPants);
  root.add(leftLegPivot);

  nametagSprite.position.set(0, 2.24, 0);
  root.add(nametagSprite);

  return {
    root,
    leftLegPivot,
    rightLegPivot,
    leftArmPivot,
    rightArmPivot,
    heldMesh
  };
}
