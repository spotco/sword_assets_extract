import * as THREE from "../web_level_viewer/vendor/three.module.js";
import {
  HD2DLightingRig,
  LIGHTING_PRESETS,
  buildMapGeometry,
  createActorMaterialSet,
  createMapMaterialPair,
} from "../shared/lighting_fx.js";

const LEVEL_ROOT = "../extracted/web_levels";
const CHAR_ROOT = "../extracted/characters";

const DEFAULT_MAP = "stage_alm-os-da00201"; // Sunlit Elaman Bazaar
const DEFAULT_CHAR = "hknightspaladinfset01"; // Gloria (Union Paladin)

const MAP_LABELS = {
  "stage_alm-os-da00201": "Elaman Sunlit Bazaar (stage_alm-os-da00201)",
  "stage_home-os-da00101-002": "Convallaria Town Square (stage_home-os-da00101-002)",
  "stage_city-os-da01702": "Waverun Harbor Pier (stage_city-os-da01702)",
  "stage_city-ca-da00101": "Stone Bridge Fortress (stage_city-ca-da00101)",
  "stage_gh-os-da00101-00": "Union Courtyard Plaza (stage_gh-os-da00101-00)",
  "stage_plain-cp-ni00301": "Moonlit Military Camp (stage_plain-cp-ni00301)",
  "stage_desert-os-da01201": "Desert Oasis (stage_desert-os-da01201)",
};

const els = {
  canvas: document.getElementById("demoCanvas"),
  mapSelect: document.getElementById("mapSelect"),
  charSelect: document.getElementById("charSelect"),
  lightingPills: document.getElementById("lightingPills"),
  showGrid: document.getElementById("showGrid"),
  btnResetCam: document.getElementById("btnResetCam"),
  hudPortrait: document.getElementById("hudPortrait"),
  hudHeroName: document.getElementById("hudHeroName"),
  hudHeroSub: document.getElementById("hudHeroSub"),
  hudRoster: document.getElementById("hudRoster"),
  hudCoords: document.getElementById("hudCoords"),
  loadingOverlay: document.getElementById("loadingOverlay"),
  loadingSub: document.getElementById("loadingSub"),
};

const params = new URLSearchParams(window.location.search);

// --- Three.js Scene ---
const renderer = new THREE.WebGLRenderer({ canvas: els.canvas, antialias: true, alpha: false });
renderer.setClearColor(0x141923, 1);
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const mapGroup = new THREE.Group();
const gridGroup = new THREE.Group();
const fxGroup = new THREE.Group();
scene.add(mapGroup, gridGroup, fxGroup);
gridGroup.visible = false;

const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, -200, 1000);
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
const lighting = new HD2DLightingRig(renderer, scene, camera);

// --- Shared Sprite Canvas (128x128 crisp pixel-art composite of body + weapon) ---
const SPRITE_TEX_SIZE = 128;
const SPRITE_WORLD_SIZE = 128 / 43.0; // exact Unity PPU=43 world scale (~2.98 tiles)
const spriteCanvas = document.createElement("canvas");
spriteCanvas.width = SPRITE_TEX_SIZE;
spriteCanvas.height = SPRITE_TEX_SIZE;
const spriteCtx = spriteCanvas.getContext("2d");

const heroTexture = new THREE.CanvasTexture(spriteCanvas);
heroTexture.magFilter = THREE.NearestFilter;
heroTexture.minFilter = THREE.NearestFilter;
heroTexture.colorSpace = THREE.SRGBColorSpace;
heroTexture.generateMipmaps = false;

const heroGeom = new THREE.PlaneGeometry(SPRITE_WORLD_SIZE, SPRITE_WORLD_SIZE);
// Anchor quad bottom at pivot Y (canvas anchor y=112 out of 128 => bottom is 16px below feet)
const ANCHOR_Y_PX = 112;
heroGeom.translate(0, (ANCHOR_Y_PX - SPRITE_TEX_SIZE / 2) / 43.0, 0);

const heroMatSet = createActorMaterialSet(heroTexture);
const heroMesh = new THREE.Mesh(heroGeom, heroMatSet.lit);
heroMesh.customDepthMaterial = heroMatSet.depth;
heroMesh.castShadow = true;
heroMesh.renderOrder = 15;
scene.add(heroMesh);

// Ground contact shadow & destination target ring
const shadowCanvas = document.createElement("canvas");
shadowCanvas.width = 64;
shadowCanvas.height = 64;
const sctx = shadowCanvas.getContext("2d");
const grad = sctx.createRadialGradient(32, 32, 4, 32, 32, 28);
grad.addColorStop(0, "rgba(0,0,0,0.52)");
grad.addColorStop(0.65, "rgba(0,0,0,0.28)");
grad.addColorStop(1, "rgba(0,0,0,0)");
sctx.fillStyle = grad;
sctx.fillRect(0, 0, 64, 64);
const shadowTex = new THREE.CanvasTexture(shadowCanvas);

const heroShadow = new THREE.Mesh(
  new THREE.PlaneGeometry(0.95, 0.95),
  new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, side: THREE.DoubleSide }),
);
heroShadow.renderOrder = 12;
scene.add(heroShadow);

const destMarkerMat = new THREE.MeshBasicMaterial({
  color: 0xe5b95c,
  transparent: true,
  opacity: 0.55,
  depthWrite: false,
  side: THREE.DoubleSide,
});
const destMarker = new THREE.Mesh(new THREE.RingGeometry(0.24, 0.38, 4), destMarkerMat);
destMarker.visible = false;
destMarker.renderOrder = 14;
fxGroup.add(destMarker);

// --- Game & Viewer State ---
const state = {
  ready: false,
  levels: [],
  characters: [],
  mapName: params.get("map") || DEFAULT_MAP,
  charSlug: params.get("char") || DEFAULT_CHAR,
  exportTransform: null,
  invBasisMatrix: new THREE.Matrix4(),
  tileMap: new Map(), // "gx,gz" -> { gx, gz, y, exportPos, tile }
  walkableTiles: [],
  tilePickMeshes: [],
  mapMaterials: {},
  animatedMaterials: [],
  billboardMeshes: [],

  // Character assets
  charData: null,
  sheetImg: null,
  weaponData: null,
  weaponImg: null,

  // Player physics in true Unity world coordinates (x, y, z) where Y is vertical up!
  player: {
    x: 0,
    y: 0,
    z: 0,
    vy: 0,
    jumpHeight: 0,
    grounded: true,
    facingX: 0,
    facingZ: -1,
    dir: "RF",
    action: "idle",
    lockedAction: null, // "attack", "Exskill", "jumpUp", "cheer", etc.
    animTime: 0,
    path: [], // array of { gx, gz, y }
    lastSpriteKey: "",
  },

  // Camera (orthographic smooth follow)
  cam: {
    yaw: 0,
    pitch: 0,
    distance: 42,
    zoom: 12.5,
    target: new THREE.Vector3(),
    up: new THREE.Vector3(0, 1, 0),
    baseYaw: 0,
    basePitch: 0,
    orbiting: false,
    moved: false,
    lastMouse: { x: 0, y: 0 },
  },
  keys: new Set(),
  lastTime: performance.now(),
};

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load ${url}`));
    img.src = url;
  });
}

function buildExportTransform(payload) {
  const basis = payload?.metadata?.exportFrame?.basis || payload?.exportFrame?.basis;
  if (!basis) {
    const m = new THREE.Matrix4();
    return {
      axisX: new THREE.Vector3(1, 0, 0),
      axisY: new THREE.Vector3(0, 1, 0),
      axisZ: new THREE.Vector3(0, 0, 1),
      matrix: m,
      invMatrix: m.clone(),
    };
  }
  const axisX = new THREE.Vector3(basis.right.x, basis.up.x, basis.forward.x).normalize();
  const axisY = new THREE.Vector3(basis.right.y, basis.up.y, basis.forward.y).normalize();
  const axisZ = new THREE.Vector3(basis.right.z, basis.up.z, basis.forward.z).normalize();
  const matrix = new THREE.Matrix4().makeBasis(axisX, axisY, axisZ);
  const invMatrix = matrix.clone().invert();
  return { axisX, axisY, axisZ, matrix, invMatrix };
}

function worldToExport(wx, wy, wz) {
  const et = state.exportTransform;
  return new THREE.Vector3(wx, wy, wz).applyMatrix4(et.matrix);
}

function exportToWorld(ex, ey, ez) {
  const et = state.exportTransform;
  return new THREE.Vector3(ex, ey, ez).applyMatrix4(et.invMatrix);
}

// --- Material & Map Builder (reusing exact URP visual fixes!) ---
function flipbookForMat(mat) {
  const raw = mat?.colors?._FlipbookXYS;
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const columns = Math.max(1, Math.round(Number(raw[0]) || 0));
  const rows = Math.max(1, Math.round(Number(raw[1]) || 0));
  if (columns * rows <= 1) return null;
  return { columns, rows, speed: Number(raw[2]) || 1, startFrame: Number(raw[3]) || 0 };
}

function baseColorForMat(mat) {
  const raw = mat?.colors?._BaseColor || mat?.colors?._Color;
  if (!Array.isArray(raw) || raw.length < 3) return new THREE.Color(0xffffff);
  return new THREE.Color(
    THREE.MathUtils.clamp(Number(raw[0]) || 0, 0, 1),
    THREE.MathUtils.clamp(Number(raw[1]) || 0, 0, 1),
    THREE.MathUtils.clamp(Number(raw[2]) || 0, 0, 1),
  );
}

function buildThreeMaterial(matRecord, mapUrlBase, texLoader) {
  const name = (matRecord?.name || "").toLowerCase();
  const floats = matRecord?.floats || {};
  const keywords = String(matRecord?.keywords || "");
  const queue = Number(matRecord?.renderQueue ?? -1);
  const flipbook = flipbookForMat(matRecord);
  const isWater = name.includes("water");

  let transparent = false;
  let alphaTest = 0;
  let depthWrite = true;
  let opacity = 1.0;

  if (flipbook) {
    transparent = true; alphaTest = 0.04; depthWrite = false;
  } else if (isWater) {
    const col = matRecord?.colors?._Color || matRecord?.colors?._BaseColor;
    transparent = true; depthWrite = false;
    opacity = Array.isArray(col) && col.length >= 4 ? THREE.MathUtils.clamp(Number(col[3]) || 0.72, 0.2, 0.96) : 0.72;
  } else {
    const surface = Number(floats._Surface ?? 0);
    const dstBlend = Number(floats._DstBlend ?? 0);
    const alphaClip = Number(floats._AlphaClip ?? 0) >= 0.5 || keywords.includes("_ALPHATEST_ON") || (queue >= 2400 && queue < 2600);
    const cutoff = Number.isFinite(Number(floats._Cutoff)) ? THREE.MathUtils.clamp(Number(floats._Cutoff), 0.05, 0.95) : 0.5;
    if (surface >= 0.5 || dstBlend === 10 || queue >= 2900) {
      const col = matRecord?.colors?._BaseColor || matRecord?.colors?._Color;
      transparent = true; depthWrite = false; alphaTest = alphaClip ? cutoff : 0.01;
      opacity = Array.isArray(col) && col.length >= 4 ? THREE.MathUtils.clamp(Number(col[3]), 0.05, 1.0) : 1.0;
    } else if (alphaClip || matRecord?.isSprite) {
      transparent = false; alphaTest = cutoff; depthWrite = true;
    }
  }

  let tex = null;
  if (matRecord?.mainTexture?.path) {
    tex = texLoader.load(`${mapUrlBase}/${matRecord.mainTexture.path}`);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    const sc = matRecord.mainTexture.scale;
    const of = matRecord.mainTexture.offset;
    tex.repeat.set(sc ? Number(sc[0]) || 1 : 1, sc ? Number(sc[1]) || 1 : 1);
    tex.offset.set(of ? Number(of[0]) || 0 : 0, of ? Number(of[1]) || 0 : 0);
    if (flipbook) {
      tex.repeat.set(1 / flipbook.columns, 1 / flipbook.rows);
    }
  }

  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    color: baseColorForMat(matRecord),
    transparent,
    opacity,
    alphaTest,
    depthWrite,
    side: THREE.DoubleSide,
  });
  if (flipbook) {
    mat.blending = THREE.AdditiveBlending;
    mat.userData.flipbook = flipbook;
    state.animatedMaterials.push(mat);
  } else if (isWater && tex) {
    mat.userData.waterScroll = true;
    state.animatedMaterials.push(mat);
  }
  return mat;
}

function clearGroup(group) {
  for (const ch of [...group.children]) {
    group.remove(ch);
    if (ch.geometry) ch.geometry.dispose();
    if (ch.material) {
      const mats = Array.isArray(ch.material) ? ch.material : [ch.material];
      for (const m of mats) {
        if (m.map) m.map.dispose();
        m.dispose();
      }
    }
  }
}

async function loadMap(mapName) {
  state.mapName = mapName;
  els.loadingOverlay.hidden = false;
  els.loadingSub.textContent = `Loading ${MAP_LABELS[mapName] || mapName}…`;

  const base = `${LEVEL_ROOT}/${mapName}`;
  const [gridData, meshesData, matsData] = await Promise.all([
    fetch(`${base}/grid.json`).then((r) => r.json()),
    fetch(`${base}/meshes.json`).then((r) => r.json()),
    fetch(`${base}/materials.json`).then((r) => r.json()),
  ]);

  clearGroup(mapGroup);
  clearGroup(gridGroup);
  state.animatedMaterials = [];
  state.billboardMeshes = [];
  state.tileMap.clear();
  state.walkableTiles = [];
  state.tilePickMeshes = [];
  state.exportTransform = buildExportTransform(gridData);

  // Build Three.js materials (paired unlit + PBR lit)
  const texLoader = new THREE.TextureLoader();
  const matCache = {};
  for (const m of matsData.materials || []) {
    matCache[m.id] = createMapMaterialPair(m, base, texLoader, state.animatedMaterials);
  }
  const fallbackPair = {
    basic: new THREE.MeshBasicMaterial({ color: 0x7a8899, side: THREE.DoubleSide }),
    lit: new THREE.MeshStandardMaterial({ color: 0x8b99aa, roughness: 0.9, side: THREE.DoubleSide }),
    isWater: false,
    isCutout: false,
    isFlipbook: false,
  };

  // Build map meshes with outward-facing normals
  const mapMeshList = [];
  for (const inst of meshesData.instances || []) {
    const geom = buildMapGeometry(inst);
    const pairs = (inst.materialIds || []).map((id) => matCache[id] || fallbackPair);
    const activePairs = pairs.length ? pairs : [fallbackPair];
    const isLit = lighting.preset !== "standard";
    const mats = activePairs.map((p) => (isLit ? p.lit : p.basic));
    const mesh = new THREE.Mesh(geom, mats.length === 1 ? mats[0] : mats);
    mesh.userData.matPairs = activePairs;
    mesh.renderOrder = 1;
    mapGroup.add(mesh);
    mapMeshList.push(mesh);
  }

  // Index walkable tactical grid tiles in true Unity world coordinates
  const tileGeom = new THREE.PlaneGeometry(0.92, 0.92);
  tileGeom.rotateX(-Math.PI / 2);
  tileGeom.applyMatrix4(state.exportTransform.matrix);
  const walkMat = new THREE.MeshBasicMaterial({ color: 0x57c598, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide });
  const pickMat = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
  const tileEdgeMat = new THREE.LineBasicMaterial({ color: 0x9cf0cc, transparent: true, opacity: 0.45 });

  for (const tile of gridData.tiles || []) {
    const isWalk = tile.walkability === "enter" || tile.walkability === "enter-grass";
    if (!isWalk) continue;
    const p = tile.position;
    const wp = exportToWorld(p.x, p.y, p.z);
    const gx = Math.round(wp.x);
    const gz = Math.round(wp.z);
    const entry = {
      gx,
      gz,
      wx: wp.x,
      wy: wp.y,
      wz: wp.z,
      exportPos: new THREE.Vector3(p.x, p.y, p.z),
      tile,
    };
    const key = `${gx},${gz}`;
    // Keep highest walkable tile if stacked
    if (!state.tileMap.has(key) || state.tileMap.get(key).wy < wp.y) {
      state.tileMap.set(key, entry);
    }

    // Visual overlay tile (shown when Walk Grid checked)
    const visTile = new THREE.Mesh(tileGeom, walkMat);
    visTile.position.copy(entry.exportPos).addScaledVector(state.exportTransform.axisY, 0.04);
    visTile.renderOrder = 11;
    gridGroup.add(visTile);
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(tileGeom), tileEdgeMat);
    edge.position.copy(visTile.position);
    edge.renderOrder = 12;
    gridGroup.add(edge);

    // Invisible click-to-walk picker tile (always active!)
    const picker = new THREE.Mesh(tileGeom, pickMat);
    picker.position.copy(visTile.position);
    picker.userData.tileEntry = entry;
    scene.add(picker);
    state.tilePickMeshes.push(picker);
  }
  state.walkableTiles = [...state.tileMap.values()];

  // Align ground shadow & destination marker to true horizontal ground plane
  const groundQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), state.exportTransform.axisY);
  heroShadow.quaternion.copy(groundQuat);
  destMarker.quaternion.copy(groundQuat);

  // Pick spawn tile near the centroid of WALKABLE tiles, preferring open courtyard tiles (4 neighbors)
  let cx = 0, cz = 0;
  for (const t of state.walkableTiles) { cx += t.wx; cz += t.wz; }
  if (state.walkableTiles.length) { cx /= state.walkableTiles.length; cz /= state.walkableTiles.length; }
  let spawn = state.walkableTiles[0];
  let bestScore = Infinity;
  for (const t of state.walkableTiles) {
    let neighbors = 0;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nb = state.tileMap.get(`${t.gx + dx},${t.gz + dz}`);
      if (nb && Math.abs(nb.wy - t.wy) <= 1.35) neighbors += 1;
    }
    const dist = Math.hypot(t.wx - cx, t.wz - cz);
    const score = dist - neighbors * 1.25;
    if (score < bestScore) {
      bestScore = score;
      spawn = t;
    }
  }
  if (spawn) {
    state.player.x = spawn.wx;
    state.player.y = spawn.wy;
    state.player.z = spawn.wz;
  }
  state.player.path = [];
  state.player.jumpHeight = 0;
  state.player.vy = 0;
  state.player.grounded = true;
  destMarker.visible = false;

  // Set default camera from grid.json defaultCamera
  const dc = gridData.metadata?.defaultCamera;
  if (dc?.forward) {
    const back = new THREE.Vector3(-dc.forward.x, -dc.forward.y, -dc.forward.z).normalize();
    state.cam.baseYaw = Math.atan2(back.x, back.z);
    state.cam.basePitch = Math.atan2(back.y, Math.hypot(back.x, back.z));
    state.cam.up.set(dc.up?.x ?? 0, dc.up?.y ?? 1, dc.up?.z ?? 0).normalize();
  } else {
    state.cam.baseYaw = 0;
    state.cam.basePitch = 0;
    state.cam.up.set(0, 1, 0);
  }
  resetCamera(true);
  lighting.configureForMap(state.exportTransform, new THREE.Vector3(cx, state.player.y, cz), 15);
  lighting.registerMapMeshes(mapMeshList);
  lighting.registerActors([{ mesh: heroMesh, shadow: heroShadow, matSet: heroMatSet }]);
  updateHudHero();
  els.loadingOverlay.hidden = false;
  // Wait briefly for textures to decode
  await new Promise((r) => setTimeout(r, 250));
  els.loadingOverlay.hidden = true;
}

function resetCamera(snap = false) {
  state.cam.yaw = state.cam.baseYaw;
  state.cam.pitch = state.cam.basePitch;
  state.cam.zoom = 11.5;
  if (snap) {
    state.cam.target.copy(worldToExport(state.player.x, state.player.y + 0.6, state.player.z));
  }
  resizeRenderer();
}

// --- Character Loader & Sprite Compositor ---
async function loadCharacter(slug) {
  state.charSlug = slug;
  const base = `${CHAR_ROOT}/${slug}`;
  const data = await fetch(`${base}/character.json`).then((r) => r.json());
  state.charData = data;
  state.sheetImg = await loadImage(`${base}/${data.sheet.path}`);

  state.weaponData = null;
  state.weaponImg = null;
  if (data.defaultWeapon) {
    const w = (data.weapons || []).find((x) => x.id === data.defaultWeapon);
    if (w) {
      state.weaponData = w;
      try {
        state.weaponImg = await loadImage(`${base}/${w.sheet.path}`);
      } catch {
        state.weaponImg = null;
      }
    }
  }
  state.player.lockedAction = null;
  state.player.animTime = 0;
  state.player.lastSpriteKey = "";
  updateHudHero();
  renderRosterChips();
}

function updateHudHero() {
  const c = state.charData;
  if (!c) return;
  els.hudHeroName.textContent = c.displayName;
  const wLabel = state.weaponData ? ` · ${state.weaponData.id}` : "";
  const mapShort = (MAP_LABELS[state.mapName] || state.mapName).split(" (")[0];
  els.hudHeroSub.textContent = `${c.faction}${wLabel} · ${mapShort}`;
  if (c.portrait) {
    els.hudPortrait.src = `${CHAR_ROOT}/${c.slug}/${c.portrait}`;
    els.hudPortrait.hidden = false;
  } else {
    els.hudPortrait.hidden = true;
  }
}

function pickClip(action, dir) {
  const anims = state.charData?.animations || {};
  const fallbackMap = {
    run: ["run", "walk", "move"],
    walk: ["walk", "move", "run"],
    idle: ["idle", "wait", "stand"],
    jump: ["jumpUp", "jump", "dodge", "walk"],
    attack: ["attack", "attack2", "attack3"],
    skill: ["Exskill", "Exskill2", "cast", "attack2", "attack"],
    emote: ["cheer", "nod", "anime1", "idle"],
  };
  const list = fallbackMap[action] || [action];
  for (const act of list) {
    if (anims[`${act}_${dir}`]) return anims[`${act}_${dir}`];
    if (anims[act]) return anims[act];
    for (const d of ["RF", "LF", "RB", "LB"]) {
      if (anims[`${act}_${d}`]) return anims[`${act}_${d}`];
    }
  }
  return Object.values(anims)[0] || null;
}

function frameAtTime(clip, t) {
  const frames = clip?.frames || [];
  if (!frames.length) return null;
  let chosen = frames[0];
  for (let i = 0; i < frames.length; i += 1) {
    if (frames[i].t <= t + 1e-4) chosen = frames[i];
    else break;
  }
  return chosen;
}

function drawLayerToCanvas(img, sp, flipX, offsetX = 0, offsetY = 0) {
  if (!img || !sp) return;
  const ppu = sp.ppu || 43;
  const cx = SPRITE_TEX_SIZE / 2 + Math.round(offsetX * ppu);
  const cy = ANCHOR_Y_PX - Math.round(offsetY * ppu);
  const pivotX = sp.pivotX * sp.w;
  const pivotY = (1 - sp.pivotY) * sp.h;
  spriteCtx.save();
  spriteCtx.imageSmoothingEnabled = false;
  spriteCtx.translate(cx, cy);
  if (flipX) spriteCtx.scale(-1, 1);
  spriteCtx.drawImage(img, sp.x, sp.y, sp.w, sp.h, Math.round(-pivotX), Math.round(-pivotY), sp.w, sp.h);
  spriteCtx.restore();
}

function updateHeroSpriteTexture(clip, t) {
  if (!clip || !state.sheetImg) return;
  const frame = frameAtTime(clip, t);
  if (!frame) return;

  const wAnims = state.weaponData?.animations || {};
  const wKey = clip.dir ? `${clip.action}_${clip.dir}` : clip.action;
  const wClip = wAnims[wKey] || wAnims[clip.action] || null;
  const wFrame = wClip ? frameAtTime(wClip, t % Math.max(wClip.duration, 0.033)) : null;

  const key = `${state.charSlug}|${frame.sprite}|${Boolean(frame.flipX)}|${(frame.offset || []).join(",")}|${wFrame?.sprite || ""}`;
  if (key === state.player.lastSpriteKey) return;
  state.player.lastSpriteKey = key;

  spriteCtx.clearRect(0, 0, SPRITE_TEX_SIZE, SPRITE_TEX_SIZE);
  const bodySp = frame.sprite ? state.charData.sprites[frame.sprite] : null;
  const wSp = wFrame?.sprite ? state.weaponData?.sprites?.[wFrame.sprite] : null;
  const flipX = Boolean(frame.flipX);
  const offset = frame.offset || [0, 0, 0];
  const wOffset = frame.weaponOffset || [0, 0, -0.01];
  const weaponBehind = wOffset[2] > 0;

  if (weaponBehind && state.weaponImg && wSp) {
    drawLayerToCanvas(state.weaponImg, wSp, flipX, offset[0] + wOffset[0], offset[1] + wOffset[1]);
  }
  if (bodySp) {
    drawLayerToCanvas(state.sheetImg, bodySp, flipX, offset[0], offset[1]);
  }
  if (!weaponBehind && state.weaponImg && wSp) {
    drawLayerToCanvas(state.weaponImg, wSp, flipX, offset[0] + wOffset[0], offset[1] + wOffset[1]);
  }
  heroTexture.needsUpdate = true;
}

// --- Walkability & A* Pathfinding ---
function tileAtWorld(wx, wz) {
  return state.tileMap.get(`${Math.round(wx)},${Math.round(wz)}`) || null;
}

function canStepTo(wx, wz, curY) {
  const t = tileAtWorld(wx, wz);
  if (!t) return null;
  if (Math.abs(t.wy - curY) > 1.35) return null;
  return t;
}

function findTilePath(startGx, startGz, goalGx, goalGz) {
  const startKey = `${startGx},${startGz}`;
  const goalKey = `${goalGx},${goalGz}`;
  if (!state.tileMap.has(goalKey)) return [];
  if (startKey === goalKey) return [];

  const open = [{ gx: startGx, gz: startGz, g: 0, f: Math.abs(goalGx - startGx) + Math.abs(goalGz - startGz) }];
  const cameFrom = new Map();
  const gScore = new Map([[startKey, 0]]);
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];

  while (open.length > 0) {
    open.sort((a, b) => a.f - b.f);
    const cur = open.shift();
    const cKey = `${cur.gx},${cur.gz}`;
    if (cKey === goalKey) {
      const path = [];
      let k = cKey;
      while (k && k !== startKey) {
        const t = state.tileMap.get(k);
        if (t) path.push(t);
        k = cameFrom.get(k);
      }
      return path.reverse();
    }
    const curTile = state.tileMap.get(cKey);
    const curY = curTile ? curTile.wy : state.player.y;
    for (const [dx, dz] of dirs) {
      const nx = cur.gx + dx;
      const nz = cur.gz + dz;
      const nKey = `${nx},${nz}`;
      const nt = state.tileMap.get(nKey);
      if (!nt || Math.abs(nt.wy - curY) > 1.35) continue;
      const ng = cur.g + 1;
      if (ng < (gScore.get(nKey) ?? Infinity)) {
        cameFrom.set(nKey, cKey);
        gScore.set(nKey, ng);
        open.push({ gx: nx, gz: nz, g: ng, f: ng + Math.abs(goalGx - nx) + Math.abs(goalGz - nz) });
      }
    }
  }
  return [];
}

function triggerOneShotAction(kind) {
  if (!state.charData) return;
  if (kind === "jump") {
    if (state.player.grounded) {
      state.player.grounded = false;
      state.player.vy = 5.4;
      state.player.lockedAction = "jump";
      state.player.animTime = 0;
    }
    return;
  }
  state.player.path = [];
  destMarker.visible = false;
  state.player.lockedAction = kind;
  state.player.animTime = 0;
}

function updateCameraAndBillboards() {
  const horiz = Math.cos(state.cam.pitch) * state.cam.distance;
  camera.position.set(
    state.cam.target.x + Math.sin(state.cam.yaw) * horiz,
    state.cam.target.y + Math.sin(state.cam.pitch) * state.cam.distance,
    state.cam.target.z + Math.cos(state.cam.yaw) * horiz,
  );
  camera.up.copy(state.cam.up);
  camera.lookAt(state.cam.target);
  camera.updateMatrixWorld();

  // Keep hero sprite billboarded cleanly toward camera with true world vertical axisY
  const upAxis = state.exportTransform.axisY;
  const toCam = new THREE.Vector3().subVectors(camera.position, heroMesh.position);
  toCam.addScaledVector(upAxis, -toCam.dot(upAxis));
  if (toCam.lengthSq() > 1e-6) {
    toCam.normalize();
    const rightAxis = new THREE.Vector3().crossVectors(upAxis, toCam).normalize();
    const m = new THREE.Matrix4().makeBasis(rightAxis, upAxis, toCam);
    heroMesh.quaternion.setFromRotationMatrix(m);
  }
}

function computeScreenAlignedWorldAxes() {
  const camRight = new THREE.Vector3();
  const camUp = new THREE.Vector3();
  const camBack = new THREE.Vector3();
  camera.updateMatrixWorld();
  camera.matrixWorld.extractBasis(camRight, camUp, camBack);
  // Convert camera screen-right and screen-up into Unity world XZ plane
  const wRight = exportToWorld(camRight.x, camRight.y, camRight.z);
  wRight.y = 0;
  if (wRight.lengthSq() > 1e-6) wRight.normalize();
  const wUp = exportToWorld(camUp.x, camUp.y, camUp.z);
  wUp.y = 0;
  if (wUp.lengthSq() > 1e-6) wUp.normalize();
  return { wRight, wUp };
}

function facingDirFromWorldVector(vx, vz) {
  // Project world movement vector onto current camera screen-right and screen-up
  const { wRight, wUp } = computeScreenAlignedWorldAxes();
  const sx = vx * wRight.x + vz * wRight.z;
  const sy = vx * wUp.x + vz * wUp.z;
  if (sy > 0.15) return sx >= 0 ? "RB" : "LB";
  return sx >= 0 ? "RF" : "LF";
}

function stepSimulation(dt) {
  const p = state.player;

  // Camera keyboard orbit (Q / E)
  if (state.keys.has("q")) state.cam.yaw += 1.6 * dt;
  if (state.keys.has("e")) state.cam.yaw -= 1.6 * dt;

  // Movement input (WASD / Arrows)
  let inX = 0;
  let inY = 0;
  if (state.keys.has("d") || state.keys.has("arrowright")) inX += 1;
  if (state.keys.has("a") || state.keys.has("arrowleft")) inX -= 1;
  if (state.keys.has("w") || state.keys.has("arrowup")) inY += 1;
  if (state.keys.has("s") || state.keys.has("arrowdown")) inY -= 1;

  const sprinting = state.keys.has("shift");
  const moveSpeed = sprinting ? 5.2 : 3.4;
  let moving = false;
  let mvX = 0;
  let mvZ = 0;

  if (inX !== 0 || inY !== 0) {
    // Manual input cancels click-to-walk path and non-jump locked actions
    p.path = [];
    destMarker.visible = false;
    if (p.lockedAction && p.lockedAction !== "jump") p.lockedAction = null;

    const { wRight, wUp } = computeScreenAlignedWorldAxes();
    mvX = wRight.x * inX + wUp.x * inY;
    mvZ = wRight.z * inX + wUp.z * inY;
    const len = Math.hypot(mvX, mvZ) || 1;
    mvX /= len;
    mvZ /= len;

    const stepX = mvX * moveSpeed * dt;
    const stepZ = mvZ * moveSpeed * dt;

    // Sliding collision against walkable tiles
    const nextBoth = canStepTo(p.x + stepX, p.z + stepZ, p.y);
    if (nextBoth) {
      p.x += stepX;
      p.z += stepZ;
      p.y += (nextBoth.wy - p.y) * Math.min(1, dt * 14);
      moving = true;
    } else {
      const nextX = canStepTo(p.x + stepX, p.z, p.y);
      const nextZ = canStepTo(p.x, p.z + stepZ, p.y);
      if (nextX) {
        p.x += stepX;
        p.y += (nextX.wy - p.y) * Math.min(1, dt * 14);
        moving = true;
      } else if (nextZ) {
        p.z += stepZ;
        p.y += (nextZ.wy - p.y) * Math.min(1, dt * 14);
        moving = true;
      }
    }
  } else if (p.path.length > 0 && (!p.lockedAction || p.lockedAction === "jump")) {
    const targetTile = p.path[0];
    const dx = targetTile.wx - p.x;
    const dz = targetTile.wz - p.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.08) {
      p.x = targetTile.wx;
      p.z = targetTile.wz;
      p.y += (targetTile.wy - p.y) * Math.min(1, dt * 16);
      p.path.shift();
      if (p.path.length === 0) destMarker.visible = false;
    } else {
      mvX = dx / dist;
      mvZ = dz / dist;
      const step = Math.min(dist, moveSpeed * dt);
      p.x += mvX * step;
      p.z += mvZ * step;
      p.y += (targetTile.wy - p.y) * Math.min(1, dt * 14);
      moving = true;
    }
  }

  if (moving || (inX !== 0 || inY !== 0)) {
    p.facingX = mvX;
    p.facingZ = mvZ;
  }
  p.dir = facingDirFromWorldVector(p.facingX, p.facingZ);

  // Jump arc
  if (!p.grounded) {
    p.jumpHeight += p.vy * dt;
    p.vy -= 16.0 * dt;
    if (p.jumpHeight <= 0) {
      p.jumpHeight = 0;
      p.vy = 0;
      p.grounded = true;
      if (p.lockedAction === "jump") p.lockedAction = null;
    }
  }

  // Pick animation & advance time
  const desiredAction = p.lockedAction || (moving ? (sprinting ? "run" : "walk") : "idle");
  if (desiredAction !== p.action) {
    p.action = desiredAction;
    p.animTime = 0;
  }
  const clip = pickClip(p.action, p.dir);
  if (clip) {
    const rate = p.action === "run" ? 1.25 : 1.0;
    p.animTime += dt * rate;
    if (p.animTime >= clip.duration) {
      if (p.lockedAction && p.lockedAction !== "jump") {
        p.lockedAction = null;
        p.animTime = 0;
      } else {
        p.animTime %= Math.max(clip.duration, 0.033);
      }
    }
    updateHeroSpriteTexture(clip, p.animTime);
  }

  // Update 3D hero & shadow transforms in export space
  const footExport = worldToExport(p.x, p.y + p.jumpHeight + 0.04, p.z);
  const shadowExport = worldToExport(p.x, p.y + 0.03, p.z);
  heroMesh.position.copy(footExport);
  heroShadow.position.copy(shadowExport);
  const shadowScale = Math.max(0.45, 1.0 - p.jumpHeight * 0.35);
  heroShadow.scale.set(shadowScale, shadowScale, 1);

  // Smooth camera follow
  const desiredTarget = worldToExport(p.x, p.y + 0.55, p.z);
  state.cam.target.lerp(desiredTarget, Math.min(1, dt * 7.5));

  // Animate destination marker & water/fire shaders
  if (destMarker.visible) {
    const pulse = 0.92 + Math.sin(performance.now() * 0.008) * 0.12;
    destMarker.scale.set(pulse, pulse, 1);
  }
  const nowSec = performance.now() / 1000;
  for (const mat of state.animatedMaterials) {
    if (mat.map && mat.userData.waterScroll) {
      mat.map.offset.set((nowSec * 0.05) % 1, (nowSec * 0.035) % 1);
    } else if (mat.map && mat.userData.flipbook) {
      const fb = mat.userData.flipbook;
      const fc = fb.columns * fb.rows;
      const fr = Math.floor(nowSec * Math.max(1, Math.abs(fb.speed) * 12) + fb.startFrame) % fc;
      mat.map.offset.set((fr % fb.columns) / fb.columns, 1 - ((Math.floor(fr / fb.columns) + 1) / fb.rows));
    }
  }

  els.hudCoords.textContent = `Tile (${Math.round(p.x)}, ${Math.round(p.z)}) · Y=${p.y.toFixed(1)} · ${p.action} [${p.dir}]`;
}

function resizeRenderer() {
  const rect = els.canvas.getBoundingClientRect();
  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  const aspect = w / h;
  const halfH = state.cam.zoom / 2;
  camera.left = -halfH * aspect;
  camera.right = halfH * aspect;
  camera.top = halfH;
  camera.bottom = -halfH;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h, false);
}

function tick(now) {
  const dt = Math.min(0.05, Math.max(0, (now - state.lastTime) / 1000));
  state.lastTime = now;
  if (state.ready) {
    stepSimulation(dt);
    updateCameraAndBillboards();
    lighting.update(dt, new THREE.Vector3(state.player.x, state.player.y, state.player.z));
    lighting.render();
  }
  window.requestAnimationFrame(tick);
}

function setLightingPreset(presetId) {
  lighting.applyPreset(presetId);
  for (const btn of els.lightingPills.querySelectorAll(".light-pill")) {
    btn.classList.toggle("is-active", btn.dataset.preset === lighting.preset);
  }
}

function renderRosterChips() {
  els.hudRoster.replaceChildren();
  const extracted = state.characters.slice(0, 9);
  extracted.forEach((c, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `roster-chip${c.slug === state.charSlug ? " is-active" : ""}`;
    btn.title = `${c.displayName} (${idx + 1})`;
    if (c.portrait) {
      const img = document.createElement("img");
      img.src = `${CHAR_ROOT}/${c.slug}/${c.portrait}`;
      img.alt = c.displayName;
      btn.append(img);
    }
    const k = document.createElement("span");
    k.className = "roster-chip__key";
    k.textContent = String(idx + 1);
    btn.append(k);
    btn.addEventListener("click", () => {
      els.charSelect.value = c.slug;
      loadCharacter(c.slug);
    });
    els.hudRoster.append(btn);
  });
}

// --- Input Handlers ---
window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "SELECT" || e.target.tagName === "INPUT") return;
  const k = e.key.toLowerCase();
  if (["w", "a", "s", "d", "q", "e", "shift", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(k)) {
    state.keys.add(k);
    if (k.startsWith("arrow")) e.preventDefault();
  } else if (e.code === "Space") {
    e.preventDefault();
    triggerOneShotAction("jump");
  } else if (k === "f" || k === "j") {
    triggerOneShotAction("attack");
  } else if (k === "g" || k === "k") {
    triggerOneShotAction("skill");
  } else if (k === "c" || k === "l") {
    triggerOneShotAction("emote");
  } else if (k === "r") {
    resetCamera(false);
  } else if (k === "v") {
    const idx = LIGHTING_PRESETS.findIndex((p) => p.id === lighting.preset);
    setLightingPreset(LIGHTING_PRESETS[(idx + 1) % LIGHTING_PRESETS.length].id);
  } else if (k >= "1" && k <= "9") {
    const idx = Number(k) - 1;
    if (state.characters[idx]) {
      els.charSelect.value = state.characters[idx].slug;
      loadCharacter(state.characters[idx].slug);
    }
  }
});

window.addEventListener("keyup", (e) => {
  state.keys.delete(e.key.toLowerCase());
});

els.canvas.addEventListener("mousedown", (e) => {
  if (e.button === 2) {
    state.cam.orbiting = true;
    state.cam.moved = false;
    state.cam.lastMouse = { x: e.clientX, y: e.clientY };
    els.canvas.classList.add("orbiting");
  }
});

window.addEventListener("mousemove", (e) => {
  if (!state.cam.orbiting) return;
  const dx = e.clientX - state.cam.lastMouse.x;
  const dy = e.clientY - state.cam.lastMouse.y;
  if (Math.abs(dx) + Math.abs(dy) > 2) state.cam.moved = true;
  state.cam.yaw -= dx * 0.008;
  state.cam.pitch = THREE.MathUtils.clamp(state.cam.pitch + dy * 0.006, THREE.MathUtils.degToRad(-65), THREE.MathUtils.degToRad(75));
  state.cam.lastMouse = { x: e.clientX, y: e.clientY };
});

window.addEventListener("mouseup", () => {
  state.cam.orbiting = false;
  els.canvas.classList.remove("orbiting");
});

els.canvas.addEventListener("contextmenu", (e) => e.preventDefault());

els.canvas.addEventListener("click", (e) => {
  if (e.button !== 0 || state.cam.moved || !state.ready) return;
  const rect = els.canvas.getBoundingClientRect();
  pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, camera);
  const hits = raycaster.intersectObjects(state.tilePickMeshes, false);
  if (!hits.length) return;
  const dest = hits[0].object.userData.tileEntry;
  if (!dest) return;
  const path = findTilePath(Math.round(state.player.x), Math.round(state.player.z), dest.gx, dest.gz);
  if (path.length > 0) {
    state.player.path = path;
    destMarker.position.copy(dest.exportPos).addScaledVector(state.exportTransform.axisY, 0.06);
    destMarker.visible = true;
  }
});

els.canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const factor = e.deltaY < 0 ? 0.9 : 1.1;
  state.cam.zoom = THREE.MathUtils.clamp(state.cam.zoom * factor, 5, 32);
  resizeRenderer();
}, { passive: false });

els.mapSelect.addEventListener("change", () => loadMap(els.mapSelect.value));
els.charSelect.addEventListener("change", () => loadCharacter(els.charSelect.value));
els.showGrid.addEventListener("change", () => { gridGroup.visible = els.showGrid.checked; });
els.btnResetCam.addEventListener("click", () => resetCamera(false));
els.lightingPills.addEventListener("click", (e) => {
  const btn = e.target.closest(".light-pill");
  if (btn) setLightingPreset(btn.dataset.preset);
});

for (const btn of document.querySelectorAll(".action-btn")) {
  btn.addEventListener("click", () => triggerOneShotAction(btn.dataset.action));
}

window.addEventListener("resize", resizeRenderer);

// --- Boot ---
(async () => {
  const initialLighting = params.get("lighting") || "prettier";
  setLightingPreset(initialLighting);
  state.lighting = lighting;
  state.setLightingPreset = setLightingPreset;
  resizeRenderer();
  const [lvlIdx, charIdx] = await Promise.all([
    fetch("/api/levels", { cache: "no-store" }).then((r) => r.json()),
    fetch("/api/characters", { cache: "no-store" }).then((r) => r.json()),
  ]);

  state.levels = (lvlIdx.levels || []).filter((l) => l.isExtracted);
  state.characters = (charIdx.characters || []).filter((c) => c.isExtracted);

  // Populate selects
  els.mapSelect.replaceChildren();
  for (const l of state.levels) {
    const opt = document.createElement("option");
    opt.value = l.mapName;
    opt.textContent = MAP_LABELS[l.mapName] || l.mapName;
    els.mapSelect.append(opt);
  }
  if (!state.levels.some((l) => l.mapName === state.mapName) && state.levels.length) {
    state.mapName = state.levels[0].mapName;
  }
  els.mapSelect.value = state.mapName;

  els.charSelect.replaceChildren();
  for (const c of state.characters) {
    const opt = document.createElement("option");
    opt.value = c.slug;
    opt.textContent = `${c.displayName} (${c.faction})`;
    els.charSelect.append(opt);
  }
  if (!state.characters.some((c) => c.slug === state.charSlug) && state.characters.length) {
    state.charSlug = state.characters[0].slug;
  }
  els.charSelect.value = state.charSlug;

  await Promise.all([loadMap(state.mapName), loadCharacter(state.charSlug)]);
  state.ready = true;
  window.__DEMO__ = state;
  window.requestAnimationFrame(tick);
})();
