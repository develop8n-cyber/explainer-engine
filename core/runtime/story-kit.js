/**
 * explainer-video · core/runtime/story-kit.js
 * Deterministic toy 3D story stage for templates/story3d:
 *  - procedural outdoor looks (flat-lit Lambert materials, no PMREM, no textures)
 *  - toy characters: person, fox, owl, bird (dot eyes, blinking, toggling mouth, 2-link leg IK)
 *  - actions walk_to / point / jump / appear / turn / fall / vanish / grow
 *  - camera shots wide / push_in / close / orbit / follow
 *  - looks meadow-day / forest-night / snow-dawn; props tree, bush, rock, sign, field,
 *    chest, key, lantern, door, hat
 *  - 2D dust, captions, chapter rail and reveal banner on top of the WebGL layer
 */

import * as THREE from "/node_modules/three/build/three.module.js";
import { clamp, lerp, Easing, createRng, hashSeed, smoothstep } from "./motion.js";
import { drawBokehDust } from "./cinema-fx.js";

export const COLOR_HEX = {
  red: "#E05252", orange: "#E8742C", gold: "#F2B33D", yellow: "#F4D35E", green: "#4FAE6B",
  teal: "#2A9D8F", blue: "#3B82F6", purple: "#8B5CF6", pink: "#F472B6", brown: "#8B5E3C",
  grey: "#8A94A6", white: "#F1F5F9", black: "#2B2F3A",
};

export const KIND_DEFAULTS = {
  person: { color: "blue", skin: "#F2C79B", scale: 1.0 },
  fox: { color: "orange", skin: "#3B2A22", scale: 1.0 }, // skin = dark paw colour
  owl: { color: "brown", skin: "#F59E0B", scale: 0.9 }, // skin = beak / feet colour
  bird: { color: "blue", skin: "#F59E0B", scale: 0.74 }, // small toy bird
};

export const LOOK_DEFS = {
  "meadow-day": {
    sky: { top: "#3F8FD8", mid: "#8FCDF2", bottom: "#F8E4BB", sunX: 0.74, sunY: 0.2, sunR: 0.055, sunColor: "#FFF4B8", glowColor: "#FFE08A", clouds: "#FFFFFF", stars: 0 },
    fog: { color: 0xD9ECF8, density: 0.016 },
    ground: "#77C164", hillA: "#63B25B", hillB: "#4E9C57", groundPatch: ["#6CB65D", "#84CC6F"], path: "#D8BD8A",
    hemi: [0xFFF7E6, 0x4E7A3F, 1.15],
    key: [0xFFF0D0, 2.5, [4.5, 8.5, 6.5]],
    rim: [0xBAE6FD, 1.2, [-5, 4.5, -3.5]],
    fill: [0xFFE4B5, 0.55, [0.5, 3.0, 6.0]],
    dust: { count: 30, color: "#FFF8D9", accent: "#FDE68A", alpha: 0.34 },
    accent: "#FACC15", revealColor: "#FFE28A", captionAccent: "#FACC15", vignette: 0.2,
    treeStyle: "round", treeColors: ["#4F9F52", "#63B55E", "#3F8A4B"], bushColor: "#4E9C54", rockColor: "#8C96A3",
    fieldColors: ["#5BAE58", "#6EC466"], flowerColors: ["#FDE68A", "#FCA5A5", "#FFFFFF", "#C4B5FD"],
    snow: false, dark: false,
  },
  "forest-night": {
    sky: { top: "#0B1533", mid: "#1E2A5E", bottom: "#3A3F7A", sunX: 0.72, sunY: 0.17, sunR: 0.047, sunColor: "#F3F6E8", glowColor: "#C7D2FE", glowMid: "rgba(150,170,255,0.34)", glowFade: "rgba(150,170,255,0)", clouds: null, stars: 150 },
    fog: { color: 0x121A38, density: 0.026 },
    ground: "#24453C", hillA: "#1D3936", hillB: "#172F33", groundPatch: ["#214038", "#2A4F43"], path: "#4A4A3E",
    hemi: [0x93A8FF, 0x14241F, 0.85],
    key: [0xC7D2FE, 2.1, [4.6, 8.2, 5.8]],
    rim: [0x7DD3FC, 1.25, [-5, 4.2, -3.5]],
    fill: [0xA5B4FC, 0.5, [0.6, 3.0, 6.0]],
    dust: { count: 34, color: "#FEF08A", accent: "#A7F3D0", alpha: 0.6 },
    accent: "#FDE68A", revealColor: "#FEF3C7", captionAccent: "#A7F3D0", vignette: 0.36,
    treeStyle: "pine", pineColors: ["#1F5246", "#256052", "#2C6E5C"], trunkColor: "#5A4634",
    treeColors: ["#1F5246", "#256052", "#2C6E5C"], bushColor: "#1E4A40", rockColor: "#5E6878",
    fieldColors: ["#2E6353", "#397260"], flowerColors: ["#C4B5FD", "#FDE68A", "#BFDBFE", "#FBCFE8"],
    snow: false, dark: true,
  },
  "snow-dawn": {
    sky: { top: "#3F63A8", mid: "#E79AA6", bottom: "#FFE2B8", sunX: 0.38, sunY: 0.3, sunR: 0.056, sunColor: "#FFF3CE", glowColor: "#FFB88C", glowMid: "rgba(255,176,140,0.45)", glowFade: "rgba(255,176,140,0)", clouds: "#FFFFFF", stars: 0 },
    fog: { color: 0xF3D7D0, density: 0.022 },
    ground: "#EEF3F8", hillA: "#D6E2EF", hillB: "#C3D3E6", groundPatch: ["#E2EAF4", "#F6F9FD"], path: "#C8B493",
    hemi: [0xFFE8DC, 0x9FB4CE, 1.05],
    key: [0xFFE0C2, 2.25, [4.6, 6.6, 6.6]],
    rim: [0xBFDBFE, 1.15, [-5, 4.5, -3.5]],
    fill: [0xE0ECFF, 0.5, [0.5, 3.0, 6.0]],
    dust: { count: 40, color: "#FFFFFF", accent: "#DBEAFE", alpha: 0.55 },
    accent: "#FB7185", revealColor: "#FDE68A", captionAccent: "#7DD3FC", vignette: 0.16,
    treeStyle: "pine", treeColors: ["#2E6B49", "#347553", "#3C825D"], trunkColor: "#6B4A32",
    bushColor: "#3F6F63", rockColor: "#9AA7B8",
    fieldColors: ["#4C9A8A", "#5CAA98"], flowerColors: ["#FB7185", "#FDE68A", "#FFFFFF", "#C4B5FD"],
    snow: true, dark: false,
  },
};

const HIP_Y = 1.0;
const HIP_X = 0.15;
const L1 = 0.47;
const L2 = 0.47;
const ANKLE_Y = 0.095;
const SHOULDER_Y = 1.52;
const SHOULDER_X = 0.285; // inside the torso silhouette so a raised arm never floats
const TAU = Math.PI * 2;

// Camera framing (9:16 portrait, fov 34). At the wide distance the visible
// width at the actor plane is about +-1.93 world units and a person is ~36% of
// the frame height; the push-in ends at ~50% height. The validator restricts
// actor x so nobody leaves the frame.
const WIDE_DIST = 11.2;
const PUSH_IN_DIST = 8.9;
const WIDE_CAM_Y = 1.85;
const PUSH_CAM_Y = 1.72;
const WIDE_LOOK_Y = 1.22;
const PUSH_LOOK_Y = 1.3;

function shadeHex(hex, f) {
  const c = new THREE.Color(hex);
  c.multiplyScalar(f);
  return `#${c.getHexString()}`;
}

function mat(color, extra = {}) {
  return new THREE.MeshLambertMaterial({ color, ...extra });
}

function shadowize(obj) {
  obj.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = false;
    }
  });
  return obj;
}

function makeCapsule(radius, fullLen, material) {
  const len = Math.max(0.02, fullLen - 2 * radius);
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, len, 4, 10), material);
  return mesh;
}

function makeSphere(radius, material, sx = 1, sy = 1, sz = 1, seg = 14) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, seg, Math.max(8, seg - 4)), material);
  mesh.scale.set(sx, sy, sz);
  return mesh;
}

function makeCylinder(rTop, rBot, h, material, seg = 12) {
  return new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, seg), material);
}

// ---------------------------------------------------------------- sky texture
function makeSkyTexture(lookId, look) {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 1024;
  const g = c.getContext("2d");
  const sk = look.sky;
  const grad = g.createLinearGradient(0, 0, 0, 1024);
  grad.addColorStop(0, sk.top);
  grad.addColorStop(0.55, sk.mid);
  grad.addColorStop(1, sk.bottom);
  g.fillStyle = grad;
  g.fillRect(0, 0, 512, 1024);

  if (sk.stars > 0) {
    const rng = createRng(4242 + lookId.length * 17);
    for (let i = 0; i < sk.stars; i++) {
      const x = rng() * 512;
      const y = rng() * 620;
      const r = 0.7 + rng() * 1.8;
      const a = 0.35 + rng() * 0.6;
      g.fillStyle = `rgba(255,255,255,${a.toFixed(2)})`;
      g.beginPath();
      g.arc(x, y, r, 0, TAU);
      g.fill();
    }
  }

  // Sun / moon disc with soft glow
  const sx = sk.sunX * 512;
  const sy = sk.sunY * 1024;
  const sr = sk.sunR * 1024;
  const glow = g.createRadialGradient(sx, sy, sr * 0.3, sx, sy, sr * 6.5);
  glow.addColorStop(0, sk.glowColor);
  glow.addColorStop(0.35, sk.glowMid || "rgba(255,236,180,0.42)");
  glow.addColorStop(1, sk.glowFade || "rgba(255,236,180,0)");
  g.fillStyle = glow;
  g.beginPath();
  g.arc(sx, sy, sr * 6.5, 0, TAU);
  g.fill();
  g.fillStyle = sk.sunColor;
  g.beginPath();
  g.arc(sx, sy, sr, 0, TAU);
  g.fill();

  // Soft clouds
  if (sk.clouds) {
    const rng = createRng(700 + lookId.length);
    g.fillStyle = sk.clouds;
    for (let k = 0; k < 5; k++) {
      const cx = 60 + rng() * 390;
      const cy = 250 + k * 72 + rng() * 30;
      const base = 32 + rng() * 26;
      g.globalAlpha = 0.55 + rng() * 0.25;
      for (let j = 0; j < 4; j++) {
        g.beginPath();
        g.ellipse(cx + (j - 1.5) * base * 0.75, cy + (j % 2) * 8, base * (0.7 + 0.25 * ((j + k) % 2)), base * 0.42, 0, 0, TAU);
        g.fill();
      }
    }
    g.globalAlpha = 1;
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------- looks
function buildLook(lookId, quality) {
  const def = LOOK_DEFS[lookId];
  if (!def) throw new Error(`unknown look: ${lookId}`);
  const group = new THREE.Group();
  group.visible = false;

  const bg = makeSkyTexture(lookId, def);
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(34, 48),
    mat(def.ground)
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  group.add(ground);

  // low-contrast patches and a dirt path to avoid a flat green plane
  const patchCols = def.groundPatch || [];
  patchCols.forEach((col, i) => {
    const p = new THREE.Mesh(new THREE.CircleGeometry(1.9 + i * 0.7, 28), mat(col));
    p.rotation.x = -Math.PI / 2;
    p.position.set(i === 0 ? -2.4 : 2.6, 0.012 + i * 0.002, -3.4 - i * 1.2);
    p.scale.set(1.5, 1.0, 1);
    p.receiveShadow = true;
    group.add(p);
  });
  const path = new THREE.Mesh(new THREE.CircleGeometry(1.5, 32), mat(def.path));
  path.rotation.x = -Math.PI / 2;
  path.position.set(0, 0.016, -0.15);
  path.scale.set(1.05, 0.62, 1);
  path.receiveShadow = true;
  group.add(path);

  // Rolling hills behind the stage (they intersect the ground: never floating)
  const hillGeo = new THREE.SphereGeometry(1, 22, 14);
  const hills = [
    { x: -4.2, y: -0.85, z: -8.5, sx: 5.6, sy: 2.0, sz: 3.0, col: def.hillA },
    { x: 3.8, y: -0.65, z: -9.5, sx: 5.0, sy: 1.8, sz: 2.8, col: def.hillB },
    { x: 0.2, y: -1.0, z: -10.5, sx: 6.5, sy: 1.7, sz: 2.6, col: def.hillA },
  ];
  for (const h of hills) {
    const mesh = new THREE.Mesh(hillGeo, mat(h.col));
    mesh.position.set(h.x, h.y, h.z);
    mesh.scale.set(h.sx, h.sy, h.sz);
    group.add(mesh);
  }

  // Lights live inside the look group so hiding the group also hides its lights.
  const hemi = new THREE.HemisphereLight(def.hemi[0], def.hemi[1], def.hemi[2]);
  group.add(hemi);
  const key = new THREE.DirectionalLight(def.key[0], def.key[1]);
  key.position.set(...def.key[2]);
  key.target.position.set(0, 1.0, 0);
  if (quality === "high") {
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -4.2;
    key.shadow.camera.right = 4.2;
    key.shadow.camera.top = 4.2;
    key.shadow.camera.bottom = -4.2;
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 25;
    key.shadow.bias = -0.0008;
    key.shadow.normalBias = 0.035;
  }
  group.add(key);
  group.add(key.target);

  const rim = new THREE.PointLight(def.rim[0], def.rim[1], 28, 2);
  rim.position.set(...def.rim[2]);
  group.add(rim);
  const fill = new THREE.PointLight(def.fill[0], def.fill[1], 26, 2);
  fill.position.set(...def.fill[2]);
  group.add(fill);

  return { id: lookId, def, group, bg, hemi, key, rim, fill };
}

// ---------------------------------------------------------------- props
function buildTree(def, look) {
  const g = new THREE.Group();
  const trunkMat = mat(def.trunkColor || "#8A5A36");
  const snow = !!def.snow;
  if (def.treeStyle === "pine") {
    const trunk = makeCylinder(0.14, 0.2, 1.25, trunkMat, 8);
    trunk.position.y = 0.625;
    g.add(trunk);
    const cols = snow ? ["#DDE8F2", "#E8F1F8", "#F4F8FC"] : (def.pineColors || ["#2E6B49", "#347553", "#3C825D"]);
    [[1.05, 0.95, 1.55], [0.82, 0.85, 2.12], [0.58, 0.75, 2.66]].forEach(([r, h, y], i) => {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(r, h, 12), mat(cols[i]));
      cone.position.y = y;
      g.add(cone);
    });
    if (snow) {
      // a green skirt peeking under the snow layers reads as a snow-covered pine
      const skirt = new THREE.Mesh(new THREE.ConeGeometry(1.12, 0.5, 12), mat("#2F6B4B"));
      skirt.position.y = 1.26;
      g.add(skirt);
    }
  } else {
    const trunk = makeCylinder(0.17, 0.24, 1.55, trunkMat, 9);
    trunk.position.y = 0.775;
    g.add(trunk);
    const cols = def.treeColors;
    const blobs = [
      [0, 2.02, 0, 0.78], [-0.42, 1.85, 0.12, 0.55], [0.44, 1.9, -0.08, 0.58], [0.06, 2.46, -0.04, 0.52],
    ];
    blobs.forEach(([x, y, z, r], i) => {
      const b = makeSphere(r, mat(cols[i % cols.length]), 1, 0.95, 1, 12);
      b.position.set(x, y, z);
      g.add(b);
    });
  }
  return shadowize(g);
}

function buildBush(def, look) {
  const g = new THREE.Group();
  const cols = def.snow ? ["#4E7A5E", "#5A8A6A", "#E9F1F8"] : [def.bushColor, shadeHex(def.bushColor, 1.18), shadeHex(def.bushColor, 0.86)];
  const blobs = [[0, 0.34, 0, 0.45, 1, 0.8, 1], [-0.38, 0.28, 0.04, 0.33, 1, 0.85, 1], [0.36, 0.27, -0.04, 0.35, 1, 0.82, 1]];
  blobs.forEach(([x, y, z, r, sx, sy, sz], i) => {
    const b = makeSphere(r, mat(cols[i]), sx, sy, sz, 12);
    b.position.set(x, y, z);
    g.add(b);
  });
  return shadowize(g);
}

function buildRock(def, look) {
  const g = new THREE.Group();
  const geo = new THREE.DodecahedronGeometry(0.52, 0);
  const rock = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: def.rockColor, flatShading: true }));
  rock.position.y = 0.26;
  rock.scale.set(1.25, 0.72, 0.95);
  rock.rotation.set(0.12, 0.5, 0.08);
  g.add(rock);
  const small = new THREE.Mesh(new THREE.DodecahedronGeometry(0.24, 0), new THREE.MeshLambertMaterial({ color: def.rockColor, flatShading: true }));
  small.position.set(0.5, 0.12, 0.1);
  small.scale.set(1.1, 0.7, 0.9);
  small.rotation.y = 1.1;
  g.add(small);
  return shadowize(g);
}

function buildSign(def, look) {
  const g = new THREE.Group();
  const wood = mat("#8C6239");
  const post = makeCylinder(0.065, 0.08, 1.28, wood, 8);
  post.position.y = 0.64;
  g.add(post);
  const boardMat = mat("#D2A467");
  const board = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.46, 0.09), boardMat);
  board.position.set(0, 1.34, 0.02);
  board.rotation.z = -0.035;
  g.add(board);
  const paint = mat("#5B3B20");
  for (let i = 0; i < 2; i++) {
    const line = new THREE.Mesh(new THREE.BoxGeometry(0.58 - i * 0.16, 0.055, 0.02), paint);
    line.position.set(-0.12 + i * 0.06, 1.43 - i * 0.16, 0.078);
    line.rotation.z = -0.035;
    g.add(line);
  }
  const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.22, 3), paint);
  arrow.position.set(0.42, 1.35, 0.08);
  arrow.rotation.z = -Math.PI / 2;
  arrow.rotation.y = 0;
  g.add(arrow);
  return shadowize(g);
}

function buildField(def, look, seed) {
  const g = new THREE.Group();
  const rng = createRng(seed);
  const grassCols = def.fieldColors;
  const flowerCols = def.flowerColors;
  for (let i = 0; i < 7; i++) {
    const ang = rng() * TAU;
    const rad = 0.15 + rng() * 0.65;
    const x = Math.cos(ang) * rad;
    const z = Math.sin(ang) * rad * 0.8;
    const h = 0.18 + rng() * 0.16;
    for (let b = 0; b < 3; b++) {
      const blade = new THREE.Mesh(new THREE.ConeGeometry(0.045, h, 5), mat(grassCols[(i + b) % grassCols.length]));
      blade.position.set(x + (b - 1) * 0.06, h / 2, z + (b === 1 ? 0.03 : -0.02));
      blade.rotation.z = (b - 1) * 0.28;
      g.add(blade);
    }
    if (i < 4) {
      const fx = Math.cos(ang + 1.2) * (rad + 0.08);
      const fz = Math.sin(ang + 1.2) * (rad + 0.08) * 0.8;
      const stem = makeCylinder(0.02, 0.025, 0.34, mat("#4C9A56"), 6);
      stem.position.set(fx, 0.17, fz);
      g.add(stem);
      const petal = makeSphere(0.075, mat(flowerCols[i % flowerCols.length]), 1, 0.6, 1, 8);
      petal.position.set(fx, 0.36, fz);
      g.add(petal);
      const center = makeSphere(0.032, mat("#F59E0B"), 1, 0.8, 1, 8);
      center.position.set(fx, 0.385, fz);
      g.add(center);
    }
  }
  return shadowize(g);
}

function buildChest() {
  const g = new THREE.Group();
  const wood = mat("#8B5A2B");
  const darkWood = mat("#6B4321");
  const gold = mat("#F2C14E");
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.52, 0.6), wood);
  body.position.y = 0.26;
  g.add(body);
  // rounded lid (cylinder on its side), sitting on the body top
  const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.92, 16, 1, false, 0, Math.PI), darkWood);
  lid.rotation.z = Math.PI / 2; // axis along X, curved half on top
  lid.position.y = 0.52;
  g.add(lid);
  for (const x of [-0.3, 0.3]) {
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.56, 0.63), gold);
    band.position.set(x, 0.28, 0);
    g.add(band);
  }
  const lock = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.17, 0.06), gold);
  lock.position.set(0, 0.47, 0.31);
  g.add(lock);
  const keyhole = makeSphere(0.032, mat("#3B2A22"), 1, 1, 0.5, 8);
  keyhole.position.set(0, 0.47, 0.345);
  g.add(keyhole);
  return shadowize(g);
}

function buildKey() {
  const g = new THREE.Group();
  const gold = mat("#F2C14E");
  const shaft = makeCylinder(0.055, 0.065, 0.62, gold, 10);
  shaft.position.y = 0.34;
  g.add(shaft);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.055, 10, 22), gold);
  ring.position.y = 0.84;
  g.add(ring);
  const t1 = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.075, 0.06), gold);
  t1.position.set(0.13, 0.14, 0);
  g.add(t1);
  const t2 = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.075, 0.06), gold);
  t2.position.set(0.1, 0.3, 0);
  g.add(t2);
  return shadowize(g);
}

function buildLantern() {
  const g = new THREE.Group();
  const metal = mat("#3F3A4A");
  const base = makeCylinder(0.2, 0.23, 0.09, metal, 14);
  base.position.y = 0.045;
  g.add(base);
  const glowMat = new THREE.MeshLambertMaterial({ color: "#FFE08A", emissive: 0xFFB347, emissiveIntensity: 0.85 });
  const glass = makeCylinder(0.155, 0.155, 0.36, glowMat, 14);
  glass.position.y = 0.27;
  g.add(glass);
  for (const sx of [-1, 1]) {
    const post = makeCylinder(0.024, 0.024, 0.4, metal, 8);
    post.position.set(sx * 0.19, 0.27, 0);
    g.add(post);
  }
  const cap = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.16, 14), metal);
  cap.position.y = 0.53;
  g.add(cap);
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.026, 8, 18), metal);
  handle.position.y = 0.68;
  g.add(handle);
  // warm light inside the glass (follows the prop's visibility through the scene group)
  const light = new THREE.PointLight(0xFFC46B, 1.5, 5.5, 2);
  light.position.set(0, 0.3, 0);
  g.add(light);
  return shadowize(g);
}

function buildDoor() {
  const g = new THREE.Group();
  const frameMat = mat("#5B3B20");
  for (const sx of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.76, 0.18), frameMat);
    post.position.set(sx * 0.5, 0.88, 0);
    g.add(post);
  }
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.16, 0.2), frameMat);
  lintel.position.y = 1.8;
  g.add(lintel);
  const panel = new THREE.Mesh(new THREE.BoxGeometry(0.86, 1.64, 0.08), mat("#A9713E"));
  panel.position.y = 0.84;
  g.add(panel);
  // a plank seam and a round golden knob
  const seam = new THREE.Mesh(new THREE.BoxGeometry(0.03, 1.56, 0.02), mat("#8A5A30"));
  seam.position.set(-0.14, 0.84, 0.05);
  g.add(seam);
  const knob = makeSphere(0.06, mat("#F2C14E"), 1, 1, 0.8, 10);
  knob.position.set(0.28, 0.86, 0.07);
  g.add(knob);
  return shadowize(g);
}

function buildHat() {
  const g = new THREE.Group();
  const cloth = mat("#6D28D9");
  const bandMat = mat("#F2C14E");
  const brim = makeCylinder(0.54, 0.56, 0.055, cloth, 20);
  brim.position.y = 0.028;
  g.add(brim);
  const cone = new THREE.Mesh(new THREE.ConeGeometry(0.31, 0.68, 18), cloth);
  cone.position.set(0.03, 0.38, 0);
  cone.rotation.z = -0.1;
  g.add(cone);
  const band = makeCylinder(0.325, 0.335, 0.1, bandMat, 18);
  band.position.set(0.01, 0.125, 0);
  g.add(band);
  const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.075, 0), mat("#FDE68A"));
  star.position.set(0.05, 0.5, 0.24);
  star.scale.set(1, 1, 0.4);
  g.add(star);
  return shadowize(g);
}

const PROP_BUILDERS = {
  tree: buildTree, bush: buildBush, rock: buildRock, sign: buildSign, field: buildField,
  chest: buildChest, key: buildKey, lantern: buildLantern, door: buildDoor, hat: buildHat,
};

function buildProp(propDef, look, quality, index, sceneIndex) {
  const builder = PROP_BUILDERS[propDef.type];
  if (!builder) throw new Error(`unknown prop type: ${propDef.type}`);
  const seed = hashSeed(`${propDef.type}:${sceneIndex}:${index}:${propDef.x}:${propDef.z}`);
  const def = { ...look.def, ...propDef };
  const obj = builder(def, look.def, seed);
  const g = new THREE.Group();
  g.add(obj);
  g.position.set(propDef.x, 0, propDef.z);
  const s = propDef.scale ?? 1;
  g.scale.setScalar(s);
  g.rotation.y = (createRng(seed)() - 0.5) * 0.5;
  return g;
}

// ---------------------------------------------------------------- character
function buildCharacter(member, quality) {
  const kind = KIND_DEFAULTS[member.kind] ? member.kind : "person";
  if (kind !== "person") return buildCritter(member, kind);
  const kd = KIND_DEFAULTS.person;
  const outfit = COLOR_HEX[member.color] || COLOR_HEX[kd.color];
  const skin = kd.skin;
  const hair = "#3B2A20";
  const root = new THREE.Group();
  root.rotation.order = "ZYX"; // yaw first, then screen-plane roll for "fall"
  const upper = new THREE.Group();
  root.add(upper);

  const outfitMat = mat(outfit);
  const pantsMat = mat(shadeHex(outfit, 0.52));
  const skinMat = mat(skin);
  const hairMat = mat(hair);
  const shoeMat = mat("#3B2A22");
  const darkMat = mat("#23222A");

  // torso capsule (spans y 0.82..1.78), belt, collar
  const torso = makeCapsule(0.30, 0.96, outfitMat);
  torso.position.y = 1.30;
  upper.add(torso);
  const belt = makeCylinder(0.302, 0.305, 0.075, mat("#6B4226"), 16);
  belt.position.y = 1.03;
  upper.add(belt);
  const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.075, 0.04), mat("#F2C14E"));
  buckle.position.set(0, 1.03, 0.30);
  upper.add(buckle);
  const collar = makeCylinder(0.205, 0.23, 0.075, mat(shadeHex(outfit, 0.8)), 14);
  collar.position.y = 1.68;
  upper.add(collar);
  const neck = makeCylinder(0.125, 0.135, 0.16, skinMat, 10);
  neck.position.y = 1.77;
  upper.add(neck);

  // head group (center at y 2.06)
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 2.06, 0);
  upper.add(headGroup);
  const head = makeSphere(0.39, skinMat, 1, 0.96, 0.94, 18);
  headGroup.add(head);
  const hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.405, 18, 12, 0, TAU, 0, Math.PI * 0.5), hairMat);
  hairCap.scale.set(1, 0.98, 0.97);
  hairCap.position.set(0, 0.015, -0.015);
  hairCap.rotation.x = -0.2;
  headGroup.add(hairCap);
  const fringe = makeSphere(0.13, hairMat, 1.1, 0.55, 0.6, 10);
  fringe.position.set(0.1, 0.3, 0.27);
  headGroup.add(fringe);
  // ears
  for (const side of [-1, 1]) {
    const ear = makeSphere(0.075, skinMat, 0.7, 1.0, 0.8, 8);
    ear.position.set(side * 0.385, -0.02, 0.0);
    headGroup.add(ear);
  }
  // dot eyes (groups so we can blink by scaling y)
  const eyes = [];
  for (const side of [-1, 1]) {
    const eg = new THREE.Group();
    eg.position.set(side * 0.135, 0.065, 0.335);
    const eye = makeSphere(0.054, darkMat, 1, 1, 0.75, 10);
    eg.add(eye);
    const glint = makeSphere(0.016, mat("#FFFFFF"), 1, 1, 0.7, 6);
    glint.position.set(0.018, 0.02, 0.04);
    eg.add(glint);
    headGroup.add(eg);
    eyes.push(eg);
  }
  // cheeks
  for (const side of [-1, 1]) {
    const cheek = makeSphere(0.07, mat("#F4A0A0"), 1, 0.62, 0.3, 8);
    cheek.position.set(side * 0.245, -0.075, 0.285);
    cheek.rotation.y = side * 0.55;
    headGroup.add(cheek);
  }
  // mouth (toggles open/closed; sits on the face so it stays attached in profile)
  const mouth = makeSphere(0.10, mat("#4A2024"), 1, 0.28, 0.3, 10);
  mouth.position.set(0, -0.125, 0.325);
  headGroup.add(mouth);
  const mouthClosedY = mouth.scale.y;
  const mouthOpenY = 1.05;

  // arms
  const arms = {};
  for (const side of [-1, 1]) {
    const key = side < 0 ? "left" : "right";
    const shoulder = new THREE.Group();
    shoulder.position.set(side * SHOULDER_X, SHOULDER_Y, 0);
    upper.add(shoulder);
    // shoulder ball fills the joint for every arm rotation (no gap at the torso)
    const shoulderBall = makeSphere(0.104, outfitMat, 1, 1, 1, 10);
    shoulderBall.position.set(0, -0.015, 0);
    shoulder.add(shoulderBall);
    const upperArm = makeCapsule(0.085, 0.4, outfitMat);
    upperArm.position.y = -0.2;
    shoulder.add(upperArm);
    const elbow = new THREE.Group();
    elbow.position.y = -0.39;
    shoulder.add(elbow);
    const forearm = makeCapsule(0.078, 0.37, outfitMat);
    forearm.position.y = -0.185;
    elbow.add(forearm);
    const hand = makeSphere(0.102, skinMat, 1, 1, 1, 10);
    hand.position.y = -0.395;
    elbow.add(hand);
    const finger = makeCapsule(0.038, 0.17, skinMat);
    finger.position.set(0, -0.48, 0);
    finger.visible = false;
    elbow.add(finger);
    shoulder.rotation.z = side * 0.12;
    elbow.rotation.x = -0.14;
    arms[key] = { side, shoulder, elbow, hand, finger, restZ: side * 0.12 };
  }

  // legs: pure 2-link IK chains in the local Z-Y plane + a grounded shoe at the IK target
  const legs = {};
  for (const side of [-1, 1]) {
    const key = side < 0 ? "left" : "right";
    const hipX = side * HIP_X;
    const thigh = new THREE.Group();
    thigh.position.set(hipX, HIP_Y, 0);
    root.add(thigh);
    const thighMesh = makeCapsule(0.098, L1, pantsMat);
    thighMesh.position.y = -L1 / 2;
    thigh.add(thighMesh);
    const knee = new THREE.Group();
    knee.position.y = -L1;
    thigh.add(knee);
    const shinMesh = makeCapsule(0.085, L2, pantsMat);
    shinMesh.position.y = -L2 / 2;
    knee.add(shinMesh);
    const shoeGeo = new THREE.CapsuleGeometry(0.09, 0.17, 4, 10);
    const shoe = new THREE.Mesh(shoeGeo, shoeMat);
    shoe.rotation.x = Math.PI / 2;
    root.add(shoe);
    legs[key] = { side, hipX, thigh, knee, shinMesh, shoe, restF: side * 0.04 };
  }

  shadowize(root);
  return {
    root, upper, torso, headGroup, eyes, mouth, mouthClosedY, mouthOpenY,
    arms, legs, baseScale: (member.scale ?? 1) * (kd.scale ?? 1), kind: member.kind,
    phase: (hashSeed(member.id) % 1000) / 1000,
  };
}

// Toy animal characters (fox / owl / bird) on the same skeleton as the person:
// same hip / shoulder / leg-IK dimensions, different fur, heads, tails and paws,
// so every action (walk_to, jump, point, turn, fall, vanish, grow) works for all kinds.
function buildCritter(member, kind) {
  const kd = KIND_DEFAULTS[kind];
  const isFox = kind === "fox";
  const isOwl = kind === "owl";
  const isBird = kind === "bird";
  const outfit = COLOR_HEX[member.color] || COLOR_HEX[kd.color];
  const root = new THREE.Group();
  root.rotation.order = "ZYX";
  const upper = new THREE.Group();
  root.add(upper);

  const furMat = mat(outfit);
  const darkFurMat = mat(shadeHex(outfit, 0.68));
  const bellyMat = mat(shadeHex(outfit, 1.55));
  const creamMat = mat("#FFF4E2");
  const darkMat = mat("#23222A");
  const beakMat = mat(kd.skin);
  const handMat = isFox ? beakMat : mat(shadeHex(outfit, 0.8));
  const legMat = isFox ? darkFurMat : beakMat;

  // torso capsule + lighter belly patch (slightly proud of the torso, never coplanar)
  const torso = makeCapsule(isBird ? 0.3 : 0.31, 0.96, furMat);
  torso.position.y = 1.3;
  upper.add(torso);
  const belly = makeSphere(0.25, isFox ? creamMat : bellyMat, 0.92, 1.42, 0.5, 12);
  belly.position.set(0, 1.26, 0.21);
  upper.add(belly);

  // tail: a bushy brush for the fox, a feather fan for the owl / bird
  const tail = new THREE.Group();
  if (isFox) {
    tail.position.set(0, 1.02, -0.24);
    upper.add(tail);
    const t1 = makeSphere(0.19, furMat, 1, 1, 1, 12);
    t1.position.set(0, 0.04, -0.16);
    tail.add(t1);
    const t2 = makeSphere(0.24, furMat, 1, 1, 1, 12);
    t2.position.set(0, 0.3, -0.42);
    tail.add(t2);
    const t3 = makeSphere(0.2, creamMat, 0.92, 1, 0.95, 12);
    t3.position.set(0, 0.58, -0.62);
    tail.add(t3);
  } else {
    tail.position.set(0, 0.95, -0.25);
    tail.rotation.x = isOwl ? -1.7 : -1.35;
    upper.add(tail);
    for (const sx of [-1, 0, 1]) {
      const f = new THREE.Mesh(new THREE.ConeGeometry(0.1, isOwl ? 0.5 : 0.58, 8), darkFurMat);
      f.position.set(sx * 0.07, 0.22, 0);
      f.rotation.z = -sx * 0.28;
      tail.add(f);
    }
  }

  // head group (center at y 2.06, same as the person, so head bob / blink / mouth toggle match)
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 2.06, 0);
  upper.add(headGroup);

  const eyes = [];
  const addEye = (side, x, y, z, rr) => {
    const eg = new THREE.Group();
    eg.position.set(side * x, y, z);
    const eye = makeSphere(rr, darkMat, 1, 1, 0.72, 10);
    eg.add(eye);
    const glint = makeSphere(rr * 0.3, mat("#FFFFFF"), 1, 1, 0.7, 6);
    glint.position.set(rr * 0.32, rr * 0.36, rr * 0.62);
    eg.add(glint);
    headGroup.add(eg);
    eyes.push(eg);
  };

  let mouth, mouthClosedY, mouthOpenY;
  if (isFox) {
    const head = makeSphere(0.385, furMat, 1, 0.95, 0.95, 18);
    headGroup.add(head);
    for (const side of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.32, 10), furMat);
      ear.position.set(side * 0.23, 0.4, -0.02);
      ear.rotation.z = -side * 0.24;
      headGroup.add(ear);
      const inner = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.18, 8), creamMat);
      inner.position.set(side * 0.225, 0.365, 0.03);
      inner.rotation.z = -side * 0.24;
      headGroup.add(inner);
      const tuft = makeSphere(0.13, creamMat, 1.0, 0.72, 0.7, 10);
      tuft.position.set(side * 0.31, -0.1, 0.04);
      headGroup.add(tuft);
      addEye(side, 0.14, 0.085, 0.33, 0.056);
    }
    const muzzle = makeSphere(0.2, creamMat, 1.12, 0.78, 1.05, 14);
    muzzle.position.set(0, -0.105, 0.29);
    headGroup.add(muzzle);
    const nose = makeSphere(0.06, darkMat, 1, 0.9, 0.9, 10);
    nose.position.set(0, -0.045, 0.49);
    headGroup.add(nose);
    mouth = makeSphere(0.085, mat("#4A2024"), 1, 0.3, 0.32, 10);
    mouth.position.set(0, -0.17, 0.47);
    mouthClosedY = mouth.scale.y;
    mouthOpenY = 1.15;
    headGroup.add(mouth);
  } else if (isOwl) {
    const head = makeSphere(0.44, furMat, 1, 0.95, 0.95, 18);
    headGroup.add(head);
    for (const side of [-1, 1]) {
      const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.24, 8), furMat);
      tuft.position.set(side * 0.27, 0.42, -0.02);
      tuft.rotation.z = -side * 0.3;
      headGroup.add(tuft);
      const disc = makeSphere(0.175, creamMat, 1, 1, 0.32, 14);
      disc.position.set(side * 0.16, 0.05, 0.335);
      headGroup.add(disc);
      addEye(side, 0.16, 0.05, 0.375, 0.07);
    }
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.22, 10), beakMat);
    beak.rotation.x = Math.PI / 2;
    beak.position.set(0, -0.085, 0.46);
    headGroup.add(beak);
    mouth = makeSphere(0.075, mat("#4A2024"), 1, 0.3, 0.35, 10);
    mouth.position.set(0, -0.175, 0.385);
    mouthClosedY = mouth.scale.y;
    mouthOpenY = 1.25;
    headGroup.add(mouth);
  } else {
    // bird
    const head = makeSphere(0.345, furMat, 1, 0.96, 0.96, 18);
    headGroup.add(head);
    const crest = [[0, 0.33, 0.02, 0], [-0.09, 0.31, 0.0, 0.32], [0.09, 0.31, 0.0, -0.32]];
    for (const [cx, cy, cz, rz] of crest) {
      const c = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.18, 7), bellyMat);
      c.position.set(cx, cy + 0.04, cz);
      c.rotation.z = rz;
      headGroup.add(c);
    }
    for (const side of [-1, 1]) addEye(side, 0.13, 0.065, 0.29, 0.056);
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.2, 10), beakMat);
    beak.rotation.x = Math.PI / 2;
    beak.position.set(0, -0.03, 0.41);
    headGroup.add(beak);
    mouth = makeSphere(0.065, mat("#4A2024"), 1, 0.3, 0.35, 10);
    mouth.position.set(0, -0.11, 0.3);
    mouthClosedY = mouth.scale.y;
    mouthOpenY = 1.25;
    headGroup.add(mouth);
  }

  // arms: paws for the fox, feathered wings for the owl and bird
  const arms = {};
  for (const side of [-1, 1]) {
    const key = side < 0 ? "left" : "right";
    const shoulder = new THREE.Group();
    shoulder.position.set(side * SHOULDER_X, SHOULDER_Y, 0);
    upper.add(shoulder);
    const shoulderBall = makeSphere(isBird ? 0.085 : 0.1, furMat, 1, 1, 1, 10);
    shoulderBall.position.set(0, -0.015, 0);
    shoulder.add(shoulderBall);
    const upperArm = makeCapsule(isFox ? 0.08 : 0.07, 0.4, furMat);
    upperArm.position.y = -0.2;
    shoulder.add(upperArm);
    const elbow = new THREE.Group();
    elbow.position.y = -0.39;
    shoulder.add(elbow);
    const forearm = makeCapsule(isOwl || isBird ? 0.078 : 0.072, 0.37, furMat);
    forearm.position.y = -0.185;
    elbow.add(forearm);
    const hand = makeSphere(isFox ? 0.098 : 0.095, handMat, isOwl || isBird ? 0.8 : 1, isOwl || isBird ? 1.35 : 1, isOwl || isBird ? 1.5 : 1, 10);
    hand.position.y = -0.4;
    elbow.add(hand);
    const finger = makeCapsule(0.036, 0.16, handMat);
    finger.position.set(0, -0.47, 0);
    finger.visible = false;
    elbow.add(finger);
    const restZ = side * (isOwl || isBird ? 0.26 : 0.16);
    shoulder.rotation.z = restZ;
    elbow.rotation.x = -0.14;
    arms[key] = { side, shoulder, elbow, hand, finger, restZ };
  }

  // legs: 2-link IK chains on the shared dimensions + grounded feet
  const legs = {};
  for (const side of [-1, 1]) {
    const key = side < 0 ? "left" : "right";
    const hipX = side * HIP_X;
    const thigh = new THREE.Group();
    thigh.position.set(hipX, HIP_Y, 0);
    root.add(thigh);
    const thighMesh = makeCapsule(isFox ? 0.092 : isBird ? 0.052 : 0.085, L1, legMat);
    thighMesh.position.y = -L1 / 2;
    thigh.add(thighMesh);
    const knee = new THREE.Group();
    knee.position.y = -L1;
    thigh.add(knee);
    const shinMesh = makeCapsule(isFox ? 0.08 : isBird ? 0.046 : 0.076, L2, legMat);
    shinMesh.position.y = -L2 / 2;
    knee.add(shinMesh);
    let shoe;
    if (isFox) {
      shoe = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.16, 4, 10), mat("#3B2A22"));
      shoe.rotation.x = Math.PI / 2;
    } else {
      // flat oval foot; y radius = ANKLE_Y - 0.004 so the sole meets the ground
      shoe = makeSphere(0.1, legMat, 1.1, (ANKLE_Y - 0.004) / 0.1, 1.65, 10);
    }
    root.add(shoe);
    legs[key] = { side, hipX, thigh, knee, shinMesh, shoe, restF: side * 0.04 };
  }

  shadowize(root);
  return {
    root, upper, torso, headGroup, eyes, mouth, mouthClosedY, mouthOpenY,
    arms, legs, tail, baseScale: (member.scale ?? 1) * (kd.scale ?? 1), kind,
    phase: (hashSeed(member.id) % 1000) / 1000,
  };
}

// Solve the 2-link leg for a foot target (forward offset f, ankle height y) in the Z-Y plane.
function solveLeg(leg, footF, ankleY) {
  const tz = footF;
  const ty = ankleY;
  let dz = tz;
  let dy = ty - HIP_Y;
  let d = Math.hypot(dz, dy);
  const maxD = L1 + L2 - 0.004;
  if (d > maxD) {
    const k = maxD / d;
    dz *= k; dy *= k; d = maxD;
  }
  d = Math.max(d, 0.12);
  const theta = Math.atan2(dz, -dy); // angle from straight down toward +Z
  const cosA = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
  const alpha = Math.acos(cosA);
  const phi1 = theta + alpha; // knee bends forward (+Z)
  const kneeZ = L1 * Math.sin(phi1);
  const kneeY = HIP_Y - L1 * Math.cos(phi1);
  const phi2 = Math.atan2(dz - kneeZ, -(HIP_Y + dy - kneeY));
  leg.thigh.rotation.x = -phi1;
  leg.knee.rotation.x = -(phi2 - phi1);
  leg.shoe.position.set(leg.hipX, ty, tz + 0.055);
}

function lerpAngle(a, b, w) {
  let d = b - a;
  while (d > Math.PI) d -= TAU;
  while (d < -Math.PI) d += TAU;
  return a + d * w;
}

function facingAngle(facing) {
  if (facing === "right") return Math.PI / 2;
  if (facing === "left") return -Math.PI / 2;
  return 0;
}

// Gait foot offsets for action progress q in [0,1]; returns { A:{f,lift}, B:{f,lift}, u }
function gaitFeet(q, nCycles, stride, offset) {
  const u = clamp(q, 0, 1) * nCycles;
  const c = u - Math.floor(u);
  const pc = (c + offset) % 1;
  let f, lift = 0;
  if (pc < 0.5) {
    const s = pc / 0.5;
    f = stride / 4 - (stride / 2) * s;
  } else {
    const s = (pc - 0.5) / 0.5;
    const e = Easing.easeInOutCubic(s);
    f = -stride / 4 + (stride / 2) * e;
    lift = 0.14 * Math.sin(Math.PI * s);
  }
  return { f, lift, u };
}

function updateActor(actorState, sceneState, timing, sceneDur, localT, p, t, isPause, speaking) {
  const { ch, def, baseAngle } = actorState;
  const root = ch.root;
  const upper = ch.upper;
  const phase = ch.phase;
  const actions = (sceneState.def.actions || []).filter((a) => a.actor === def.id).slice().sort((a, b) => (a.at ?? 0) - (b.at ?? 0));

  let x = def.x;
  const z = def.z ?? 0;
  const walkAngles = new Map(); // walk_to action -> facing angle while walking
  let appearScale = 1;
  let vanishScale = 1;
  let vanishSpin = 0;
  let growMul = 1;
  let jumpY = 0;
  let bounce = 0;
  let bodyTilt = 0;
  let walkSwing = 0;
  let walkActive = 0;
  let stanceA = 0.04;
  let stanceB = -0.04;
  let jumped = false;
  let jumpWeight = 0;
  let pointWeight = 0;
  let pointDir = "right";
  let pointWorldDir = null;
  let fallTilt = 0;
  let fallWeight = 0;
  let growWeight = 0;

  for (const a of actions) {
    const at = a.at ?? 0;
    const dur = a.dur ?? 0.35;
    const act = a.action;
    if (act === "appear") {
      if (p < at) {
        appearScale = 0;
      } else {
        const q = clamp((p - at) / dur, 0, 1);
        appearScale = Math.max(0, Easing.easeOutBack(q, 1.6));
      }
    } else if (act === "walk_to" && Number.isFinite(a.x)) {
      const x0 = x;
      const dx = a.x - x0;
      if (Math.abs(dx) > 0.001) {
        const dist = Math.abs(dx);
        const dirSign = Math.sign(dx);
        const nCycles = Math.max(1, Math.ceil(dist / 0.72));
        const stride = dist / nCycles;
        if (p >= at && p <= at + dur) {
          const q = clamp((p - at) / dur, 0, 1);
          x = lerp(x0, a.x, q);
          walkAngles.set(a, dirSign > 0 ? Math.PI / 2 : -Math.PI / 2);
          const fa = gaitFeet(q, nCycles, stride, 0);
          const fb = gaitFeet(q, nCycles, stride, 0.5);
          stanceA = fa.f; stanceB = fb.f;
          actorState._liftA = fa.lift; actorState._liftB = fb.lift;
          const u = fa.u;
          bounce = 0.028 * (0.5 - 0.5 * Math.cos(TAU * 2 * u));
          bodyTilt = 0.055 * dirSign * Math.sin(Math.PI * q);
          walkSwing = 0.5 * Math.sin(TAU * u);
          walkActive = Math.max(walkActive, Math.sin(Math.PI * q));
        } else if (p > at + dur) {
          x = a.x;
          walkAngles.set(a, dirSign > 0 ? Math.PI / 2 : -Math.PI / 2);
          stanceA = stride / 4;
          stanceB = -stride / 4;
          actorState._liftA = 0; actorState._liftB = 0;
        } else {
          actorState._liftA = 0; actorState._liftB = 0;
        }
      }
    } else if (act === "jump") {
      if (p >= at && p <= at + dur) {
        const q = clamp((p - at) / dur, 0, 1);
        const h = a.height ?? 0.55;
        jumpY = h * 4 * q * (1 - q);
        jumpWeight = Math.sin(Math.PI * q);
        jumped = true;
      }
    } else if (act === "point") {
      if (p >= at) {
        const q = clamp((p - at) / dur, 0, 1);
        const rampIn = smoothstep(0, 0.2, (p - at) / dur);
        // a point that runs to the end of the scene is held until the cut
        const rampOut = at + dur < 0.999 ? smoothstep(0, 0.2, 1 - q) : 1;
        const w = clamp(rampIn * rampOut, 0, 1);
        if (w > pointWeight) {
          pointWeight = w;
          pointDir = a.dir ?? "right";
          pointWorldDir = a.dir === "left" || a.dir === "right" ? a.dir : null;
        }
      }
    } else if (act === "fall") {
      // topple sideways to the ground and stay down until the cut
      if (p >= at) {
        const q = clamp((p - at) / dur, 0, 1);
        const e = 1 - Math.pow(1 - q, 2.2);
        const settle = 1 - 0.05 * Math.sin(Math.PI * Math.min(1, q * 1.6)) * (1 - q);
        fallTilt = (a.dir === "left" ? 1 : -1) * 1.34 * e * settle;
        fallWeight = e;
      }
    } else if (act === "vanish") {
      // shrink + spin + small lift, then the actor is hidden
      if (p >= at) {
        const q = clamp((p - at) / dur, 0, 1);
        vanishScale = 1 - Easing.easeInCubic(q);
        vanishSpin = q * 7.5;
        jumpY += 0.2 * ch.baseScale * Easing.easeOutCubic(q);
      }
    } else if (act === "grow") {
      if (p >= at) {
        const q = clamp((p - at) / dur, 0, 1);
        const targetScale = a.scale ?? 1.5;
        growMul = 1 + (targetScale - 1) * Easing.easeOutBack(q, 1.2);
        growWeight = Math.sin(Math.PI * q);
      }
    }
  }

  // Facing timeline: walk_to and turn change the facing in chronological order (the validator
  // keeps them from overlapping each other or a point, so the pose family never flips mid-action).
  // A walk blends into its travel direction over a short slice so a turn-then-walk never pops.
  const facingEvents = [];
  for (const a of actions) {
    if (a.action === "walk_to" && walkAngles.has(a)) facingEvents.push({ a, at: a.at ?? 0, dur: a.dur ?? 0.35, kind: "walk", angle: walkAngles.get(a) });
    else if (a.action === "turn") facingEvents.push({ a, at: a.at ?? 0, dur: a.dur ?? 0.35, kind: "turn", angle: facingAngle(a.to ?? "front") });
  }
  facingEvents.sort((e1, e2) => e1.at - e2.at || actions.indexOf(e1.a) - actions.indexOf(e2.a));
  let currentAngle = facingAngle(def.facing ?? "front");
  let turnWeight = 0;
  for (const ev of facingEvents) {
    if (p < ev.at) break;
    if (ev.kind === "walk") {
      const blendDur = Math.max(0.02, Math.min(0.16, ev.dur * 0.35));
      const w = smoothstep(0, 1, clamp((p - ev.at) / blendDur, 0, 1));
      currentAngle = lerpAngle(currentAngle, ev.angle, w);
    } else {
      const q = clamp((p - ev.at) / ev.dur, 0, 1);
      currentAngle = q >= 1 ? ev.angle : lerpAngle(currentAngle, ev.angle, Easing.easeInOutCubic(q));
      turnWeight = Math.max(turnWeight, Math.sin(Math.PI * q));
    }
  }
  // pointing never spins the actor; the pose adapts to the current facing

  // pointing pose family, chosen from the actor's facing (constant within an action,
  // so the ramp from idle to point is always continuous):
  //  - profile: the camera-side arm reaches forward (side) or up-forward (up/sky)
  //  - front, side point: the arm on that side lifts sideways in the screen plane, head turns
  //  - front, up/sky point: the right arm lifts up beside the head, head looks up
  const angle = currentAngle + vanishSpin;
  const isProfile = Math.abs(Math.sin(currentAngle)) > 0.5;
  const profileSign = Math.sin(currentAngle) >= 0 ? 1 : -1;
  const isUpPoint = pointDir === "up" || pointDir === "sky";
  const frontSidePoint = !isProfile && !isUpPoint;
  const sideDest = pointWorldDir === "left" ? "left" : "right";
  let pointArmKey = "right";
  if (isProfile) pointArmKey = profileSign > 0 ? "left" : "right";
  else if (frontSidePoint) pointArmKey = sideDest;
  const headYawTarget = frontSidePoint ? (sideDest === "right" ? 0.42 : -0.42) : 0;

  const totalScale = ch.baseScale * appearScale * Math.max(0, vanishScale) * growMul;
  root.position.set(x, jumpY + 0.09 * ch.baseScale * fallWeight, z);
  root.rotation.set(0, angle, fallTilt); // Euler order ZYX: world-space roll after yaw
  root.visible = totalScale > 0.002;
  root.scale.setScalar(Math.max(0.0001, totalScale));

  const breath = Math.sin(t * 1.7 + phase * 2.1);
  upper.position.set(0, 0.016 * breath + bounce, 0);
  upper.rotation.set(bodyTilt, 0, 0.028 * Math.sin(t * 0.75 + phase * 1.7));
  upper.scale.set(1, 1 + 0.012 * breath, 1);
  ch.torso.scale.set(1 + 0.012 * breath, 1 + 0.018 * breath, 1 + 0.012 * breath);

  // head: idle bob/tilt, look up while pointing at the sky, turn toward a sideways point
  ch.headGroup.position.y = 2.06 + 0.012 * Math.sin(t * 1.7 + phase * 2.1 + 0.6);
  ch.headGroup.rotation.x = -0.2 * pointWeight * (isUpPoint ? 1 : 0.3) + 0.02 * Math.sin(t * 0.9 + phase * 3.1);
  ch.headGroup.rotation.y = headYawTarget * pointWeight + 0.08 * Math.sin(t * 0.55 + phase * 2.7) * (1 - pointWeight);
  ch.headGroup.rotation.z = 0.045 * Math.sin(t * 0.8 + phase * 1.9);
  if (ch.tail) {
    ch.tail.rotation.y = 0.26 * Math.sin(t * 2.0 + phase);
    ch.tail.rotation.z = 0.06 * Math.sin(t * 1.4 + phase * 1.3);
  }

  // blink (deterministic)
  const period = 3.1 + (phase % 1) * 0.9;
  const bt = ((t + phase * 1.7) % period + period) % period;
  const blink = bt < 0.13 ? Math.sin((Math.PI * bt) / 0.13) : 0;
  const eyeY = 1 - 0.9 * blink;
  for (const eg of ch.eyes) eg.scale.y = Math.max(0.08, eyeY);

  // mouth toggle (no lip sync): open/close while the narrator speaks
  const talking = speaking && !isPause;
  const open = talking && Math.sin(t * 19 + phase * 4.0) > 0.05;
  const targetY = open ? ch.mouthOpenY : ch.mouthClosedY;
  ch.mouth.scale.y += (targetY - ch.mouth.scale.y) * 0.55;

  // ----- arms: idle, walk swing, jump, then pointing arm on top
  for (const key of ["left", "right"]) {
    const arm = ch.arms[key];
    const side = arm.side;
    let rx = 0.07 * Math.sin(t * 1.3 + phase * 2.0 + (key === "left" ? 0 : 1.1));
    let rz = arm.restZ + 0.045 * Math.sin(t * 1.1 + phase * 1.3 + side);
    let elbowX = -0.14;
    if (walkActive > 0.01) {
      rx += (key === "left" ? 1 : -1) * walkSwing * 0.85;
      elbowX += -0.22 * walkActive;
    }
    if (jumped || jumpWeight > 0.01) {
      const jw = clamp(jumpWeight, 0, 1);
      rx = lerp(rx, -0.95, jw);
      rz = lerp(rz, side * 0.55, jw);
      elbowX = lerp(elbowX, -0.55, jw);
    }
    if (turnWeight > 0.01 || growWeight > 0.01) {
      rz += side * (0.32 * turnWeight + 0.22 * growWeight);
    }
    if (fallWeight > 0.01) {
      // arms flail out a little as the actor topples
      const fw = clamp(fallWeight, 0, 1);
      rx = lerp(rx, -0.35, fw);
      rz = lerp(rz, side * 0.95, fw);
      elbowX = lerp(elbowX, -0.2, fw);
    }
    arm.shoulder.rotation.set(rx, 0, rz);
    arm.elbow.rotation.set(elbowX, 0, 0);
    arm.finger.visible = false;
  }

  if (pointWeight > 0) {
    const arm = ch.arms[pointArmKey];
    const side = arm.side;
    let rx, rz, elbowX;
    if (isProfile) {
      if (isUpPoint) {
        rx = -2.35; rz = side * 0.34; elbowX = -0.05;
      } else {
        rx = -1.5; rz = side * 0.1; elbowX = 0.0;
      }
    } else if (isUpPoint) {
      rx = -0.2; rz = side * 2.45; elbowX = -0.05;
    } else {
      // sideways lift in the screen plane toward the pointing side
      rx = -0.12; rz = side * 1.52; elbowX = -0.04;
    }
    const w = clamp(pointWeight, 0, 1);
    arm.shoulder.rotation.x = lerp(arm.shoulder.rotation.x, rx, w);
    arm.shoulder.rotation.z = lerp(arm.shoulder.rotation.z, rz, w);
    arm.elbow.rotation.x = lerp(arm.elbow.rotation.x, elbowX, w);
    arm.finger.visible = w > 0.35;
    arm.finger.position.y = -0.48;
  }

  // legs: 2-link IK, feet planted in world space while walking
  let ankleA = ANKLE_Y;
  let ankleB = ANKLE_Y;
  let fA = stanceA;
  let fB = stanceB;
  const liftA = actorState._liftA || 0;
  const liftB = actorState._liftB || 0;
  if (walkActive > 0.01 || liftA > 0 || liftB > 0) {
    ankleA += liftA;
    ankleB += liftB;
  }
  if (jumpWeight > 0.02) {
    // tuck feet a little in the air, and spread them if the actor never walked
    ankleA += 0.1 * jumpWeight;
    ankleB += 0.07 * jumpWeight;
    fA += 0.05 * jumpWeight;
    fB -= 0.04 * jumpWeight;
  }
  solveLeg(ch.legs.left, fA, ankleA);
  solveLeg(ch.legs.right, fB, ankleB);

  actorState.worldX = x;
}

// ---------------------------------------------------------------- scene objects
function buildSceneState(sceneDef, index, timing, castMap, look, quality) {
  const group = new THREE.Group();
  group.visible = false;
  const actorStates = [];
  sceneDef.actors.forEach((a, i) => {
    const member = castMap.get(a.id);
    if (!member) throw new Error(`scene ${index}: actor "${a.id}" is not in cast`);
    const ch = buildCharacter(member, quality);
    ch.root.position.set(a.x, 0, a.z ?? 0);
    group.add(ch.root);
    actorStates.push({
      def: a, member, ch, id: a.id, index: i,
      baseAngle: facingAngle(a.facing ?? "front"),
      worldX: a.x, _liftA: 0, _liftB: 0,
    });
  });
  const propGroups = [];
  (sceneDef.props || []).forEach((propDef, k) => {
    const g = buildProp(propDef, look, quality, k, index);
    group.add(g);
    propGroups.push(g);
  });
  return { index, def: sceneDef, timing, group, actors: actorStates, propGroups, seed: 101 + index * 37 };
}

// ---------------------------------------------------------------- camera
// Horizontal half-width of the 9:16 frame per unit of camera distance (fov 34).
const HALF_WIDTH_PER_DIST = Math.tan((34 * Math.PI / 180) / 2) * (9 / 16);
const FALL_REACH = 2.45; // actor root -> far edge of the toppled body, at scale 1

// Where an actor ends up if it has a "fall" action (root x at the moment of the fall).
function fallSpotFor(actorState, actions) {
  let spot = null;
  for (const act of actions) {
    if (!act || act.actor !== actorState.id || act.action !== "fall") continue;
    const at = act.at ?? 0;
    let fx = actorState.def.x;
    for (const w of actions) {
      if (!w || w.actor !== actorState.id || w.action !== "walk_to" || typeof w.x !== "number") continue;
      const wAt = w.at ?? 0, wDur = w.dur ?? 0.35;
      if (wAt + wDur <= at + 1e-6) fx = w.x;
    }
    spot = { x: fx, dir: act.dir === "left" ? -1 : 1 };
  }
  return spot;
}

// Horizontal bounds the camera must keep in frame for this scene. A fall is composed for the
// whole scene (standing + fallen extents), so the camera never jumps when the actor topples.
function sceneFrameBounds(sceneState, actorsX) {
  const actions = Array.isArray(sceneState.def.actions) ? sceneState.def.actions : [];
  let minX = Infinity, maxX = -Infinity, hasFall = false;
  sceneState.actors.forEach((a, i) => {
    const sc = a.ch.baseScale;
    const spot = fallSpotFor(a, actions);
    const x0 = spot ? spot.x : (actorsX[i] ?? a.def.x);
    let lo = x0 - 0.5 * sc, hi = x0 + 0.5 * sc;
    if (spot) {
      hasFall = true;
      const reach = FALL_REACH * sc;
      if (spot.dir < 0) lo = Math.min(lo, x0 - reach);
      else hi = Math.max(hi, x0 + reach);
    }
    minX = Math.min(minX, lo);
    maxX = Math.max(maxX, hi);
  });
  if (!Number.isFinite(minX)) return { hasFall: false, center: 0, fitDist: 0 };
  const center = (minX + maxX) / 2;
  // 0.42 m covers the always-on camera float (FLOAT_AIM x half-width <= 0.39 m) + look drift (0.02 m)
  const half = (maxX - minX) / 2 + 0.42;
  return { hasFall, center, fitDist: half / HALF_WIDTH_PER_DIST };
}

// Always-on camera float: a circular loop driven by GLOBAL film time so it never stops and
// never resets at a cut. It is a circle (equal x/y harmonics in quadrature) rather than a
// two-harmonic Lissajous on purpose: the loop speed is constant, so there is no slow phase
// where the frame nearly stops. (A 0.86/0.14 two-harmonic loop dropped to 57 % of its peak
// speed; in the dark low-contrast forest-night wide shot that left a 0.5 s window where the
// frame changed by less than the freezedetect threshold in a real generated riddle.)
// IMPORTANT: the camera POSITION float alone is only parallax (objects at the look depth stay
// put on screen), so the LOOK TARGET also sways with the same loop: the whole frame gently
// pans and tilts (a real hand-held float). That is what keeps every frame different in every
// shot, look and trailing hold (a freezedetect pass never sees a still frame).
// The aim sway is FLOAT_AIM (9 % of the half-width = ~49 px at 1080 px wide, constant speed
// ~2.4 px/frame) and stays inside the 19 % of the half-width the validator reserves for
// pointing arms (FRAME_SAFE); ~49 px of sway in 0.5 s is ~1.3 gray levels of MAFD even in the
// darkest wide hold (freezedetect threshold is 0.765 levels at n=0.003).
const FLOAT_W = 1.5; // rad/s -> one gentle loop about every 4.2 s
const FLOAT_AIM = 0.09; // look-target sway as a fraction of the half-width at the look depth
function cameraFloat(t, idx) {
  const a = t * FLOAT_W + idx * 1.7 + 0.6;
  const b = t * 2.1 + idx * 0.9 + 1.9;
  return {
    x: Math.cos(a),
    y: Math.sin(a),
    z: 0.80 * Math.cos(a + 1.1) + 0.20 * Math.sin(b + 0.5),
  };
}

function computeCamera(sceneState, timing, sceneDur, localT, p, t, actorsX) {
  const shot = sceneState.def.shot || "wide";
  const idx = sceneState.index;
  const hasReveal = !!sceneState.def.reveal;
  const distMul = hasReveal ? 1.12 : 1.0;
  const k = Easing.easeInOutCubic(clamp(p, 0, 1));
  const actorCenter = actorsX.length ? actorsX.reduce((a, b) => a + b, 0) / actorsX.length : 0;
  const frame = sceneFrameBounds(sceneState, actorsX);
  const fall = frame.hasFall;
  const fit = (d) => (fall ? Math.max(d, frame.fitDist) : d);
  const fl = cameraFloat(t, idx);
  // Aim sway in metres at the look depth for a camera at distance d (same px on screen in x and y).
  const aimAt = (d) => FLOAT_AIM * HALF_WIDTH_PER_DIST * d;
  // Silent pause scene: a dedicated hold drift (continuous lateral pan + slow push-in) on top
  // of the camera float. It is gentle but never stops, so the hold can never look frozen.
  if (sceneState.def.pause) {
    const hk = clamp(p, 0, 1);
    const dir = idx % 2 === 0 ? 1 : -1;
    const d = WIDE_DIST * distMul - 0.9 * hk;
    const a = aimAt(d);
    return {
      pos: { x: dir * (0.08 + 0.42 * hk) + fl.x * a * 0.6, y: WIDE_CAM_Y + 0.10 * Math.sin(hk * Math.PI) + fl.y * a * 0.6, z: d + fl.z * 0.26 },
      look: { x: dir * 0.30 * hk + fl.x * a * 1.6, y: WIDE_LOOK_Y + 0.03 * hk + fl.y * a * 1.6, z: 0 },
      fov: 34,
    };
  }
  let pos, look;
  if (shot === "close" && !fall) {
    // tight portrait framing: actor fills ~65% of the frame height; slow push-in
    const cx = actorCenter * 0.85;
    const d = lerp(6.45, 6.05, k) * distMul;
    const a = aimAt(d);
    pos = { x: cx + fl.x * a * 0.5, y: lerp(1.62, 1.5, k) + fl.y * a * 0.4, z: d + fl.z * 0.24 };
    look = { x: cx + fl.x * a + 0.015 * Math.sin(t * 0.31 + idx), y: lerp(1.3, 1.38, k) + fl.y * a, z: 0 };
  } else if (shot === "orbit") {
    // camera arcs ~50 degrees around the stage centre while looking at the actor
    const R = fit(10.3) * distMul;
    const ang = lerp(-0.44, 0.44, k) + 0.04 * Math.sin(t * 0.35 + idx);
    const cx = fall ? frame.center : actorCenter * 0.25;
    const d = Math.cos(ang) * R;
    const a = aimAt(Math.max(6, d));
    pos = { x: Math.sin(ang) * R + cx + fl.x * a * 0.5, y: WIDE_CAM_Y + 0.18 * Math.sin(k * Math.PI) + fl.y * a * 0.4, z: d + fl.z * 0.24 };
    look = { x: cx + fl.x * a + 0.015 * Math.sin(t * 0.31 + idx), y: WIDE_LOOK_Y + 0.06 * k + fl.y * a, z: 0 };
  } else if (shot === "follow") {
    // camera stays on the first actor and tracks its walk along x (a fall scene is
    // composed around the standing + fallen extents instead, so the topple stays in frame)
    if (fall) {
      const d = fit(8.9) * distMul;
      const a = aimAt(d);
      pos = { x: frame.center + fl.x * a * 0.5, y: lerp(WIDE_CAM_Y, PUSH_CAM_Y, 0.55) + fl.y * a * 0.4, z: d + fl.z * 0.22 };
      look = { x: frame.center + fl.x * a + 0.015 * Math.sin(t * 0.31 + idx), y: lerp(WIDE_LOOK_Y, PUSH_LOOK_Y, 0.45) + fl.y * a, z: 0 };
    } else {
      const fx = actorsX.length ? actorsX[0] : 0;
      const d = 8.9 * distMul;
      const a = aimAt(d);
      pos = { x: fx * 0.94 + fl.x * a * 0.5, y: lerp(WIDE_CAM_Y, PUSH_CAM_Y, 0.55) + fl.y * a * 0.4, z: d + fl.z * 0.24 };
      look = { x: fx * 0.97 + fl.x * a + 0.015 * Math.sin(t * 0.31 + idx), y: lerp(WIDE_LOOK_Y, PUSH_LOOK_Y, 0.45) + fl.y * a, z: 0 };
    }
  } else if (shot === "push_in") {
    const d = fit(lerp(WIDE_DIST, PUSH_IN_DIST, k)) * distMul;
    const a = aimAt(d);
    const cx = fall ? frame.center : actorCenter * 0.55 * k;
    pos = { x: cx + fl.x * a * 0.5, y: lerp(WIDE_CAM_Y, PUSH_CAM_Y, k) + fl.y * a * 0.4, z: d + fl.z * 0.24 };
    look = { x: cx + fl.x * a + 0.015 * Math.sin(t * 0.31 + idx), y: lerp(WIDE_LOOK_Y, PUSH_LOOK_Y, k) + fl.y * a, z: 0 };
  } else {
    // wide (and the safe fallback for a close shot that contains a fall)
    const d = fit(WIDE_DIST) * distMul;
    const a = aimAt(d);
    const cx = fall ? frame.center : 0;
    pos = { x: cx + fl.x * a * 0.5, y: WIDE_CAM_Y + fl.y * a * 0.4, z: d + fl.z * 0.30 };
    look = { x: cx + fl.x * a + 0.015 * Math.sin(t * 0.31 + idx), y: WIDE_LOOK_Y + fl.y * a, z: 0 };
  }
  return { pos, look, fov: 34 };
}

// ---------------------------------------------------------------- main factory
export function createStoryStage(stage, { story, timings, quality = "high" }) {
  const q = quality === "low" ? "low" : "high";
  const W = stage.W, H = stage.H;
  const renderer = new THREE.WebGLRenderer({
    antialias: q === "high",
    alpha: false,
    preserveDrawingBuffer: true,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  if (q === "high") {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  }
  renderer.domElement.style.width = "100%";
  renderer.domElement.style.height = "100%";
  renderer.domElement.style.display = "block";
  stage.glContainer.innerHTML = "";
  stage.glContainer.appendChild(renderer.domElement);

  const glErrors = [];
  const onLost = (ev) => {
    ev.preventDefault();
    glErrors.push("webglcontextlost");
    window.__STORY_CONTEXT_LOST__ = (window.__STORY_CONTEXT_LOST__ || 0) + 1;
    window.__STORY_ERRORS__ = window.__STORY_ERRORS__ || [];
    window.__STORY_ERRORS__.push("webglcontextlost");
  };
  renderer.domElement.addEventListener("webglcontextlost", onLost, false);
  window.__STORY_CONTEXT_LOST__ = window.__STORY_CONTEXT_LOST__ || 0;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, W / H, 0.1, 90);
  stage.onResize((w, h) => {
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  });

  const castMap = new Map(story.cast.map((c) => [c.id, c]));
  const lookIds = [...new Set(story.scenes.map((s) => s.look))];
  const looks = new Map();
  for (const lid of lookIds) {
    const look = buildLook(lid, q);
    scene.add(look.group);
    looks.set(lid, look);
  }
  const sceneStates = story.scenes.map((sc, i) => {
    const timing = timings.scenes[i];
    if (!timing) throw new Error(`timings.json has no entry for scene ${i}`);
    const look = looks.get(sc.look);
    const stObj = buildSceneState(sc, i, timing, castMap, look, q);
    scene.add(stObj.group);
    return stObj;
  });

  const visualWindows = timings.scenes.map((tm, i) => ({
    start: tm.start,
    end: i + 1 < timings.scenes.length ? timings.scenes[i + 1].start : timings.duration,
  }));
  const chapters = timings.scenes.map((tm, i) => ({
    title: tm.title, start: tm.start, end: visualWindows[i].end,
  }));
  const cues = timings.cues || [];
  let activeIdx = -1;

  function findSceneIndex(t) {
    for (let i = 0; i < visualWindows.length; i++) {
      if (t >= visualWindows[i].start && t < visualWindows[i].end) return i;
    }
    return visualWindows.length - 1;
  }

  function renderAt(t) {
    const idx = findSceneIndex(t);
    const sceneState = sceneStates[idx];
    const timing = sceneState.timing;
    const win = visualWindows[idx];
    const localT = Math.max(0, t - timing.start);
    const sceneDur = Math.max(0.05, timing.end - timing.start);
    const p = clamp(localT / sceneDur, 0, 1);
    const isPause = !!sceneState.def.pause;
    const activeCue = cues.find((c) => t >= c.start && t < c.end);
    const speaking = !isPause && !!activeCue && t <= timing.end + 0.08;

    if (activeIdx !== idx) {
      sceneStates.forEach((s, i) => { s.group.visible = i === idx; });
      const look = looks.get(sceneState.def.look);
      looks.forEach((l) => { l.group.visible = l === look; });
      scene.background = look.bg;
      scene.fog = new THREE.FogExp2(look.def.fog.color, look.def.fog.density);
      activeIdx = idx;
    }
    const look = looks.get(sceneState.def.look);

    for (const a of sceneState.actors) {
      updateActor(a, sceneState, timing, sceneDur, localT, p, t, isPause, speaking);
    }

    const cam = computeCamera(sceneState, timing, sceneDur, localT, p, t, sceneState.actors.map((a) => a.worldX));
    camera.fov = cam.fov;
    camera.position.set(cam.pos.x, cam.pos.y, cam.pos.z);
    camera.lookAt(cam.look.x, cam.look.y, cam.look.z);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);

    // ---------------- 2D overlay (alpha canvas over the WebGL layer)
    const ctx = stage.ctx;
    const def = look.def;
    drawBokehDust(ctx, W, H, t, { ...def.dust, seed: 900 + idx * 17 });

    // soft vignette
    const vg = ctx.createRadialGradient(W / 2, H * 0.48, H * 0.28, W / 2, H * 0.48, H * 0.72);
    vg.addColorStop(0, "rgba(0,0,0,0)");
    vg.addColorStop(1, `rgba(0,0,0,${def.vignette})`);
    ctx.save();
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();

    // scene title chip (top-left, inside safe area)
    stage.drawChip(sceneState.def.title, stage.safe.left, stage.safe.top, {
      size: 22, weight: 700, padX: 15, padY: 8,
      bg: "rgba(8,12,20,0.52)", border: "rgba(255,255,255,0.24)", color: "#F8FAFC",
      dotColor: def.accent, alpha: 0.9,
    });

    // reveal banner (top-center, clear of the character's head)
    if (sceneState.def.reveal && p >= 0.08) {
      const rv = clamp((p - 0.08) / 0.2, 0, 1);
      const e = Easing.easeOutCubic(rv);
      const rvText = String(sceneState.def.reveal).toUpperCase();
      const y = stage.safe.top + 118 - (1 - e) * 14;
      // dark plate for contrast against bright skies
      ctx.save();
      ctx.globalAlpha = 0.55 * e;
      ctx.font = '800 92px Inter, -apple-system, "Segoe UI", sans-serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const tw = Math.min(stage.safe.w - 44, ctx.measureText(rvText).width);
      ctx.fillStyle = "rgba(9,13,24,0.62)";
      ctx.beginPath();
      ctx.roundRect(W / 2 - tw / 2 - 34, y - 66, tw + 68, 132, 30);
      ctx.fill();
      ctx.restore();
      stage.drawText(rvText, W / 2, y, {
        size: 92, weight: 800, color: def.revealColor, align: "center", baseline: "middle",
        maxWidth: stage.safe.w - 60, alpha: e, strokeColor: "#121826", strokeWidth: 8,
        shadowBlur: 26, role: "reveal",
      });
    }

    // captions (max 2 lines, inside safe area, clear of the character's feet)
    if (activeCue) {
      const enter = Easing.easeOutCubic(clamp((t - activeCue.start) / 0.14, 0, 1));
      const exit = Easing.easeOutCubic(clamp((activeCue.end - t) / 0.12, 0, 1));
      const alpha = Math.min(enter, exit);
      const lines = (activeCue.lines && activeCue.lines.length ? activeCue.lines : [activeCue.text]).slice(0, 2);
      const size = 40;
      const lineH = 48;
      const padX = 30, padY = 16;
      ctx.save();
      ctx.font = `700 ${size}px Inter, -apple-system, "Segoe UI", sans-serif`;
      let maxW = 0;
      for (const ln of lines) maxW = Math.max(maxW, ctx.measureText(ln).width);
      ctx.restore();
      const boxW = Math.min(stage.safe.w, maxW + padX * 2);
      const boxH = lines.length * lineH + padY * 2;
      const cy = stage.safe.bottom - 78 + (1 - enter) * 10;
      ctx.save();
      ctx.globalAlpha = alpha * 0.9;
      ctx.fillStyle = "rgba(9,13,23,0.82)";
      ctx.beginPath();
      ctx.roundRect(W / 2 - boxW / 2, cy - boxH / 2, boxW, boxH, 20);
      ctx.fill();
      ctx.strokeStyle = def.captionAccent;
      ctx.globalAlpha = alpha * 0.5;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
      lines.forEach((ln, li) => {
        const ly = cy - ((lines.length - 1) * lineH) / 2 + li * lineH;
        stage.drawText(ln, W / 2, ly, {
          size, weight: 700, color: "#FFFFFF", align: "center", baseline: "middle",
          maxWidth: boxW - padX * 2, alpha, role: "caption",
        });
      });
    }

    stage.drawChapterRail(t, chapters, { accent: def.accent });
    window.__STORY_OVERLAY_STATE__ = { scene: idx, t, p, speaking, glErrors };
  }

  return {
    renderAt,
    info() {
      return {
        quality: q,
        antialias: q === "high",
        shadows: q === "high",
        shadowMapSize: q === "high" ? 1024 : 0,
        shadowMapType: q === "high" ? "PCFSoft" : "off",
        toneMapping: "ACESFilmic",
        renderer: renderer.getContext().getParameter(renderer.getContext().VERSION),
        looks: [...looks.keys()],
        scenes: sceneStates.length,
        glErrors,
        contextLost: window.__STORY_CONTEXT_LOST__ || 0,
      };
    },
  };
}

// Exposed for a deterministic test sheet page / tooling.
export const STORY_KIT_INTERNALS = { HIP_Y, HIP_X, L1, L2, ANKLE_Y, SHOULDER_Y, SHOULDER_X, solveLeg, gaitFeet, COLOR_HEX, KIND_DEFAULTS, LOOK_DEFS };
