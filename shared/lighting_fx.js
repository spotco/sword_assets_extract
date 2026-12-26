/**
 * Shared HD-2D Lighting, Dynamic Shadows, Volumetric Atmosphere & Pure-GLSL Post-Processing Engine.
 *
 * Three live-switchable presets:
 *  - "standard"  : Faithful unlit albedo look (original baseline)
 *  - "prettier"  : HD-2D Golden Hour (directional sun + PCFSoft shadows + sky/ground bounce + gentle motes + subtle bloom/vignette)
 *  - "yassified" : MAX HD-2D Dreamcore Glamour (sunset amber-gold key + orchid-violet bounce + flickering lantern glow orbs +
 *                  volumetric god-rays + fireflies/stardust + multi-pass bloom + HD-2D tilt-shift bokeh + cinematic film grade)
 */
import * as THREE from "../web_level_viewer/vendor/three.module.js";

export const LIGHTING_PRESETS = [
  { id: "standard", label: "Standard" },
  { id: "prettier", label: "Prettier" },
  { id: "yassified", label: "Fully Yassified ✦" },
];

// --- Pure-GLSL Shaders for Zero-Dependency Multi-Pass HD-2D Post-Processing ---
const FULLSCREEN_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const BRIGHT_PASS_FRAG = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform float uThreshold;
  uniform float uSoftKnee;
  varying vec2 vUv;
  void main() {
    vec4 col = texture2D(tDiffuse, vUv);
    float luma = dot(col.rgb, vec3(0.2126, 0.7152, 0.0722));
    float knee = uThreshold * uSoftKnee + 1e-4;
    float soft = clamp(luma - uThreshold + knee, 0.0, 2.0 * knee);
    soft = (soft * soft) / (4.0 * knee);
    float contrib = max(soft, luma - uThreshold) / max(luma, 1e-4);
    gl_FragColor = vec4(col.rgb * clamp(contrib, 0.0, 2.5), 1.0);
  }
`;

const BLUR_FRAG = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform vec2 uDir;
  varying vec2 vUv;
  void main() {
    vec3 sum = texture2D(tDiffuse, vUv).rgb * 0.227027;
    sum += texture2D(tDiffuse, vUv + uDir * 1.384615).rgb * 0.316216;
    sum += texture2D(tDiffuse, vUv - uDir * 1.384615).rgb * 0.316216;
    sum += texture2D(tDiffuse, vUv + uDir * 3.230769).rgb * 0.070270;
    sum += texture2D(tDiffuse, vUv - uDir * 3.230769).rgb * 0.070270;
    gl_FragColor = vec4(sum, 1.0);
  }
`;

const COMPOSITE_FRAG = /* glsl */ `
  uniform sampler2D tScene;
  uniform sampler2D tBloom;
  uniform vec2 uResolution;
  uniform float uTime;
  uniform float uBloomStrength;
  uniform float uTiltShift;
  uniform float uSunFlare;
  uniform float uSaturation;
  uniform float uWarmth;
  uniform float uVignette;
  uniform float uChroma;
  uniform float uSparkle;
  varying vec2 vUv;

  vec3 acesFilm(vec3 x) {
    float a = 2.51;
    float b = 0.03;
    float c = 2.43;
    float d = 0.59;
    float e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
  }

  vec3 sampleTiltShift(vec2 uv, float blurAmt) {
    if (blurAmt <= 0.001) return texture2D(tScene, uv).rgb;
    vec2 px = (1.0 / uResolution) * blurAmt * 3.2;
    vec3 acc = texture2D(tScene, uv).rgb * 0.28;
    acc += texture2D(tScene, uv + vec2( px.x,  px.y)).rgb * 0.12;
    acc += texture2D(tScene, uv + vec2(-px.x,  px.y)).rgb * 0.12;
    acc += texture2D(tScene, uv + vec2( px.x, -px.y)).rgb * 0.12;
    acc += texture2D(tScene, uv + vec2(-px.x, -px.y)).rgb * 0.12;
    acc += texture2D(tScene, uv + vec2( px.x * 1.8, 0.0)).rgb * 0.06;
    acc += texture2D(tScene, uv + vec2(-px.x * 1.8, 0.0)).rgb * 0.06;
    acc += texture2D(tScene, uv + vec2(0.0,  px.y * 1.8)).rgb * 0.06;
    acc += texture2D(tScene, uv + vec2(0.0, -px.y * 1.8)).rgb * 0.06;
    return acc;
  }

  void main() {
    vec2 centered = vUv - 0.5;
    float distCenter = length(centered);

    // HD-2D Tilt-Shift blur band (sharp in the middle where player/NPCs stand, dreamy bokeh top & bottom)
    float vDist = abs(vUv.y - 0.50);
    float tiltBlur = smoothstep(0.24, 0.52, vDist) * uTiltShift;

    vec3 col;
    if (uChroma > 0.0001) {
      vec2 ca = centered * distCenter * uChroma;
      col.r = sampleTiltShift(vUv + ca, tiltBlur).r;
      col.g = sampleTiltShift(vUv, tiltBlur).g;
      col.b = sampleTiltShift(vUv - ca, tiltBlur).b;
    } else {
      col = sampleTiltShift(vUv, tiltBlur);
    }

    // Lush bloom glow
    vec3 bloom = texture2D(tBloom, vUv).rgb;
    col += bloom * uBloomStrength;

    // Warm diagonal golden sun-wash & subtle volumetric screen rays (upper-left sun)
    if (uSunFlare > 0.001) {
      vec2 sunPos = vec2(0.12, 0.92);
      float sunDist = length((vUv - sunPos) * vec2(1.15, 1.0));
      float glow = exp(-sunDist * 2.2) * 0.42 + exp(-sunDist * 5.0) * 0.25;

      // Soft animated diagonal rays
      vec2 d = vUv - sunPos;
      float ang = atan(d.y, d.x);
      float rays = 0.5 + 0.5 * sin(ang * 14.0 + uTime * 0.35);
      rays *= 0.5 + 0.5 * sin(ang * 23.0 - uTime * 0.22);
      float rayMask = exp(-sunDist * 1.45) * smoothstep(0.0, 0.55, rays);

      vec3 sunCol = mix(vec3(1.0, 0.78, 0.44), vec3(1.0, 0.62, 0.72), clamp(sunDist * 0.7, 0.0, 1.0));
      col += sunCol * (glow + rayMask * 0.26) * uSunFlare;

      // Subtle rose-gold atmospheric lift at the bottom edge
      float horizonHaze = smoothstep(0.55, 0.0, vUv.y) * 0.06 * uSunFlare;
      col += vec3(0.45, 0.24, 0.55) * horizonHaze;
    }

    // Subtle magical starlight glint on brightest highlights in yassified mode
    if (uSparkle > 0.001) {
      float bLuma = dot(bloom, vec3(0.3, 0.6, 0.1));
      float glint = sin(vUv.x * 160.0 + uTime * 2.4) * sin(vUv.y * 120.0 - uTime * 1.9);
      col += vec3(1.0, 0.92, 0.72) * pow(max(0.0, glint), 12.0) * smoothstep(0.22, 0.75, bLuma) * uSparkle * 0.8;
    }

    // Color grading: warm highlights + painterly cool-indigo shadows
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    vec3 shadowTint = vec3(0.93, 0.92, 1.08);
    vec3 hiTint = vec3(1.07, 1.01, 0.92);
    col *= mix(vec3(1.0), mix(shadowTint, hiTint, smoothstep(0.18, 0.78, luma)), uWarmth);

    // Saturation boost
    float luma2 = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(vec3(luma2), col, uSaturation);

    // Filmic tone curve
    col = acesFilm(col);

    // Cinema vignette
    float vig = 1.0 - smoothstep(0.42, 0.92, distCenter * 1.18) * uVignette;
    col *= vig;

    gl_FragColor = vec4(col, 1.0);
  }
`;

function createRadialGlowTexture(innerRgba, midRgba, outerRgba) {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0.0, innerRgba);
  g.addColorStop(0.35, midRgba);
  g.addColorStop(1.0, outerRgba);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSunbeamTexture() {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 256;
  const ctx = c.getContext("2d");
  // Horizontal soft profile * vertical fade
  const img = ctx.createImageData(64, 256);
  for (let y = 0; y < 256; y += 1) {
    const v = y / 255;
    const vFade = Math.sin(v * Math.PI) * (1.0 - v * 0.35);
    for (let x = 0; x < 64; x += 1) {
      const u = (x / 63) * 2 - 1;
      const hFade = Math.pow(Math.max(0, 1 - u * u), 2.2);
      const a = Math.round(Math.max(0, Math.min(1, vFade * hFade)) * 255);
      const idx = (y * 64 + x) * 4;
      img.data[idx] = 255;
      img.data[idx + 1] = 226;
      img.data[idx + 2] = 165;
      img.data[idx + 3] = a;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Fix triangle winding for mirrored-X camera-aligned export meshes so computed vertex normals
 * point outward/upward for accurate 3D directional lighting & shadows.
 */
export function buildMapGeometry(inst) {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(inst.vertices || [], 3));
  if (inst.uvs?.length) {
    geom.setAttribute("uv", new THREE.Float32BufferAttribute(inst.uvs, 2));
  }
  const rawIndices = inst.indices || [];
  if (inst.rendererType !== "SpriteRenderer" && rawIndices.length >= 3) {
    // Flip winding (i0, i1, i2) -> (i0, i2, i1) to compensate for mirrored export X-axis
    const flipped = new Array(rawIndices.length);
    for (let i = 0; i < rawIndices.length; i += 3) {
      flipped[i] = rawIndices[i];
      flipped[i + 1] = rawIndices[i + 2];
      flipped[i + 2] = rawIndices[i + 1];
    }
    geom.setIndex(flipped);
  } else {
    geom.setIndex(rawIndices);
  }
  for (const sm of inst.submeshes || []) {
    const count = Number(sm.triangleCount || 0) * 3;
    const mi = Math.max(0, (inst.materialIds || []).indexOf(String(sm.materialId ?? "")));
    if (count > 0) geom.addGroup(Number(sm.start || 0), count, mi);
  }
  geom.computeVertexNormals();
  return geom;
}

/**
 * Build paired { basic, lit } Three.js materials for a map material record so switching between
 * Standard / Prettier / Fully Yassified happens instantaneously without reloading textures.
 */
export function createMapMaterialPair(matRecord, mapUrlBase, texLoader, animatedMaterials) {
  const name = (matRecord?.name || "").toLowerCase();
  const floats = matRecord?.floats || {};
  const keywords = String(matRecord?.keywords || "");
  const queue = Number(matRecord?.renderQueue ?? -1);
  const rawFb = matRecord?.colors?._FlipbookXYS;
  const flipbook = Array.isArray(rawFb) && rawFb.length >= 2 && (Math.round(rawFb[0]) * Math.round(rawFb[1]) > 1)
    ? { columns: Math.round(rawFb[0]), rows: Math.round(rawFb[1]), speed: Number(rawFb[2]) || 1, startFrame: Number(rawFb[3]) || 0 }
    : null;
  const isWater = name.includes("water");
  const isEmissiveGlow = name.includes("glow") || keywords.includes("_EMISSION");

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

  // 1. Unlit baseline material ("Standard")
  const basic = new THREE.MeshBasicMaterial({
    map: tex,
    color,
    transparent,
    opacity,
    alphaTest,
    depthWrite,
    side: THREE.DoubleSide,
  });

  // 2. Lit PBR material ("Prettier" & "Fully Yassified")
  // Lift albedo slightly so PBR lighting matches Unity's bright directional/ambient exposure
  const litColor = color.clone().multiplyScalar(isWater ? 1.15 : 1.25);
  let lit;
  if (flipbook) {
    // Additive fire/FX stays bright unlit so it blooms gorgeously!
    lit = new THREE.MeshBasicMaterial({
      map: tex,
      color: new THREE.Color(1.4, 1.15, 0.85),
      transparent: true,
      opacity: 1.0,
      alphaTest: 0.04,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
  } else {
    lit = new THREE.MeshStandardMaterial({
      map: tex,
      color: litColor,
      transparent,
      opacity,
      alphaTest,
      depthWrite,
      roughness: isWater ? 0.16 : 0.9,
      metalness: isWater ? 0.28 : 0.04,
      emissive: isEmissiveGlow ? color.clone().multiplyScalar(1.3) : isWater ? new THREE.Color(0x164a5e) : new THREE.Color(0x000000),
      emissiveMap: matRecord?.isSprite ? tex : null,
      emissiveIntensity: isEmissiveGlow ? 1.4 : isWater ? 0.35 : matRecord?.isSprite ? 0.32 : 0.0,
      side: THREE.DoubleSide,
    });
  }

  if (flipbook) {
    basic.blending = THREE.AdditiveBlending;
    basic.userData.flipbook = flipbook;
    animatedMaterials.push(basic);
  } else if (isWater && tex) {
    basic.userData.waterScroll = true;
    animatedMaterials.push(basic);
  }

  return { basic, lit, isWater, isCutout: alphaTest > 0 && !transparent, isFlipbook: Boolean(flipbook) };
}

/**
 * Create paired { basic, lit, depth } materials for a pixel-art character/NPC billboard sprite.
 * In lit modes, characters cast real pixel-silhouette shadows and pick up warm sunset rim light
 * while emissiveMap keeps their hand-crafted pixel art crisp and readable.
 */
export function createActorMaterialSet(tex) {
  const basic = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: false,
    alphaTest: 0.45,
    depthWrite: true,
    depthTest: true,
    side: THREE.DoubleSide,
  });
  const lit = new THREE.MeshStandardMaterial({
    map: tex,
    color: new THREE.Color(0xffffff),
    emissive: new THREE.Color(0xffffff),
    emissiveMap: tex,
    emissiveIntensity: 0.52,
    roughness: 0.85,
    metalness: 0.0,
    transparent: false,
    alphaTest: 0.45,
    depthWrite: true,
    depthTest: true,
    side: THREE.DoubleSide,
  });
  const depth = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map: tex,
    alphaTest: 0.45,
  });
  return { basic, lit, depth };
}

export class HD2DLightingRig {
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.preset = "prettier"; // default to Prettier so it immediately pops, switchable anytime!
    this.exportTransform = null;
    this.mapMeshes = [];
    this.actorMeshes = [];

    // Enable soft shadows on renderer
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // 3D Lighting & Atmosphere container
    this.fxRoot = new THREE.Group();
    scene.add(this.fxRoot);

    this.hemi = new THREE.HemisphereLight(0xcde6ff, 0x5c4b6e, 1.2);
    this.sun = new THREE.DirectionalLight(0xffe1ad, 2.2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 90;
    const d = 22;
    this.sun.shadow.camera.left = -d;
    this.sun.shadow.camera.right = d;
    this.sun.shadow.camera.top = d;
    this.sun.shadow.camera.bottom = -d;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.045;
    this.sunTarget = new THREE.Object3D();
    this.sun.target = this.sunTarget;

    this.fill = new THREE.DirectionalLight(0x8ab7f5, 0.45);
    this.fillTarget = new THREE.Object3D();
    this.fill.target = this.fillTarget;

    this.fxRoot.add(this.hemi, this.sun, this.sunTarget, this.fill, this.fillTarget);

    // Dynamic accent lantern lights + soft halo orbs (activated in prettier/yassified)
    this.lanternGroup = new THREE.Group();
    this.fxRoot.add(this.lanternGroup);
    this.lanterns = [];

    // 3D Floating Motes / Fireflies
    this.moteGroup = new THREE.Group();
    this.fxRoot.add(this.moteGroup);
    this.motes = null;
    this.moteMeta = [];

    // 3D Volumetric Sunbeams (yassified)
    this.beamGroup = new THREE.Group();
    this.fxRoot.add(this.beamGroup);
    this.beams = [];

    // Soft glowing textures
    this.glowTexWarm = createRadialGlowTexture("rgba(255,246,210,1)", "rgba(255,180,82,0.55)", "rgba(255,120,40,0)");
    this.glowTexRose = createRadialGlowTexture("rgba(255,240,250,1)", "rgba(255,160,210,0.5)", "rgba(180,90,255,0)");
    this.glowTexAqua = createRadialGlowTexture("rgba(220,255,255,1)", "rgba(85,220,245,0.5)", "rgba(40,140,220,0)");
    this.sunbeamTex = createSunbeamTexture();

    // Multi-Pass Pure-GLSL Post-Processing Setup
    this.postScene = new THREE.Scene();
    this.postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quadGeom = new THREE.PlaneGeometry(2, 2);

    this.brightMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BRIGHT_PASS_FRAG,
      uniforms: {
        tDiffuse: { value: null },
        uThreshold: { value: 0.74 },
        uSoftKnee: { value: 0.5 },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.blurMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BLUR_FRAG,
      uniforms: {
        tDiffuse: { value: null },
        uDir: { value: new THREE.Vector2(1 / 512, 0) },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.compositeMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: COMPOSITE_FRAG,
      uniforms: {
        tScene: { value: null },
        tBloom: { value: null },
        uResolution: { value: new THREE.Vector2(1280, 800) },
        uTime: { value: 0 },
        uBloomStrength: { value: 0.35 },
        uTiltShift: { value: 0.0 },
        uSunFlare: { value: 0.0 },
        uSaturation: { value: 1.08 },
        uWarmth: { value: 0.35 },
        uVignette: { value: 0.25 },
        uChroma: { value: 0.0 },
        uSparkle: { value: 0.0 },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.postQuad = new THREE.Mesh(quadGeom, this.compositeMat);
    this.postScene.add(this.postQuad);

    this.rtScene = null;
    this.rtBloomA = null;
    this.rtBloomB = null;
    this._rtWidth = 0;
    this._rtHeight = 0;
  }

  ensureRenderTargets(width, height) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(2, Math.floor(width * dpr));
    const h = Math.max(2, Math.floor(height * dpr));
    if (this.rtScene && this._rtWidth === w && this._rtHeight === h) return;
    this._rtWidth = w;
    this._rtHeight = h;

    if (this.rtScene) this.rtScene.dispose();
    if (this.rtBloomA) this.rtBloomA.dispose();
    if (this.rtBloomB) this.rtBloomB.dispose();

    const opts = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
    };
    this.rtScene = new THREE.WebGLRenderTarget(w, h, { ...opts, depthBuffer: true });
    const bw = Math.max(2, Math.floor(w / 2));
    const bh = Math.max(2, Math.floor(h / 2));
    this.rtBloomA = new THREE.WebGLRenderTarget(bw, bh, { ...opts, depthBuffer: false });
    this.rtBloomB = new THREE.WebGLRenderTarget(bw, bh, { ...opts, depthBuffer: false });
    this.compositeMat.uniforms.uResolution.value.set(w, h);
  }

  configureForMap(exportTransform, centerWorld, radius = 14) {
    this.exportTransform = exportTransform;
    this.centerWorld = centerWorld.clone();
    this.radius = Math.max(8, radius);

    // Align HemisphereLight sky direction with true vertical axisY
    this.hemi.position.copy(exportTransform.axisY).multiplyScalar(50);

    this._rebuildLanterns();
    this._rebuildMotes();
    this._rebuildSunbeams();
    this.applyPreset(this.preset);
  }

  registerMapMeshes(meshes) {
    this.mapMeshes = meshes;
    this._syncMaterials();
  }

  registerActors(actors) {
    this.actorMeshes = actors;
    this._syncMaterials();
  }

  _worldToExport(wx, wy, wz) {
    return new THREE.Vector3(wx, wy, wz).applyMatrix4(this.exportTransform.matrix);
  }

  _rebuildLanterns() {
    while (this.lanternGroup.children.length) {
      const ch = this.lanternGroup.children[0];
      this.lanternGroup.remove(ch);
      if (ch.material) ch.material.dispose();
    }
    this.lanterns = [];
    if (!this.exportTransform || !this.centerWorld) return;

    const c = this.centerWorld;
    const offsets = [
      { dx: -4.8, dy: 2.8, dz: -2.4, color: 0xffa64d, tex: this.glowTexWarm, intensity: 3.6, scale: 1.5 },
      { dx: 4.8, dy: 2.8, dz: -2.0, color: 0xff9a52, tex: this.glowTexWarm, intensity: 3.6, scale: 1.5 },
      { dx: -3.2, dy: 2.9, dz: 4.6, color: 0xffb366, tex: this.glowTexWarm, intensity: 3.2, scale: 1.4 },
      { dx: 4.2, dy: 2.9, dz: 4.2, color: 0xff8ad8, tex: this.glowTexRose, intensity: 3.0, scale: 1.5 },
      { dx: 0.4, dy: 3.6, dz: -4.5, color: 0x7aeaff, tex: this.glowTexAqua, intensity: 2.6, scale: 1.4 },
    ];

    for (let i = 0; i < offsets.length; i += 1) {
      const o = offsets[i];
      const pos = this._worldToExport(c.x + o.dx, c.y + o.dy, c.z + o.dz);
      const pl = new THREE.PointLight(o.color, o.intensity, 14, 1.5);
      pl.position.copy(pos);

      const orbMat = new THREE.SpriteMaterial({
        map: o.tex,
        transparent: true,
        opacity: 0.34,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const orb = new THREE.Sprite(orbMat);
      orb.position.copy(pos);
      orb.scale.set(o.scale, o.scale, 1);
      orb.renderOrder = 25;

      this.lanternGroup.add(pl, orb);
      this.lanterns.push({
        light: pl,
        orb,
        baseIntensity: o.intensity,
        baseScale: o.scale,
        phase: i * 1.37,
      });
    }
  }

  _rebuildMotes() {
    while (this.moteGroup.children.length) {
      const ch = this.moteGroup.children[0];
      this.moteGroup.remove(ch);
      if (ch.geometry) ch.geometry.dispose();
      if (ch.material) ch.material.dispose();
    }
    this.motes = null;
    this.moteMeta = [];
    if (!this.exportTransform || !this.centerWorld) return;

    const count = 240;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const c = this.centerWorld;
    const r = this.radius;

    const palette = [
      new THREE.Color(0xffe7a3), // warm gold
      new THREE.Color(0xffc978), // honey amber
      new THREE.Color(0xffb5dc), // sakura rose
      new THREE.Color(0xa6f4ff), // stardust aqua
    ];

    for (let i = 0; i < count; i += 1) {
      const wx = c.x + (Math.random() - 0.5) * r * 2.1;
      const wy = c.y + Math.random() * 5.5 + 0.3;
      const wz = c.z + (Math.random() - 0.5) * r * 2.1;
      const ep = this._worldToExport(wx, wy, wz);
      positions[i * 3] = ep.x;
      positions[i * 3 + 1] = ep.y;
      positions[i * 3 + 2] = ep.z;

      const col = palette[i % palette.length];
      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;

      this.moteMeta.push({
        wx,
        wy,
        wz,
        baseY: wy,
        speedY: 0.14 + Math.random() * 0.25,
        drift: 0.25 + Math.random() * 0.45,
        phase: Math.random() * Math.PI * 2,
      });
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.PointsMaterial({
      size: 0.42,
      map: this.glowTexWarm,
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: false,
    });
    this.motes = new THREE.Points(geom, mat);
    this.motes.renderOrder = 26;
    this.moteGroup.add(this.motes);
  }

  _rebuildSunbeams() {
    while (this.beamGroup.children.length) {
      const ch = this.beamGroup.children[0];
      this.beamGroup.remove(ch);
      if (ch.geometry) ch.geometry.dispose();
      if (ch.material) ch.material.dispose();
    }
    this.beams = [];
    if (!this.exportTransform || !this.centerWorld) return;

    const c = this.centerWorld;
    const beamConfigs = [
      { dx: -4.5, dz: -2.0, w: 4.2, h: 16.0, op: 0.14 },
      { dx: -0.5, dz: 1.5,  w: 5.0, h: 17.0, op: 0.16 },
      { dx: 4.0,  dz: -0.5, w: 3.8, h: 15.0, op: 0.12 },
      { dx: 1.5,  dz: -4.8, w: 4.5, h: 16.0, op: 0.13 },
    ];

    for (let i = 0; i < beamConfigs.length; i += 1) {
      const b = beamConfigs[i];
      const geom = new THREE.PlaneGeometry(b.w, b.h);
      const mat = new THREE.MeshBasicMaterial({
        map: this.sunbeamTex,
        color: new THREE.Color(0xffd28a),
        transparent: true,
        opacity: b.op,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geom, mat);
      const pos = this._worldToExport(c.x + b.dx, c.y + 5.2, c.z + b.dz);
      mesh.position.copy(pos);
      mesh.renderOrder = 24;
      this.beamGroup.add(mesh);
      this.beams.push({ mesh, baseOpacity: b.op, phase: i * 1.7 });
    }
  }

  _syncMaterials() {
    const isLit = this.preset !== "standard";
    for (const mesh of this.mapMeshes) {
      const pairs = mesh.userData.matPairs;
      if (!pairs) continue;
      if (pairs.length === 1) {
        mesh.material = isLit ? pairs[0].lit : pairs[0].basic;
      } else {
        mesh.material = pairs.map((p) => (isLit ? p.lit : p.basic));
      }
      const hasWaterOrFx = pairs.some((p) => p.isWater || p.isFlipbook);
      mesh.castShadow = isLit && !hasWaterOrFx;
      mesh.receiveShadow = isLit && !pairs.some((p) => p.isFlipbook);
    }

    for (const actor of this.actorMeshes) {
      if (!actor?.matSet) continue;
      actor.mesh.material = isLit ? actor.matSet.lit : actor.matSet.basic;
      actor.mesh.customDepthMaterial = actor.matSet.depth;
      actor.mesh.castShadow = isLit;
      actor.mesh.receiveShadow = false;
      // Soften fake contact shadow when real directional shadows are active
      if (actor.shadow?.material) {
        actor.shadow.material.opacity = isLit ? 0.55 : 1.0;
      }
    }
  }

  applyPreset(presetId) {
    if (!LIGHTING_PRESETS.some((p) => p.id === presetId)) presetId = "prettier";
    this.preset = presetId;

    const isStandard = presetId === "standard";
    const isPrettier = presetId === "prettier";
    const isYass = presetId === "yassified";

    this.renderer.shadowMap.enabled = !isStandard;
    this.renderer.toneMapping = THREE.NoToneMapping; // Post shader handles ACES in prettier/yassified

    if (isStandard) {
      this.renderer.setClearColor(0x171d27, 1);
      this.hemi.intensity = 0;
      this.sun.intensity = 0;
      this.fill.intensity = 0;
      this.lanternGroup.visible = false;
      this.moteGroup.visible = false;
      this.beamGroup.visible = false;
    } else if (isPrettier) {
      this.renderer.setClearColor(0x1a2232, 1);
      this.hemi.color.setHex(0xdcf0ff);
      this.hemi.groundColor.setHex(0x766487);
      this.hemi.intensity = 1.65;

      this.sun.color.setHex(0xffe6ba);
      this.sun.intensity = 2.15;

      this.fill.color.setHex(0x9bc4fa);
      this.fill.intensity = 0.72;

      this.lanternGroup.visible = true;
      for (const l of this.lanterns) {
        l.light.intensity = l.baseIntensity * 0.45;
        l.orb.visible = false;
      }
      this.moteGroup.visible = true;
      if (this.motes) {
        this.motes.material.size = 10.0;
        this.motes.material.opacity = 0.5;
      }
      this.beamGroup.visible = false;

      // Subtle, luminous HD-2D Golden Hour post settings
      this.brightMat.uniforms.uThreshold.value = 0.78;
      this.compositeMat.uniforms.uBloomStrength.value = 0.24;
      this.compositeMat.uniforms.uTiltShift.value = 0.16;
      this.compositeMat.uniforms.uSunFlare.value = 0.22;
      this.compositeMat.uniforms.uSaturation.value = 1.12;
      this.compositeMat.uniforms.uWarmth.value = 0.32;
      this.compositeMat.uniforms.uVignette.value = 0.2;
      this.compositeMat.uniforms.uChroma.value = 0.0;
      this.compositeMat.uniforms.uSparkle.value = 0.0;
    } else if (isYass) {
      this.renderer.setClearColor(0x1f1430, 1);
      this.hemi.color.setHex(0xffd2ec);
      this.hemi.groundColor.setHex(0x5b3682);
      this.hemi.intensity = 1.72;

      this.sun.color.setHex(0xffab59);
      this.sun.intensity = 2.75;

      this.fill.color.setHex(0xb08eff);
      this.fill.intensity = 0.88;

      this.lanternGroup.visible = true;
      for (const l of this.lanterns) {
        l.light.intensity = l.baseIntensity * 1.15;
        l.orb.visible = true;
      }
      this.moteGroup.visible = true;
      if (this.motes) {
        this.motes.material.size = 19.0;
        this.motes.material.opacity = 0.92;
      }
      this.beamGroup.visible = true;

      // FULL HD-2D OCTOPATH DREAMCORE GLAMOUR POST SETTINGS!!
      this.brightMat.uniforms.uThreshold.value = 0.58;
      this.compositeMat.uniforms.uBloomStrength.value = 0.58;
      this.compositeMat.uniforms.uTiltShift.value = 0.72;
      this.compositeMat.uniforms.uSunFlare.value = 0.68;
      this.compositeMat.uniforms.uSaturation.value = 1.28;
      this.compositeMat.uniforms.uWarmth.value = 0.68;
      this.compositeMat.uniforms.uVignette.value = 0.42;
      this.compositeMat.uniforms.uChroma.value = 0.0045;
      this.compositeMat.uniforms.uSparkle.value = 1.0;
    }

    this._syncMaterials();
  }

  update(dt, focusWorldPos) {
    if (this.preset === "standard" || !this.exportTransform) return;
    const now = performance.now() / 1000;
    this.compositeMat.uniforms.uTime.value = now;

    // Keep DirectionalLight shadow frustum centered on player/town center for razor-sharp shadows
    const fc = focusWorldPos || this.centerWorld || new THREE.Vector3();
    const targetExp = this._worldToExport(fc.x, fc.y, fc.z);
    this.sunTarget.position.copy(targetExp);
    this.fillTarget.position.copy(targetExp);

    // Sun angle: Prettier = crisp golden afternoon; Yassified = dramatic low sunset raking light!
    const isYass = this.preset === "yassified";
    const sunDirWorld = isYass
      ? new THREE.Vector3(-18, 16, -12)
      : new THREE.Vector3(-14, 24, -10);
    const sunPosExp = this._worldToExport(fc.x + sunDirWorld.x, fc.y + sunDirWorld.y, fc.z + sunDirWorld.z);
    this.sun.position.copy(sunPosExp);

    const fillPosExp = this._worldToExport(fc.x + 14, fc.y + 12, fc.z + 12);
    this.fill.position.copy(fillPosExp);

    // Organic flickering lanterns & floating halo orbs
    if (this.lanternGroup.visible) {
      const mult = isYass ? 1.15 : 0.45;
      for (const l of this.lanterns) {
        const flicker = 0.88 + 0.12 * Math.sin(now * 4.3 + l.phase) + 0.06 * Math.sin(now * 9.7 + l.phase * 2.1);
        l.light.intensity = l.baseIntensity * mult * flicker;
        if (l.orb.visible) {
          const s = l.baseScale * (0.94 + 0.08 * flicker);
          l.orb.scale.set(s, s, 1);
        }
      }
    }

    // Drift 3D floating sun-motes / fireflies
    if (this.motes && this.moteGroup.visible) {
      const posAttr = this.motes.geometry.getAttribute("position");
      const activeCount = isYass ? this.moteMeta.length : Math.floor(this.moteMeta.length * 0.45);
      this.motes.geometry.setDrawRange(0, activeCount);
      for (let i = 0; i < activeCount; i += 1) {
        const m = this.moteMeta[i];
        m.wy += m.speedY * dt;
        if (m.wy > (this.centerWorld?.y || 0) + 6.2) m.wy = (this.centerWorld?.y || 0) + 0.2;
        const wx = m.wx + Math.sin(now * m.drift + m.phase) * 0.45;
        const wz = m.wz + Math.cos(now * m.drift * 0.8 + m.phase) * 0.45;
        const ep = this._worldToExport(wx, m.wy, wz);
        posAttr.setXYZ(i, ep.x, ep.y, ep.z);
      }
      posAttr.needsUpdate = true;
    }

    // Orient & breathe 3D diagonal volumetric sunbeams toward camera
    if (this.beamGroup.visible && this.beams.length) {
      const upAxis = this.exportTransform.axisY;
      // Slant beams diagonally along the sunset angle
      const slant = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -0.44);
      for (const b of this.beams) {
        const toCam = new THREE.Vector3().subVectors(this.camera.position, b.mesh.position);
        toCam.addScaledVector(upAxis, -toCam.dot(upAxis));
        if (toCam.lengthSq() > 1e-6) {
          toCam.normalize();
          const rightAxis = new THREE.Vector3().crossVectors(upAxis, toCam).normalize();
          b.mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(rightAxis, upAxis, toCam));
          b.mesh.quaternion.multiply(slant);
        }
        b.mesh.material.opacity = b.baseOpacity * (0.78 + 0.22 * Math.sin(now * 0.8 + b.phase));
      }
    }
  }

  render() {
    if (this.preset === "standard") {
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
      return;
    }

    const size = new THREE.Vector2();
    this.renderer.getSize(size);
    this.ensureRenderTargets(size.x, size.y);

    // 1. Render 3D lit scene into HDR render target
    this.renderer.setRenderTarget(this.rtScene);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);

    // 2. Bright-pass extract into half-res rtBloomA
    this.postQuad.material = this.brightMat;
    this.brightMat.uniforms.tDiffuse.value = this.rtScene.texture;
    this.renderer.setRenderTarget(this.rtBloomA);
    this.renderer.render(this.postScene, this.postCamera);

    // 3. Separable Gaussian blur (2 iterations for silky wide halo)
    const bw = this.rtBloomA.width;
    const bh = this.rtBloomA.height;
    this.postQuad.material = this.blurMat;
    const passes = this.preset === "yassified" ? 3 : 2;
    for (let i = 0; i < passes; i += 1) {
      const spread = 1.0 + i * 0.85;
      this.blurMat.uniforms.tDiffuse.value = this.rtBloomA.texture;
      this.blurMat.uniforms.uDir.value.set(spread / bw, 0);
      this.renderer.setRenderTarget(this.rtBloomB);
      this.renderer.render(this.postScene, this.postCamera);

      this.blurMat.uniforms.tDiffuse.value = this.rtBloomB.texture;
      this.blurMat.uniforms.uDir.value.set(0, spread / bh);
      this.renderer.setRenderTarget(this.rtBloomA);
      this.renderer.render(this.postScene, this.postCamera);
    }

    // 4. Final HD-2D Composite -> screen!
    this.postQuad.material = this.compositeMat;
    this.compositeMat.uniforms.tScene.value = this.rtScene.texture;
    this.compositeMat.uniforms.tBloom.value = this.rtBloomA.texture;
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.postScene, this.postCamera);
  }
}
