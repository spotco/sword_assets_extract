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
const UI_ROOT = "../extracted/ui";
const DIALOGUE_URL = "../extracted/dialogue/town_dialogues.json";

const DEFAULT_MAP = "stage_home-os-da00101-002"; // Convallaria Town Square
const DEFAULT_HERO = "hknightspaladinfset01";     // Gloria

const MAP_LABELS = {
  "stage_home-os-da00101-002": "Convallaria Town Square",
  "stage_alm-os-da00201": "Elaman Sunlit Bazaar",
  "stage_city-os-da01702": "Waverun Harbor Pier",
  "stage_gh-os-da00101-00": "Union Courtyard Plaza",
  "stage_city-ca-da00101": "Stone Bridge Fortress",
  "stage_plain-cp-ni00301": "Moonlit Military Camp",
  "stage_desert-os-da01201": "Desert Oasis",
};

const els = {
  canvas: document.getElementById("townCanvas"),
  bubbleLayer: document.getElementById("bubbleLayer"),
  mapSelect: document.getElementById("mapSelect"),
  heroSelect: document.getElementById("heroSelect"),
  lightingPills: document.getElementById("lightingPills"),
  btnResetCam: document.getElementById("btnResetCam"),
  playerPortrait: document.getElementById("playerPortrait"),
  playerName: document.getElementById("playerName"),
  playerSub: document.getElementById("playerSub"),
  questCount: document.getElementById("questCount"),
  questList: document.getElementById("questList"),
  talkPrompt: document.getElementById("talkPrompt"),
  talkPromptText: document.getElementById("talkPromptText"),
  hudHelp: document.getElementById("hudHelp"),
  dialogueOverlay: document.getElementById("dialogueOverlay"),
  dlgPortrait: document.getElementById("dlgPortrait"),
  dlgSpeaker: document.getElementById("dlgSpeaker"),
  dlgRole: document.getElementById("dlgRole"),
  dlgSource: document.getElementById("dlgSource"),
  dlgClose: document.getElementById("dlgClose"),
  dlgText: document.getElementById("dlgText"),
  dlgChoices: document.getElementById("dlgChoices"),
  dlgFooter: document.getElementById("dlgFooter"),
  toast: document.getElementById("toast"),
  loadingOverlay: document.getElementById("loadingOverlay"),
  loadingSub: document.getElementById("loadingSub"),
};

const params = new URLSearchParams(window.location.search);

// --- Three.js Scene ---
const renderer = new THREE.WebGLRenderer({ canvas: els.canvas, antialias: true, alpha: false });
renderer.setClearColor(0x171d27, 1);
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const mapGroup = new THREE.Group();
const actorGroup = new THREE.Group();
const fxGroup = new THREE.Group();
scene.add(mapGroup, actorGroup, fxGroup);

const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, -200, 1000);
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
const lighting = new HD2DLightingRig(renderer, scene, camera);

const SPRITE_TEX_SIZE = 128;
const SPRITE_WORLD_SIZE = 128 / 43.0;
const ANCHOR_Y_PX = 112;

// Shared shadow texture
const shadowCanvas = document.createElement("canvas");
shadowCanvas.width = 64;
shadowCanvas.height = 64;
const sctx = shadowCanvas.getContext("2d");
const sgrad = sctx.createRadialGradient(32, 32, 4, 32, 32, 28);
sgrad.addColorStop(0, "rgba(0,0,0,0.52)");
sgrad.addColorStop(0.65, "rgba(0,0,0,0.28)");
sgrad.addColorStop(1, "rgba(0,0,0,0)");
sctx.fillStyle = sgrad;
sctx.fillRect(0, 0, 64, 64);
const shadowTex = new THREE.CanvasTexture(shadowCanvas);

const destMarker = new THREE.Mesh(
  new THREE.RingGeometry(0.24, 0.38, 4),
  new THREE.MeshBasicMaterial({ color: 0xe5b95c, transparent: true, opacity: 0.65, depthWrite: false, side: THREE.DoubleSide }),
);
destMarker.visible = false;
destMarker.renderOrder = 14;
fxGroup.add(destMarker);

const state = {
  ready: false,
  levels: [],
  characters: [],
  dialogueDb: null,
  mapName: params.get("map") || DEFAULT_MAP,
  heroSlug: params.get("hero") || DEFAULT_HERO,
  exportTransform: null,
  tileMap: new Map(),
  walkableTiles: [],
  tilePickMeshes: [],
  animatedMaterials: [],
  charAssetCache: new Map(),

  player: null,
  npcs: [], // Array of actor objects + npcDef + DOM bubble element
  nearbyNpc: null,
  pendingTalkNpc: null,

  // Active dialogue state
  dialogue: {
    open: false,
    npc: null,
    nodeId: null,
    fullText: "",
    shownChars: 0,
    typingDone: false,
  },

  // Completed quest events
  completedEvents: new Set(),
  talkedNpcIds: new Set(),
  toastTimer: 0,

  cam: {
    yaw: 0,
    pitch: 0,
    distance: 42,
    zoom: 11.2,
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

async function loadCharacterAssets(slug) {
  if (state.charAssetCache.has(slug)) return state.charAssetCache.get(slug);
  const base = `${CHAR_ROOT}/${slug}`;
  const data = await fetch(`${base}/character.json`).then((r) => r.json());
  const sheetImg = await loadImage(`${base}/${data.sheet.path}`);
  let weaponData = null;
  let weaponImg = null;
  if (data.defaultWeapon) {
    const w = (data.weapons || []).find((x) => x.id === data.defaultWeapon);
    if (w) {
      weaponData = w;
      try { weaponImg = await loadImage(`${base}/${w.sheet.path}`); } catch { weaponImg = null; }
    }
  }
  const bundle = { data, sheetImg, weaponData, weaponImg };
  state.charAssetCache.set(slug, bundle);
  return bundle;
}

function createSpriteActor(assetBundle, { x, y, z, dir = "RF", isNpc = false, npcDef = null }) {
  const canvas = document.createElement("canvas");
  canvas.width = SPRITE_TEX_SIZE;
  canvas.height = SPRITE_TEX_SIZE;
  const ctx = canvas.getContext("2d");

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;

  const geom = new THREE.PlaneGeometry(SPRITE_WORLD_SIZE, SPRITE_WORLD_SIZE);
  geom.translate(0, (ANCHOR_Y_PX - SPRITE_TEX_SIZE / 2) / 43.0, 0);
  const matSet = createActorMaterialSet(tex);
  const mesh = new THREE.Mesh(geom, lighting.preset === "standard" ? matSet.basic : matSet.lit);
  mesh.customDepthMaterial = matSet.depth;
  mesh.castShadow = lighting.preset !== "standard";
  mesh.renderOrder = isNpc ? 14 : 15;

  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(0.95, 0.95),
    new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, opacity: lighting.preset === "standard" ? 1.0 : 0.55, depthWrite: false, side: THREE.DoubleSide }),
  );
  shadow.renderOrder = 12;

  actorGroup.add(mesh, shadow);

  const actor = {
    asset: assetBundle,
    canvas,
    ctx,
    tex,
    matSet,
    mesh,
    shadow,
    x,
    y,
    z,
    dir,
    facingX: 0,
    facingZ: -1,
    action: "idle",
    oneShotAction: null,
    animTime: Math.random() * 0.5,
    lastSpriteKey: "",
    path: [],
    isNpc,
    npcDef,
    bubbleEl: null,
  };
  mesh.userData.npcActor = isNpc ? actor : null;
  return actor;
}

function disposeActor(actor) {
  if (!actor) return;
  actorGroup.remove(actor.mesh, actor.shadow);
  actor.mesh.geometry.dispose();
  if (actor.matSet) {
    actor.matSet.basic.dispose();
    actor.matSet.lit.dispose();
    actor.matSet.depth.dispose();
  } else {
    actor.mesh.material.dispose();
  }
  actor.tex.dispose();
  actor.shadow.geometry.dispose();
  actor.shadow.material.dispose();
  if (actor.bubbleEl) actor.bubbleEl.remove();
}

function pickClip(charData, action, dir) {
  const anims = charData?.animations || {};
  const fallback = {
    run: ["run", "walk", "move"],
    walk: ["walk", "move", "run"],
    idle: ["idle", "wait", "stand"],
    cheer: ["cheer", "nod", "anime1", "idle"],
    cast: ["cast", "Exskill", "attack", "idle"],
    attack: ["attack", "attack2", "idle"],
  };
  for (const act of fallback[action] || [action]) {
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

function drawLayer(ctx, img, sp, flipX, ox = 0, oy = 0) {
  if (!img || !sp) return;
  const ppu = sp.ppu || 43;
  const cx = SPRITE_TEX_SIZE / 2 + Math.round(ox * ppu);
  const cy = ANCHOR_Y_PX - Math.round(oy * ppu);
  const px = sp.pivotX * sp.w;
  const py = (1 - sp.pivotY) * sp.h;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.translate(cx, cy);
  if (flipX) ctx.scale(-1, 1);
  ctx.drawImage(img, sp.x, sp.y, sp.w, sp.h, Math.round(-px), Math.round(-py), sp.w, sp.h);
  ctx.restore();
}

function updateActorSprite(actor, dt) {
  const clip = pickClip(actor.asset.data, actor.oneShotAction || actor.action, actor.dir);
  if (!clip) return;
  actor.animTime += dt * (actor.action === "run" ? 1.25 : 1.0);
  if (actor.animTime >= clip.duration) {
    if (actor.oneShotAction) {
      actor.oneShotAction = null;
      actor.animTime = 0;
    } else {
      actor.animTime %= Math.max(clip.duration, 0.033);
    }
  }
  const frame = frameAtTime(clip, actor.animTime);
  if (!frame) return;

  const wData = actor.asset.weaponData;
  const wKey = clip.dir ? `${clip.action}_${clip.dir}` : clip.action;
  const wClip = wData?.animations?.[wKey] || wData?.animations?.[clip.action] || null;
  const wFrame = wClip ? frameAtTime(wClip, actor.animTime % Math.max(wClip.duration, 0.033)) : null;

  const key = `${actor.asset.data.slug}|${frame.sprite}|${Boolean(frame.flipX)}|${(frame.offset || []).join(",")}|${wFrame?.sprite || ""}`;
  if (key === actor.lastSpriteKey) return;
  actor.lastSpriteKey = key;

  actor.ctx.clearRect(0, 0, SPRITE_TEX_SIZE, SPRITE_TEX_SIZE);
  const bodySp = frame.sprite ? actor.asset.data.sprites[frame.sprite] : null;
  const wSp = wFrame?.sprite ? wData?.sprites?.[wFrame.sprite] : null;
  const flipX = Boolean(frame.flipX);
  const offset = frame.offset || [0, 0, 0];
  const wOffset = frame.weaponOffset || [0, 0, -0.01];
  const behind = wOffset[2] > 0;

  if (behind && actor.asset.weaponImg && wSp) {
    drawLayer(actor.ctx, actor.asset.weaponImg, wSp, flipX, offset[0] + wOffset[0], offset[1] + wOffset[1]);
  }
  if (bodySp) {
    drawLayer(actor.ctx, actor.asset.sheetImg, bodySp, flipX, offset[0], offset[1]);
  }
  if (!behind && actor.asset.weaponImg && wSp) {
    drawLayer(actor.ctx, actor.asset.weaponImg, wSp, flipX, offset[0] + wOffset[0], offset[1] + wOffset[1]);
  }
  actor.tex.needsUpdate = true;
}

// --- Export Transform & Map Builder ---
function buildExportTransform(payload) {
  const basis = payload?.metadata?.exportFrame?.basis || payload?.exportFrame?.basis;
  if (!basis) {
    const m = new THREE.Matrix4();
    return { axisX: new THREE.Vector3(1, 0, 0), axisY: new THREE.Vector3(0, 1, 0), axisZ: new THREE.Vector3(0, 0, 1), matrix: m, invMatrix: m.clone() };
  }
  const axisX = new THREE.Vector3(basis.right.x, basis.up.x, basis.forward.x).normalize();
  const axisY = new THREE.Vector3(basis.right.y, basis.up.y, basis.forward.y).normalize();
  const axisZ = new THREE.Vector3(basis.right.z, basis.up.z, basis.forward.z).normalize();
  const matrix = new THREE.Matrix4().makeBasis(axisX, axisY, axisZ);
  return { axisX, axisY, axisZ, matrix, invMatrix: matrix.clone().invert() };
}

function worldToExport(wx, wy, wz) {
  return new THREE.Vector3(wx, wy, wz).applyMatrix4(state.exportTransform.matrix);
}

function exportToWorld(ex, ey, ez) {
  return new THREE.Vector3(ex, ey, ez).applyMatrix4(state.exportTransform.invMatrix);
}

function buildThreeMaterial(matRecord, mapUrlBase, texLoader) {
  const name = (matRecord?.name || "").toLowerCase();
  const floats = matRecord?.floats || {};
  const keywords = String(matRecord?.keywords || "");
  const queue = Number(matRecord?.renderQueue ?? -1);
  const rawFb = matRecord?.colors?._FlipbookXYS;
  const flipbook = Array.isArray(rawFb) && rawFb.length >= 2 && (Math.round(rawFb[0]) * Math.round(rawFb[1]) > 1)
    ? { columns: Math.round(rawFb[0]), rows: Math.round(rawFb[1]), speed: Number(rawFb[2]) || 1, startFrame: Number(rawFb[3]) || 0 }
    : null;
  const isWater = name.includes("water");

  let transparent = false, alphaTest = 0, depthWrite = true, opacity = 1.0;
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
    if (flipbook) tex.repeat.set(1 / flipbook.columns, 1 / flipbook.rows);
  }

  const rawCol = matRecord?.colors?._BaseColor || matRecord?.colors?._Color;
  const color = Array.isArray(rawCol) && rawCol.length >= 3
    ? new THREE.Color(THREE.MathUtils.clamp(rawCol[0], 0, 1), THREE.MathUtils.clamp(rawCol[1], 0, 1), THREE.MathUtils.clamp(rawCol[2], 0, 1))
    : new THREE.Color(0xffffff);

  const mat = new THREE.MeshBasicMaterial({ map: tex, color, transparent, opacity, alphaTest, depthWrite, side: THREE.DoubleSide });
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

// --- Pick Well-Spaced Courtyard Spawn & NPC Positions on ANY Map ---
function chooseTownPositions(tiles, npcCount) {
  if (!tiles.length) return { playerTile: null, npcTiles: [] };

  // Compute centroid & neighbor connectivity
  let cx = 0, cz = 0;
  for (const t of tiles) { cx += t.wx; cz += t.wz; }
  cx /= tiles.length; cz /= tiles.length;

  const scored = tiles.map((t) => {
    let nb = 0;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const n = state.tileMap.get(`${t.gx + dx},${t.gz + dz}`);
      if (n && Math.abs(n.wy - t.wy) <= 1.35) nb += 1;
    }
    return { t, nb, dist: Math.hypot(t.wx - cx, t.wz - cz) };
  });

  scored.sort((a, b) => (a.dist - a.nb * 1.4) - (b.dist - b.nb * 1.4));
  const playerTile = scored[0].t;

  // Pick NPC positions distributed nicely around the town square at radius ~2.5..8 tiles and spaced >= 2.8 tiles apart
  const chosen = [playerTile];
  const npcTiles = [];
  const angles = [0.2, 1.3, 2.3, 3.4, 4.5, 5.5, 0.8];

  for (let i = 0; i < npcCount; i += 1) {
    const targetAngle = angles[i % angles.length];
    const desiredRadius = i < 4 ? 3.8 : 5.6;
    const tx = playerTile.wx + Math.cos(targetAngle) * desiredRadius;
    const tz = playerTile.wz + Math.sin(targetAngle) * desiredRadius;

    let best = null;
    let bestScore = Infinity;
    for (const { t, nb } of scored) {
      if (nb < 2) continue;
      if (chosen.some((c) => Math.hypot(c.wx - t.wx, c.wz - t.wz) < 2.6)) continue;
      // Ensure reachable from player
      const d = Math.hypot(t.wx - tx, t.wz - tz) - nb * 0.35;
      if (d < bestScore) {
        bestScore = d;
        best = t;
      }
    }
    if (best) {
      chosen.push(best);
      npcTiles.push(best);
    }
  }
  return { playerTile, npcTiles };
}

function createNpcBubbleEl(npcActor) {
  const wrap = document.createElement("div");
  wrap.className = "npc-tag";
  const bubble = document.createElement("div");
  bubble.className = "npc-bubble is-new";
  bubble.textContent = "!";
  const plate = document.createElement("div");
  plate.className = "npc-nameplate";
  plate.textContent = npcActor.npcDef.name;
  wrap.append(bubble, plate);
  els.bubbleLayer.append(wrap);
  npcActor.bubbleEl = wrap;
  npcActor.bubbleInner = bubble;
}

async function spawnActors() {
  disposeActor(state.player);
  for (const n of state.npcs) disposeActor(n);
  state.npcs = [];
  els.bubbleLayer.replaceChildren();

  const activeNpcDefs = (state.dialogueDb?.npcs || []).filter((n) => n.slug !== state.heroSlug);
  const { playerTile, npcTiles } = chooseTownPositions(state.walkableTiles, activeNpcDefs.length);
  if (!playerTile) return;

  const heroAsset = await loadCharacterAssets(state.heroSlug);
  state.player = createSpriteActor(heroAsset, {
    x: playerTile.wx,
    y: playerTile.wy,
    z: playerTile.wz,
    dir: "RF",
    isNpc: false,
  });

  const groundQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), state.exportTransform.axisY);
  state.player.shadow.quaternion.copy(groundQuat);

  for (let i = 0; i < Math.min(activeNpcDefs.length, npcTiles.length); i += 1) {
    const def = activeNpcDefs[i];
    const t = npcTiles[i];
    try {
      const asset = await loadCharacterAssets(def.slug);
      const dirs = ["RF", "LF", "RB", "LB"];
      const npc = createSpriteActor(asset, {
        x: t.wx,
        y: t.wy,
        z: t.wz,
        dir: dirs[i % dirs.length],
        isNpc: true,
        npcDef: def,
      });
      npc.shadow.quaternion.copy(groundQuat);
      createNpcBubbleEl(npc);
      state.npcs.push(npc);
    } catch (err) {
      console.warn("Skipped NPC", def.slug, err);
    }
  }

  // Update player HUD badge
  els.playerName.textContent = heroAsset.data.displayName;
  els.playerSub.textContent = MAP_LABELS[state.mapName] || state.mapName;
  if (heroAsset.data.portrait) {
    els.playerPortrait.src = `${CHAR_ROOT}/${heroAsset.data.slug}/${heroAsset.data.portrait}`;
    els.playerPortrait.hidden = false;
  } else {
    els.playerPortrait.hidden = true;
  }
  lighting.registerActors([state.player, ...state.npcs]);
  renderQuestJournal();
}

async function loadMap(mapName) {
  state.mapName = mapName;
  closeDialogue();
  els.loadingOverlay.hidden = false;
  els.loadingSub.textContent = `Loading ${MAP_LABELS[mapName] || mapName} & town companions…`;

  const base = `${LEVEL_ROOT}/${mapName}`;
  const [gridData, meshesData, matsData] = await Promise.all([
    fetch(`${base}/grid.json`).then((r) => r.json()),
    fetch(`${base}/meshes.json`).then((r) => r.json()),
    fetch(`${base}/materials.json`).then((r) => r.json()),
  ]);

  clearGroup(mapGroup);
  for (const p of state.tilePickMeshes) { scene.remove(p); p.geometry.dispose(); p.material.dispose(); }
  state.tilePickMeshes = [];
  state.animatedMaterials = [];
  state.tileMap.clear();
  state.walkableTiles = [];
  state.exportTransform = buildExportTransform(gridData);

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

  const tileGeom = new THREE.PlaneGeometry(0.95, 0.95);
  tileGeom.rotateX(-Math.PI / 2);
  tileGeom.applyMatrix4(state.exportTransform.matrix);
  const pickMat = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });

  for (const tile of gridData.tiles || []) {
    if (tile.walkability !== "enter" && tile.walkability !== "enter-grass") continue;
    const p = tile.position;
    const wp = exportToWorld(p.x, p.y, p.z);
    const gx = Math.round(wp.x);
    const gz = Math.round(wp.z);
    const entry = { gx, gz, wx: wp.x, wy: wp.y, wz: wp.z, exportPos: new THREE.Vector3(p.x, p.y, p.z) };
    const key = `${gx},${gz}`;
    if (!state.tileMap.has(key) || state.tileMap.get(key).wy < wp.y) state.tileMap.set(key, entry);

    const picker = new THREE.Mesh(tileGeom, pickMat);
    picker.position.copy(entry.exportPos).addScaledVector(state.exportTransform.axisY, 0.04);
    picker.userData.tileEntry = entry;
    scene.add(picker);
    state.tilePickMeshes.push(picker);
  }
  state.walkableTiles = [...state.tileMap.values()];

  const groundQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), state.exportTransform.axisY);
  destMarker.quaternion.copy(groundQuat);
  destMarker.visible = false;

  await spawnActors();

  // Configure HD-2D lighting rig around the town square centroid
  let cx = 0, cy = 0, cz = 0;
  for (const t of state.walkableTiles) { cx += t.wx; cy += t.wy; cz += t.wz; }
  if (state.walkableTiles.length) {
    cx /= state.walkableTiles.length; cy /= state.walkableTiles.length; cz /= state.walkableTiles.length;
  }
  lighting.configureForMap(state.exportTransform, new THREE.Vector3(cx, cy, cz), 14);
  lighting.registerMapMeshes(mapMeshList);
  lighting.registerActors([state.player, ...state.npcs]);

  const dc = gridData.metadata?.defaultCamera;
  if (dc?.forward) {
    const back = new THREE.Vector3(-dc.forward.x, -dc.forward.y, -dc.forward.z).normalize();
    state.cam.baseYaw = Math.atan2(back.x, back.z);
    state.cam.basePitch = Math.atan2(back.y, Math.hypot(back.x, back.z));
    state.cam.up.set(dc.up?.x ?? 0, dc.up?.y ?? 1, dc.up?.z ?? 0).normalize();
  } else {
    state.cam.baseYaw = 0; state.cam.basePitch = 0; state.cam.up.set(0, 1, 0);
  }
  resetCamera(true);
  await new Promise((r) => setTimeout(r, 250));
  els.loadingOverlay.hidden = true;
}

function resetCamera(snap = false) {
  state.cam.yaw = state.cam.baseYaw;
  state.cam.pitch = state.cam.basePitch;
  state.cam.zoom = 11.2;
  if (snap && state.player) {
    state.cam.target.copy(worldToExport(state.player.x, state.player.y + 0.6, state.player.z));
  }
  resizeRenderer();
}

// --- Quest Journal & Toasts ---
function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  state.toastTimer = 3.2;
}

function renderQuestJournal() {
  const quest = state.dialogueDb?.quests?.[0];
  if (!quest) return;
  const activeNpcEvents = new Set(
    state.npcs.flatMap((n) => Object.values(n.npcDef.nodes || {}).map((nd) => nd.questEvent).filter(Boolean)),
  );
  const objectives = quest.objectives.filter((o) => activeNpcEvents.has(o.event));
  const doneCount = objectives.filter((o) => state.completedEvents.has(o.event)).length;
  els.questCount.textContent = `${doneCount} / ${objectives.length}`;

  els.questList.replaceChildren();
  for (const obj of objectives) {
    const done = state.completedEvents.has(obj.event);
    const li = document.createElement("li");
    li.className = `quest-item${done ? " is-done" : ""}`;
    const chk = document.createElement("span");
    chk.className = "quest-check";
    chk.textContent = done ? "✓" : "◆";
    const txt = document.createElement("span");
    txt.textContent = obj.label;
    li.append(chk, txt);
    els.questList.append(li);
  }
}

// --- Real Dialogue System ---
function facePortraitUrl(npcDef, emotion) {
  const faces = npcDef.faces || {};
  const rel = faces[emotion] || faces.happy || faces.neutral || Object.values(faces)[0];
  if (rel) return `${UI_ROOT}/${rel}`;
  return `${CHAR_ROOT}/${npcDef.slug}/portrait.png`;
}

function showDialogueNode(npcActor, nodeId) {
  const def = npcActor.npcDef;
  const node = def.nodes?.[nodeId];
  if (!node) {
    closeDialogue();
    return;
  }

  state.dialogue.open = true;
  state.dialogue.npc = npcActor;
  state.dialogue.nodeId = nodeId;
  state.dialogue.fullText = node.text || "";
  state.dialogue.shownChars = 0;
  state.dialogue.typingDone = false;

  // Trigger NPC sprite animation if scripted
  if (node.anim) {
    npcActor.oneShotAction = node.anim;
    npcActor.animTime = 0;
  }

  // Record quest event
  if (node.questEvent && !state.completedEvents.has(node.questEvent)) {
    state.completedEvents.add(node.questEvent);
    renderQuestJournal();
    const quest = state.dialogueDb?.quests?.[0];
    const matched = quest?.objectives?.find((o) => o.event === node.questEvent);
    if (matched) showToast(`✓ ${matched.label}`);
  }

  els.dlgSpeaker.textContent = def.name;
  els.dlgRole.textContent = def.role;
  els.dlgSource.textContent = node.source || "";
  els.dlgPortrait.src = facePortraitUrl(def, node.emotion || "neutral");
  els.dlgText.textContent = "";
  els.dlgChoices.hidden = true;
  els.dlgChoices.replaceChildren();
  els.dlgFooter.hidden = false;
  els.dialogueOverlay.hidden = false;
  els.hudHelp.hidden = true;
  els.talkPrompt.hidden = true;
}

function renderDialogueChoicesIfReady() {
  const { npc, nodeId } = state.dialogue;
  const node = npc?.npcDef?.nodes?.[nodeId];
  if (!node) return;
  if (node.choices?.length) {
    els.dlgChoices.replaceChildren();
    node.choices.forEach((ch, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "choice-btn";
      const label = document.createElement("span");
      label.textContent = ch.label;
      const keyBadge = document.createElement("span");
      keyBadge.className = "choice-btn__key";
      keyBadge.textContent = String(idx + 1);
      btn.append(label, keyBadge);
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        showDialogueNode(npc, ch.next);
      });
      els.dlgChoices.append(btn);
    });
    els.dlgChoices.hidden = false;
    els.dlgFooter.hidden = true;
  } else {
    els.dlgChoices.hidden = true;
    els.dlgFooter.hidden = false;
  }
}

function advanceDialogue() {
  if (!state.dialogue.open) return;
  if (!state.dialogue.typingDone) {
    state.dialogue.shownChars = state.dialogue.fullText.length;
    state.dialogue.typingDone = true;
    els.dlgText.textContent = state.dialogue.fullText;
    renderDialogueChoicesIfReady();
    return;
  }
  const { npc, nodeId } = state.dialogue;
  const node = npc?.npcDef?.nodes?.[nodeId];
  if (!node) { closeDialogue(); return; }
  if (node.choices?.length) return; // wait for player choice
  if (node.next) {
    showDialogueNode(npc, node.next);
  } else {
    closeDialogue();
  }
}

function openDialogueWith(npcActor) {
  if (!npcActor || !state.player) return;
  state.player.path = [];
  state.pendingTalkNpc = null;
  destMarker.visible = false;
  state.talkedNpcIds.add(npcActor.npcDef.id);

  // Turn both player and NPC to face each other!
  const dx = npcActor.x - state.player.x;
  const dz = npcActor.z - state.player.z;
  state.player.facingX = dx;
  state.player.facingZ = dz;
  npcActor.facingX = -dx;
  npcActor.facingZ = -dz;
  npcActor.dir = facingDirFromWorldVector(-dx, -dz);

  // Special follow-up if talking back to Maitha after checking on Faycal!
  let startNode = npcActor.npcDef.startNode || "greet";
  if (npcActor.npcDef.id === "maitha" && state.completedEvents.has("talked_faycal") && npcActor.npcDef.nodes?.faycal_done) {
    startNode = "faycal_done";
  }
  showDialogueNode(npcActor, startNode);
}

function closeDialogue() {
  state.dialogue.open = false;
  state.dialogue.npc = null;
  state.dialogue.nodeId = null;
  els.dialogueOverlay.hidden = true;
  els.hudHelp.hidden = false;
}

// --- Pathfinding & Movement ---
function canStepTo(wx, wz, curY) {
  const t = state.tileMap.get(`${Math.round(wx)},${Math.round(wz)}`);
  if (!t || Math.abs(t.wy - curY) > 1.35) return null;
  // Soft collision against NPC positions
  for (const n of state.npcs) {
    if (Math.hypot(wx - n.x, wz - n.z) < 0.62) return null;
  }
  return t;
}

function findTilePath(startGx, startGz, goalGx, goalGz, stopAdjacent = false) {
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
    const distGoal = Math.abs(cur.gx - goalGx) + Math.abs(cur.gz - goalGz);
    if (cKey === goalKey || (stopAdjacent && distGoal <= 1)) {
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
      const nx = cur.gx + dx, nz = cur.gz + dz;
      const nKey = `${nx},${nz}`;
      const nt = state.tileMap.get(nKey);
      if (!nt || Math.abs(nt.wy - curY) > 1.35) continue;
      // Avoid walking through other NPC tiles unless it's the goal
      if (nKey !== goalKey && state.npcs.some((n) => Math.round(n.x) === nx && Math.round(n.z) === nz)) continue;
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

function computeScreenAlignedWorldAxes() {
  const camRight = new THREE.Vector3(), camUp = new THREE.Vector3(), camBack = new THREE.Vector3();
  camera.updateMatrixWorld();
  camera.matrixWorld.extractBasis(camRight, camUp, camBack);
  const wRight = exportToWorld(camRight.x, camRight.y, camRight.z); wRight.y = 0; if (wRight.lengthSq() > 1e-6) wRight.normalize();
  const wUp = exportToWorld(camUp.x, camUp.y, camUp.z); wUp.y = 0; if (wUp.lengthSq() > 1e-6) wUp.normalize();
  return { wRight, wUp };
}

function facingDirFromWorldVector(vx, vz) {
  const { wRight, wUp } = computeScreenAlignedWorldAxes();
  const sx = vx * wRight.x + vz * wRight.z;
  const sy = vx * wUp.x + vz * wUp.z;
  if (sy > 0.15) return sx >= 0 ? "RB" : "LB";
  return sx >= 0 ? "RF" : "LF";
}

function billboardActor(actor) {
  const upAxis = state.exportTransform.axisY;
  const toCam = new THREE.Vector3().subVectors(camera.position, actor.mesh.position);
  toCam.addScaledVector(upAxis, -toCam.dot(upAxis));
  if (toCam.lengthSq() > 1e-6) {
    toCam.normalize();
    const rightAxis = new THREE.Vector3().crossVectors(upAxis, toCam).normalize();
    actor.mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(rightAxis, upAxis, toCam));
  }
}

function projectToScreen(worldVec3) {
  const v = worldVec3.clone().project(camera);
  const rect = els.canvas.getBoundingClientRect();
  return {
    x: (v.x * 0.5 + 0.5) * rect.width,
    y: (-v.y * 0.5 + 0.5) * rect.height,
    visible: v.z <= 1 && v.x >= -1.2 && v.x <= 1.2 && v.y >= -1.2 && v.y <= 1.2,
  };
}

function stepSimulation(dt) {
  const p = state.player;
  if (!p) return;

  // Typewriter advance during dialogue
  if (state.dialogue.open && !state.dialogue.typingDone) {
    state.dialogue.shownChars = Math.min(state.dialogue.fullText.length, state.dialogue.shownChars + dt * 55);
    const n = Math.floor(state.dialogue.shownChars);
    els.dlgText.textContent = state.dialogue.fullText.slice(0, n);
    if (n >= state.dialogue.fullText.length) {
      state.dialogue.typingDone = true;
      renderDialogueChoicesIfReady();
    }
  }

  if (state.toastTimer > 0) {
    state.toastTimer -= dt;
    if (state.toastTimer <= 0) els.toast.hidden = true;
  }

  // Movement paused while talking
  let moving = false;
  if (!state.dialogue.open) {
    if (state.keys.has("q")) state.cam.yaw += 1.6 * dt;
    if (state.keys.has("e") && !state.nearbyNpc) state.cam.yaw -= 1.6 * dt;

    let inX = 0, inY = 0;
    if (state.keys.has("d") || state.keys.has("arrowright")) inX += 1;
    if (state.keys.has("a") || state.keys.has("arrowleft")) inX -= 1;
    if (state.keys.has("w") || state.keys.has("arrowup")) inY += 1;
    if (state.keys.has("s") || state.keys.has("arrowdown")) inY -= 1;

    const sprinting = state.keys.has("shift");
    const speed = sprinting ? 5.2 : 3.4;

    if (inX !== 0 || inY !== 0) {
      p.path = [];
      state.pendingTalkNpc = null;
      destMarker.visible = false;
      const { wRight, wUp } = computeScreenAlignedWorldAxes();
      let mvX = wRight.x * inX + wUp.x * inY;
      let mvZ = wRight.z * inX + wUp.z * inY;
      const len = Math.hypot(mvX, mvZ) || 1;
      mvX /= len; mvZ /= len;

      const sx = mvX * speed * dt, sz = mvZ * speed * dt;
      const nextBoth = canStepTo(p.x + sx, p.z + sz, p.y);
      if (nextBoth) {
        p.x += sx; p.z += sz;
        p.y += (nextBoth.wy - p.y) * Math.min(1, dt * 14);
        moving = true;
      } else {
        const nextX = canStepTo(p.x + sx, p.z, p.y);
        const nextZ = canStepTo(p.x, p.z + sz, p.y);
        if (nextX) { p.x += sx; p.y += (nextX.wy - p.y) * Math.min(1, dt * 14); moving = true; }
        else if (nextZ) { p.z += sz; p.y += (nextZ.wy - p.y) * Math.min(1, dt * 14); moving = true; }
      }
      p.facingX = mvX; p.facingZ = mvZ;
    } else if (p.path.length > 0) {
      const target = p.path[0];
      const dx = target.wx - p.x, dz = target.wz - p.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.09) {
        p.x = target.wx; p.z = target.wz;
        p.y += (target.wy - p.y) * Math.min(1, dt * 16);
        p.path.shift();
        if (p.path.length === 0) {
          destMarker.visible = false;
          if (state.pendingTalkNpc) {
            const targetNpc = state.pendingTalkNpc;
            state.pendingTalkNpc = null;
            openDialogueWith(targetNpc);
          }
        }
      } else {
        const mvX = dx / dist, mvZ = dz / dist;
        const step = Math.min(dist, speed * dt);
        p.x += mvX * step; p.z += mvZ * step;
        p.y += (target.wy - p.y) * Math.min(1, dt * 14);
        p.facingX = mvX; p.facingZ = mvZ;
        moving = true;
      }
    }
    p.action = moving ? (sprinting ? "run" : "walk") : "idle";
  } else {
    p.action = "idle";
  }

  p.dir = facingDirFromWorldVector(p.facingX, p.facingZ);
  updateActorSprite(p, dt);
  p.mesh.position.copy(worldToExport(p.x, p.y + 0.04, p.z));
  p.shadow.position.copy(worldToExport(p.x, p.y + 0.03, p.z));

  // Find closest NPC within interaction radius
  let closestNpc = null;
  let closestDist = 2.25;
  for (const npc of state.npcs) {
    const d = Math.hypot(npc.x - p.x, npc.z - p.z);
    if (d < closestDist) {
      closestDist = d;
      closestNpc = npc;
    }
    // NPC turns politely toward player when nearby
    if (d < 2.6) {
      npc.facingX = p.x - npc.x;
      npc.facingZ = p.z - npc.z;
      npc.dir = facingDirFromWorldVector(npc.facingX, npc.facingZ);
    }
    updateActorSprite(npc, dt);
    npc.mesh.position.copy(worldToExport(npc.x, npc.y + 0.04, npc.z));
    npc.shadow.position.copy(worldToExport(npc.x, npc.y + 0.03, npc.z));
  }
  state.nearbyNpc = closestNpc;

  if (!state.dialogue.open && closestNpc) {
    els.talkPromptText.textContent = `Talk to ${closestNpc.npcDef.name}`;
    els.talkPrompt.hidden = false;
  } else {
    els.talkPrompt.hidden = true;
  }

  // Smooth camera follow (slightly offset toward NPC during dialogue!)
  let camFocusX = p.x, camFocusY = p.y + 0.6, camFocusZ = p.z;
  if (state.dialogue.open && state.dialogue.npc) {
    camFocusX = (p.x + state.dialogue.npc.x) * 0.5;
    camFocusZ = (p.z + state.dialogue.npc.z) * 0.5;
  }
  state.cam.target.lerp(worldToExport(camFocusX, camFocusY, camFocusZ), Math.min(1, dt * 7.5));

  // Update camera matrix & billboards
  const horiz = Math.cos(state.cam.pitch) * state.cam.distance;
  camera.position.set(
    state.cam.target.x + Math.sin(state.cam.yaw) * horiz,
    state.cam.target.y + Math.sin(state.cam.pitch) * state.cam.distance,
    state.cam.target.z + Math.cos(state.cam.yaw) * horiz,
  );
  camera.up.copy(state.cam.up);
  camera.lookAt(state.cam.target);
  camera.updateMatrixWorld();

  billboardActor(p);
  for (const npc of state.npcs) billboardActor(npc);

  // Project overhead NPC speech bubbles
  for (const npc of state.npcs) {
    if (!npc.bubbleEl) continue;
    const headOffset = npc.npcDef.id === "secretcat" ? 0.72 : 1.15;
    const headPos = worldToExport(npc.x, npc.y + headOffset, npc.z);
    const scr = projectToScreen(headPos);
    const show = scr.visible && !state.dialogue.open;
    npc.bubbleEl.style.display = show ? "flex" : "none";
    if (!show) continue;
    npc.bubbleEl.style.left = `${Math.round(scr.x)}px`;
    npc.bubbleEl.style.top = `${Math.round(scr.y)}px`;

    const isNearby = npc === closestNpc;
    const npcEvents = Object.values(npc.npcDef.nodes || {}).map((nd) => nd.questEvent).filter(Boolean);
    const isDone = npcEvents.length > 0 && npcEvents.some((ev) => state.completedEvents.has(ev));
    const hasTalked = state.talkedNpcIds.has(npc.npcDef.id);

    npc.bubbleInner.classList.toggle("is-nearby", isNearby);
    npc.bubbleInner.classList.toggle("is-done", isDone && !isNearby);
    npc.bubbleInner.classList.toggle("is-new", !hasTalked && !isDone && !isNearby);

    if (isNearby) {
      npc.bubbleInner.textContent = npc.npcDef.bark;
    } else if (isDone) {
      npc.bubbleInner.textContent = "✓";
    } else if (hasTalked) {
      npc.bubbleInner.textContent = "…";
    } else {
      npc.bubbleInner.textContent = "!";
    }
  }

  // Animate water/fire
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
}

function resizeRenderer() {
  const rect = els.canvas.getBoundingClientRect();
  const w = Math.max(1, rect.width), h = Math.max(1, rect.height);
  const aspect = w / h, halfH = state.cam.zoom / 2;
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
    const focus = state.player ? new THREE.Vector3(state.player.x, state.player.y, state.player.z) : null;
    lighting.update(dt, focus);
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

// --- Input Handlers ---
window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "SELECT" || e.target.tagName === "INPUT") return;
  const k = e.key.toLowerCase();

  if (state.dialogue.open) {
    if (k === "escape") { closeDialogue(); return; }
    if (e.code === "Space" || k === "enter" || k === "e") {
      e.preventDefault();
      advanceDialogue();
      return;
    }
    if (k >= "1" && k <= "9" && state.dialogue.typingDone) {
      const idx = Number(k) - 1;
      const btns = els.dlgChoices.querySelectorAll(".choice-btn");
      if (btns[idx]) btns[idx].click();
    }
    return;
  }

  if (["w", "a", "s", "d", "q", "shift", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(k)) {
    state.keys.add(k);
    if (k.startsWith("arrow")) e.preventDefault();
  } else if (k === "e" || e.code === "Space" || k === "enter") {
    if (state.nearbyNpc) {
      e.preventDefault();
      openDialogueWith(state.nearbyNpc);
    } else if (k === "e") {
      state.keys.add("e");
    }
  } else if (k === "r") {
    resetCamera(false);
  } else if (k === "v") {
    const idx = LIGHTING_PRESETS.findIndex((p) => p.id === lighting.preset);
    setLightingPreset(LIGHTING_PRESETS[(idx + 1) % LIGHTING_PRESETS.length].id);
  }
});

window.addEventListener("keyup", (e) => state.keys.delete(e.key.toLowerCase()));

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
  if (e.button !== 0 || state.cam.moved || !state.ready || state.dialogue.open) return;
  const rect = els.canvas.getBoundingClientRect();
  pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, camera);

  // 1. Check if player clicked directly on an NPC!
  const npcHits = raycaster.intersectObjects(state.npcs.map((n) => n.mesh), false);
  if (npcHits.length) {
    const npc = npcHits[0].object.userData.npcActor;
    if (npc) {
      if (Math.hypot(npc.x - state.player.x, npc.z - state.player.z) < 2.25) {
        openDialogueWith(npc);
      } else {
        const path = findTilePath(Math.round(state.player.x), Math.round(state.player.z), Math.round(npc.x), Math.round(npc.z), true);
        if (path.length) {
          state.player.path = path;
          state.pendingTalkNpc = npc;
          const end = path[path.length - 1];
          destMarker.position.copy(end.exportPos).addScaledVector(state.exportTransform.axisY, 0.06);
          destMarker.visible = true;
        }
      }
      return;
    }
  }

  // 2. Otherwise click-to-walk on any walkable tile
  const tileHits = raycaster.intersectObjects(state.tilePickMeshes, false);
  if (!tileHits.length) return;
  const dest = tileHits[0].object.userData.tileEntry;
  if (!dest) return;
  const path = findTilePath(Math.round(state.player.x), Math.round(state.player.z), dest.gx, dest.gz, false);
  if (path.length) {
    state.player.path = path;
    state.pendingTalkNpc = null;
    destMarker.position.copy(dest.exportPos).addScaledVector(state.exportTransform.axisY, 0.06);
    destMarker.visible = true;
  }
});

els.canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  state.cam.zoom = THREE.MathUtils.clamp(state.cam.zoom * (e.deltaY < 0 ? 0.9 : 1.1), 5, 28);
  resizeRenderer();
}, { passive: false });

els.talkPrompt.addEventListener("click", () => { if (state.nearbyNpc) openDialogueWith(state.nearbyNpc); });
document.querySelector(".dialogue-box").addEventListener("click", () => advanceDialogue());
els.dlgClose.addEventListener("click", (e) => { e.stopPropagation(); closeDialogue(); });
els.mapSelect.addEventListener("change", () => loadMap(els.mapSelect.value));
els.heroSelect.addEventListener("change", async () => {
  state.heroSlug = els.heroSelect.value;
  closeDialogue();
  await spawnActors();

  // Configure HD-2D lighting rig around the town square centroid
  let cx = 0, cy = 0, cz = 0;
  for (const t of state.walkableTiles) { cx += t.wx; cy += t.wy; cz += t.wz; }
  if (state.walkableTiles.length) {
    cx /= state.walkableTiles.length; cy /= state.walkableTiles.length; cz /= state.walkableTiles.length;
  }
  lighting.configureForMap(state.exportTransform, new THREE.Vector3(cx, cy, cz), 14);
  lighting.registerMapMeshes(mapMeshList);
  lighting.registerActors([state.player, ...state.npcs]);
});
els.btnResetCam.addEventListener("click", () => resetCamera(false));
els.lightingPills.addEventListener("click", (e) => {
  const btn = e.target.closest(".light-pill");
  if (btn) setLightingPreset(btn.dataset.preset);
});
window.addEventListener("resize", resizeRenderer);

// --- Boot ---
(async () => {
  const initialLighting = params.get("lighting") || "prettier";
  setLightingPreset(initialLighting);
  state.lighting = lighting;
  state.setLightingPreset = setLightingPreset;
  resizeRenderer();
  const [lvlIdx, charIdx, dlgDb] = await Promise.all([
    fetch("/api/levels", { cache: "no-store" }).then((r) => r.json()),
    fetch("/api/characters", { cache: "no-store" }).then((r) => r.json()),
    fetch(DIALOGUE_URL, { cache: "no-store" }).then((r) => r.json()),
  ]);

  state.dialogueDb = dlgDb;
  state.levels = (lvlIdx.levels || []).filter((l) => l.isExtracted);
  state.characters = (charIdx.characters || []).filter((c) => c.isExtracted);

  // Order Town Square & Bazaar first
  const preferredOrder = ["stage_home-os-da00101-002", "stage_alm-os-da00201", "stage_city-os-da01702", "stage_gh-os-da00101-00"];
  state.levels.sort((a, b) => {
    const ia = preferredOrder.indexOf(a.mapName);
    const ib = preferredOrder.indexOf(b.mapName);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  els.mapSelect.replaceChildren();
  for (const l of state.levels) {
    const opt = document.createElement("option");
    opt.value = l.mapName;
    opt.textContent = MAP_LABELS[l.mapName] || l.mapName;
    els.mapSelect.append(opt);
  }
  if (!state.levels.some((l) => l.mapName === state.mapName) && state.levels.length) state.mapName = state.levels[0].mapName;
  els.mapSelect.value = state.mapName;

  els.heroSelect.replaceChildren();
  for (const c of state.characters) {
    const opt = document.createElement("option");
    opt.value = c.slug;
    opt.textContent = `${c.displayName} (${c.faction})`;
    els.heroSelect.append(opt);
  }
  if (!state.characters.some((c) => c.slug === state.heroSlug) && state.characters.length) state.heroSlug = state.characters[0].slug;
  els.heroSelect.value = state.heroSlug;

  await loadMap(state.mapName);
  state.ready = true;
  window.__TOWN__ = state;
  window.requestAnimationFrame(tick);
})();
