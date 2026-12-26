const CHAR_ROOT = "../extracted/characters";

const els = {
  topStats: document.getElementById("topStats"),
  searchInput: document.getElementById("searchInput"),
  categoryFilters: document.getElementById("categoryFilters"),
  charList: document.getElementById("charList"),
  canvasWrap: document.getElementById("canvasWrap"),
  spriteCanvas: document.getElementById("spriteCanvas"),
  stageBadge: document.getElementById("stageBadge"),
  frameOverlay: document.getElementById("frameOverlay"),
  zoomRange: document.getElementById("zoomRange"),
  zoomLabel: document.getElementById("zoomLabel"),
  showWeapon: document.getElementById("showWeapon"),
  showPedestal: document.getElementById("showPedestal"),
  showPivot: document.getElementById("showPivot"),
  bgSelect: document.getElementById("bgSelect"),
  btnPlay: document.getElementById("btnPlay"),
  btnPrev: document.getElementById("btnPrev"),
  btnNext: document.getElementById("btnNext"),
  timeline: document.getElementById("timeline"),
  timeLabel: document.getElementById("timeLabel"),
  loopCheck: document.getElementById("loopCheck"),
  speedSelect: document.getElementById("speedSelect"),
  heroPortrait: document.getElementById("heroPortrait"),
  heroName: document.getElementById("heroName"),
  heroMeta: document.getElementById("heroMeta"),
  weaponSelect: document.getElementById("weaponSelect"),
  quickActions: document.getElementById("quickActions"),
  actionCount: document.getElementById("actionCount"),
  actionFilter: document.getElementById("actionFilter"),
  actionList: document.getElementById("actionList"),
  sheetMeta: document.getElementById("sheetMeta"),
  sheetCanvas: document.getElementById("sheetCanvas"),
  extractModal: document.getElementById("extractModal"),
  extractModalSlug: document.getElementById("extractModalSlug"),
  extractLog: document.getElementById("extractLog"),
  extractModalStatus: document.getElementById("extractModalStatus"),
  extractClose: document.getElementById("extractClose"),
};

const ctx = els.spriteCanvas.getContext("2d");
const sheetCtx = els.sheetCanvas.getContext("2d");

const state = {
  index: null,
  category: "all",
  search: "",
  activeSlug: new URLSearchParams(window.location.search).get("char") || "",
  charData: null,
  sheetImg: null,
  weaponImages: {},
  selectedWeaponId: "",
  action: "idle",
  dir: "RF",
  playing: true,
  loop: true,
  speed: 1.0,
  time: 0,
  lastTick: performance.now(),
  zoom: 6,
};

const QUICK_ACTION_ORDER = ["idle", "walk", "run", "move", "attack", "attack2", "cast", "Exskill", "dodge", "hit", "jumpUp", "die", "cheer", "nod"];

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load ${url}`));
    img.src = url;
  });
}

function getActiveClip() {
  if (!state.charData) return null;
  const anims = state.charData.animations || {};
  const candidates = [
    `${state.action}_${state.dir}`,
    state.action,
    `${state.action}_RF`,
    `${state.action}_LF`,
    `${state.action}_RB`,
    `${state.action}_LB`,
  ];
  for (const key of candidates) {
    if (anims[key]) return anims[key];
  }
  const firstKey = Object.keys(anims)[0];
  return firstKey ? anims[firstKey] : null;
}

function getActiveWeapon() {
  if (!state.charData || !state.selectedWeaponId) return null;
  return (state.charData.weapons || []).find((w) => w.id === state.selectedWeaponId) || null;
}

function getWeaponClip(weapon, bodyClip) {
  if (!weapon || !bodyClip) return null;
  const anims = weapon.animations || {};
  const key = bodyClip.dir ? `${bodyClip.action}_${bodyClip.dir}` : bodyClip.action;
  if (anims[key]) return anims[key];
  if (anims[bodyClip.action]) return anims[bodyClip.action];
  return null;
}

function frameAtTime(clip, t) {
  const frames = clip?.frames || [];
  if (!frames.length) return { frame: null, index: 0 };
  let chosen = 0;
  for (let i = 0; i < frames.length; i += 1) {
    if (frames[i].t <= t + 1e-4) chosen = i;
    else break;
  }
  return { frame: frames[chosen], index: chosen };
}

function renderRoster() {
  if (!state.index) return;
  const q = state.search.trim().toLowerCase();
  const chars = (state.index.characters || []).filter((c) => {
    if (state.category !== "all" && c.category !== state.category) return false;
    if (q && !`${c.displayName} ${c.slug} ${c.faction} ${c.category}`.toLowerCase().includes(q)) return false;
    return true;
  });

  els.topStats.textContent = `${state.index.extractedCount} / ${state.index.characterCount} extracted`;
  els.charList.replaceChildren();

  const limit = Math.min(chars.length, 250);
  for (let i = 0; i < limit; i += 1) {
    const c = chars[i];
    const row = document.createElement("div");
    row.className = [
      "char-row",
      c.slug === state.activeSlug ? "is-active" : "",
      !c.isExtracted ? "is-unextracted" : "",
    ].filter(Boolean).join(" ");

    if (c.isExtracted && c.portrait) {
      const img = document.createElement("img");
      img.className = "char-avatar";
      img.src = `${CHAR_ROOT}/${c.slug}/${c.portrait}`;
      img.alt = c.displayName;
      row.append(img);
    } else {
      const ph = document.createElement("div");
      ph.className = "char-avatar char-avatar--placeholder";
      ph.textContent = (c.displayName || c.slug).slice(0, 2).toUpperCase();
      row.append(ph);
    }

    const body = document.createElement("div");
    body.className = "char-row__body";
    const nameEl = document.createElement("div");
    nameEl.className = "char-row__name";
    nameEl.textContent = c.displayName;
    const subEl = document.createElement("div");
    subEl.className = "char-row__sub";
    subEl.textContent = c.isExtracted
      ? `${c.faction} · ${c.animationCount || 0} clips${c.weaponCount ? ` · ${c.weaponCount} wpn` : ""}`
      : `${c.faction} · ${c.slug}`;
    body.append(nameEl, subEl);
    row.append(body);

    if (c.isExtracted) {
      row.addEventListener("click", () => selectCharacter(c.slug));
    } else {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "extract-btn";
      btn.textContent = "Extract";
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        extractCharacterOnDemand(c.slug);
      });
      row.append(btn);
    }
    els.charList.append(row);
  }
}

function renderActionControls() {
  if (!state.charData) return;
  const actions = state.charData.actions || [];
  els.actionCount.textContent = String(actions.length);

  // Quick actions
  els.quickActions.replaceChildren();
  const quick = QUICK_ACTION_ORDER.filter((a) => actions.some((x) => x.toLowerCase() === a.toLowerCase()));
  for (const q of quick.slice(0, 10)) {
    const exact = actions.find((x) => x.toLowerCase() === q.toLowerCase());
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `quick-btn${exact === state.action ? " is-active" : ""}`;
    btn.textContent = exact;
    btn.addEventListener("click", () => setAction(exact));
    els.quickActions.append(btn);
  }

  // Full action list
  const q = els.actionFilter.value.trim().toLowerCase();
  els.actionList.replaceChildren();
  const anims = state.charData.animations || {};
  for (const act of actions) {
    if (q && !act.toLowerCase().includes(q)) continue;
    const dirs = ["RF", "LF", "RB", "LB"].filter((d) => Boolean(anims[`${act}_${d}`]));
    const sample = anims[`${act}_${dirs[0] || ""}`] || anims[act];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `action-item${act === state.action ? " is-active" : ""}`;
    const label = document.createElement("span");
    label.textContent = act;
    const meta = document.createElement("span");
    meta.className = "action-item__meta";
    meta.textContent = `${sample ? sample.frames.length : 0}f · ${dirs.length || 1}d`;
    btn.append(label, meta);
    btn.addEventListener("click", () => setAction(act));
    els.actionList.append(btn);
  }

  updateDirectionButtons();
}

function updateDirectionButtons() {
  const anims = state.charData?.animations || {};
  for (const btn of document.querySelectorAll(".dir-btn")) {
    const d = btn.dataset.dir;
    const available = Boolean(anims[`${state.action}_${d}`]);
    btn.disabled = !available && Boolean(anims[state.action]);
    btn.classList.toggle("is-active", d === state.dir);
  }
}

function setAction(action) {
  state.action = action;
  state.time = 0;
  const anims = state.charData?.animations || {};
  if (!anims[`${action}_${state.dir}`]) {
    const alt = ["RF", "LF", "RB", "LB"].find((d) => Boolean(anims[`${action}_${d}`]));
    if (alt) state.dir = alt;
  }
  const clip = getActiveClip();
  if (clip) {
    state.loop = clip.loop;
    els.loopCheck.checked = state.loop;
  }
  state.playing = true;
  els.btnPlay.textContent = "⏸ Pause";
  renderActionControls();
}

function drawSpriteLayer(img, sp, originX, originY, zoom, flipX, offsetX = 0, offsetY = 0) {
  if (!img || !sp) return;
  const ppu = sp.ppu || 43;
  const dxPx = Math.round(offsetX * ppu * zoom);
  const dyPx = Math.round(-offsetY * ppu * zoom);
  const drawW = sp.w * zoom;
  const drawH = sp.h * zoom;
  const pivotPxX = sp.pivotX * drawW;
  const pivotPxY = (1 - sp.pivotY) * drawH;

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.translate(Math.round(originX + dxPx), Math.round(originY + dyPx));
  if (flipX) {
    ctx.scale(-1, 1);
  }
  ctx.drawImage(
    img,
    sp.x, sp.y, sp.w, sp.h,
    Math.round(-pivotPxX), Math.round(-pivotPxY), drawW, drawH,
  );
  ctx.restore();
}

function drawPedestal(cx, cy, zoom) {
  const rx = 24 * zoom;
  const ry = 12 * zoom;
  ctx.save();
  // Isometric tactical tile diamond
  ctx.beginPath();
  ctx.moveTo(cx, cy - ry);
  ctx.lineTo(cx + rx, cy);
  ctx.lineTo(cx, cy + ry);
  ctx.lineTo(cx - rx, cy);
  ctx.closePath();
  ctx.fillStyle = "rgba(224, 179, 84, 0.10)";
  ctx.fill();
  ctx.strokeStyle = "rgba(224, 179, 84, 0.45)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Soft ground shadow ellipse
  ctx.beginPath();
  ctx.ellipse(cx, cy, 10 * zoom, 4.5 * zoom, 0, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(0, 0, 0, 0.38)";
  ctx.fill();
  ctx.restore();
}

function drawSheetPreview(activeSprite) {
  const w = els.sheetCanvas.width;
  const h = els.sheetCanvas.height;
  sheetCtx.clearRect(0, 0, w, h);
  if (!state.sheetImg) return;
  const scale = Math.min(w / state.sheetImg.width, h / state.sheetImg.height);
  const dw = state.sheetImg.width * scale;
  const dh = state.sheetImg.height * scale;
  const ox = (w - dw) / 2;
  const oy = (h - dh) / 2;
  sheetCtx.imageSmoothingEnabled = false;
  sheetCtx.drawImage(state.sheetImg, ox, oy, dw, dh);
  if (activeSprite) {
    sheetCtx.strokeStyle = "#e0b354";
    sheetCtx.lineWidth = 2;
    sheetCtx.strokeRect(
      ox + activeSprite.x * scale,
      oy + activeSprite.y * scale,
      activeSprite.w * scale,
      activeSprite.h * scale,
    );
  }
}

function renderFrame() {
  const rect = els.canvasWrap.getBoundingClientRect();
  const cw = Math.max(300, Math.floor(rect.width));
  const ch = Math.max(240, Math.floor(rect.height));
  if (els.spriteCanvas.width !== cw || els.spriteCanvas.height !== ch) {
    els.spriteCanvas.width = cw;
    els.spriteCanvas.height = ch;
  }
  ctx.clearRect(0, 0, cw, ch);
  ctx.imageSmoothingEnabled = false;

  const cx = Math.floor(cw / 2);
  const cy = Math.floor(ch * 0.68);
  const zoom = state.zoom;

  if (els.showPedestal.checked) {
    drawPedestal(cx, cy, zoom);
  }

  const clip = getActiveClip();
  if (!clip || !state.sheetImg) {
    els.stageBadge.textContent = state.charData ? `${state.charData.displayName} (no clip)` : "Select a character";
    return;
  }

  const { frame, index } = frameAtTime(clip, state.time);
  const bodySp = frame?.sprite ? state.charData.sprites[frame.sprite] : null;
  const flipX = Boolean(frame?.flipX);
  const offset = frame?.offset || [0, 0, 0];
  const weaponOffset = frame?.weaponOffset || [0, 0, -0.01];

  const weapon = els.showWeapon.checked ? getActiveWeapon() : null;
  const wClip = weapon ? getWeaponClip(weapon, clip) : null;
  const wImg = weapon ? state.weaponImages[weapon.id] : null;
  const wFrame = wClip ? frameAtTime(wClip, state.time % wClip.duration).frame : null;
  const wSp = wFrame?.sprite ? weapon.sprites[wFrame.sprite] : null;

  // Draw weapon behind if weaponOffset.z > 0, else in front
  const weaponBehind = weaponOffset[2] > 0;
  if (weaponBehind && wImg && wSp) {
    drawSpriteLayer(wImg, wSp, cx, cy, zoom, flipX, offset[0] + weaponOffset[0], offset[1] + weaponOffset[1]);
  }
  if (bodySp) {
    drawSpriteLayer(state.sheetImg, bodySp, cx, cy, zoom, flipX, offset[0], offset[1]);
  }
  if (!weaponBehind && wImg && wSp) {
    drawSpriteLayer(wImg, wSp, cx, cy, zoom, flipX, offset[0] + weaponOffset[0], offset[1] + weaponOffset[1]);
  }

  if (els.showPivot.checked) {
    ctx.strokeStyle = "#ff5c77";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx - 10, cy); ctx.lineTo(cx + 10, cy);
    ctx.moveTo(cx, cy - 10); ctx.lineTo(cx, cy + 10);
    ctx.stroke();
  }

  els.stageBadge.textContent = `${state.charData.displayName} · ${clip.action}${clip.dir ? ` [${clip.dir}]` : ""}${flipX ? " (FlipX)" : ""}`;
  els.frameOverlay.textContent = `Frame ${index + 1}/${clip.frames.length} · ${frame?.sprite || "-"}${wSp ? ` + ${wFrame.sprite}` : ""}`;
  els.timeline.value = String(Math.round((state.time / Math.max(clip.duration, 0.001)) * 1000));
  els.timeLabel.textContent = `${state.time.toFixed(2)}s / ${clip.duration.toFixed(2)}s`;

  drawSheetPreview(bodySp);
}

function tick(now) {
  const dt = Math.min(0.1, Math.max(0, (now - state.lastTick) / 1000));
  state.lastTick = now;

  const clip = getActiveClip();
  if (clip && state.playing) {
    state.time += dt * state.speed;
    if (state.time >= clip.duration) {
      if (state.loop) {
        state.time %= clip.duration;
      } else {
        state.time = clip.duration;
        state.playing = false;
        els.btnPlay.textContent = "▶ Play";
      }
    }
  }
  renderFrame();
  window.requestAnimationFrame(tick);
}

async function selectCharacter(slug) {
  state.activeSlug = slug;
  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.set("char", slug);
  window.history.replaceState({}, "", nextUrl);
  renderRoster();

  const base = `${CHAR_ROOT}/${slug}`;
  const resp = await fetch(`${base}/character.json`, { cache: "no-store" });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  state.charData = data;
  state.sheetImg = await loadImage(`${base}/${data.sheet.path}`);
  state.weaponImages = {};
  for (const w of data.weapons || []) {
    try {
      state.weaponImages[w.id] = await loadImage(`${base}/${w.sheet.path}`);
    } catch {
      // ignore optional weapon load error
    }
  }

  els.heroName.textContent = data.displayName;
  els.heroMeta.textContent = `${data.faction} · ${data.slug} · ${data.stats.animationCount} clips · ${data.stats.spriteCount} sprites`;
  els.sheetMeta.textContent = `${data.sheet.width}×${data.sheet.height} (PPU ${data.sheet.ppu})`;
  if (data.portrait) {
    els.heroPortrait.src = `${base}/${data.portrait}`;
    els.heroPortrait.hidden = false;
  } else {
    els.heroPortrait.hidden = true;
  }

  // Populate weapons dropdown
  els.weaponSelect.replaceChildren();
  const noneOpt = document.createElement("option");
  noneOpt.value = "";
  noneOpt.textContent = "None (Body Only)";
  els.weaponSelect.append(noneOpt);
  for (const w of data.weapons || []) {
    const opt = document.createElement("option");
    opt.value = w.id;
    opt.textContent = `${w.id} (${w.animationCount} clips)`;
    els.weaponSelect.append(opt);
  }
  state.selectedWeaponId = data.defaultWeapon || "";
  els.weaponSelect.value = state.selectedWeaponId;

  // Choose initial action (prefer walk or idle)
  const actions = data.actions || [];
  const preferred = ["idle", "walk", "wait", "attack"].find((a) => actions.includes(a)) || actions[0] || "";
  state.dir = "RF";
  setAction(preferred);
  window.__CHAR_VIEWER__ = state;
}

async function extractCharacterOnDemand(slug) {
  els.extractModalSlug.textContent = slug;
  els.extractLog.replaceChildren();
  els.extractModalStatus.textContent = "Running…";
  els.extractClose.disabled = true;
  els.extractModal.hidden = false;

  const logLine = (txt, isErr = false) => {
    const d = document.createElement("div");
    if (isErr) d.className = "log-error";
    d.textContent = txt;
    els.extractLog.append(d);
    els.extractLog.scrollTop = els.extractLog.scrollHeight;
  };

  try {
    const res = await fetch(`/api/extract-character?slug=${encodeURIComponent(slug)}`, { method: "POST" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const blocks = buf.split("\n\n");
      buf = blocks.pop();
      for (const blk of blocks) {
        let ev = "log", dat = "";
        for (const ln of blk.split("\n")) {
          if (ln.startsWith("event: ")) ev = ln.slice(7).trim();
          else if (ln.startsWith("data: ")) {
            try { dat = JSON.parse(ln.slice(6)); } catch { dat = ln.slice(6); }
          }
        }
        if (ev === "log") logLine(dat);
        else if (ev === "error") {
          logLine(dat, true);
          els.extractModalStatus.textContent = "Failed";
          els.extractClose.disabled = false;
        } else if (ev === "done") {
          els.extractModalStatus.textContent = "Done ✓";
          els.extractClose.disabled = false;
          await loadRoster();
          await selectCharacter(slug);
        }
      }
    }
  } catch (err) {
    logLine(String(err), true);
    els.extractModalStatus.textContent = "Failed";
    els.extractClose.disabled = false;
  }
}

async function loadRoster() {
  const res = await fetch("/api/characters", { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  state.index = await res.json();
  renderRoster();
}

// Event wiring
els.searchInput.addEventListener("input", () => { state.search = els.searchInput.value; renderRoster(); });
els.categoryFilters.addEventListener("click", (e) => {
  const btn = e.target.closest(".pill");
  if (!btn) return;
  state.category = btn.dataset.cat;
  for (const p of els.categoryFilters.querySelectorAll(".pill")) p.classList.toggle("is-active", p === btn);
  renderRoster();
});
for (const btn of document.querySelectorAll(".dir-btn")) {
  btn.addEventListener("click", () => {
    state.dir = btn.dataset.dir;
    updateDirectionButtons();
  });
}
els.zoomRange.addEventListener("input", () => {
  state.zoom = Number(els.zoomRange.value);
  els.zoomLabel.textContent = `${state.zoom}×`;
});
els.bgSelect.addEventListener("change", () => {
  els.canvasWrap.classList.remove("bg-parchment", "bg-checker");
  if (els.bgSelect.value === "parchment") els.canvasWrap.classList.add("bg-parchment");
  else if (els.bgSelect.value === "checker") els.canvasWrap.classList.add("bg-checker");
});
els.weaponSelect.addEventListener("change", () => { state.selectedWeaponId = els.weaponSelect.value; });
els.actionFilter.addEventListener("input", renderActionControls);
els.loopCheck.addEventListener("change", () => { state.loop = els.loopCheck.checked; });
els.speedSelect.addEventListener("change", () => { state.speed = Number(els.speedSelect.value); });
els.btnPlay.addEventListener("click", () => {
  state.playing = !state.playing;
  els.btnPlay.textContent = state.playing ? "⏸ Pause" : "▶ Play";
});
els.btnPrev.addEventListener("click", () => {
  const clip = getActiveClip();
  if (!clip) return;
  state.playing = false;
  els.btnPlay.textContent = "▶ Play";
  const { index } = frameAtTime(clip, state.time);
  const next = (index - 1 + clip.frames.length) % clip.frames.length;
  state.time = clip.frames[next].t;
});
els.btnNext.addEventListener("click", () => {
  const clip = getActiveClip();
  if (!clip) return;
  state.playing = false;
  els.btnPlay.textContent = "▶ Play";
  const { index } = frameAtTime(clip, state.time);
  const next = (index + 1) % clip.frames.length;
  state.time = clip.frames[next].t;
});
els.timeline.addEventListener("input", () => {
  const clip = getActiveClip();
  if (!clip) return;
  state.playing = false;
  els.btnPlay.textContent = "▶ Play";
  state.time = (Number(els.timeline.value) / 1000) * clip.duration;
});
els.extractClose.addEventListener("click", () => { els.extractModal.hidden = true; });

window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
  if (e.code === "Space") { e.preventDefault(); els.btnPlay.click(); }
  else if (e.key === ",") { e.preventDefault(); els.btnPrev.click(); }
  else if (e.key === ".") { e.preventDefault(); els.btnNext.click(); }
  else if (e.key.toLowerCase() === "q" || e.key.toLowerCase() === "e") {
    const order = ["RF", "RB", "LB", "LF"];
    const idx = order.indexOf(state.dir);
    state.dir = order[(idx + (e.key.toLowerCase() === "e" ? 1 : 3)) % 4];
    updateDirectionButtons();
  }
});

// Boot
(async () => {
  await loadRoster();
  const extracted = (state.index?.characters || []).filter((c) => c.isExtracted);
  const initial = extracted.find((c) => c.slug === state.activeSlug)?.slug || extracted[0]?.slug;
  if (initial) await selectCharacter(initial);
  window.requestAnimationFrame(tick);
})();
