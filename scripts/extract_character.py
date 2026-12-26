#!/usr/bin/env python3
"""Extract Sword of Convallaria pixel-art characters, palettes, weapons, portraits, and animations.

Reads game bundles read-only from the Steam installation and exports web-ready assets into:
  extracted/characters/<slug>/
    character.json
    sheet.png
    weapon_<name>.png   (optional, per weapon overlay)
    portrait.png        (optional, official character head/face icon)
  extracted/characters/index.json

Usage:
  python scripts/extract_character.py --list --category hero
  python scripts/extract_character.py --slug hcrimsonlavierfset01
  python scripts/extract_character.py --curated
"""
from __future__ import annotations

import argparse
import bisect
import json
import math
import re
import struct
import zlib
from pathlib import Path
from typing import Any

from PIL import Image
import UnityPy

from inventory_game import ASSETS_ROOT, GAME_ROOT, classify_unit, humanize_unit_slug

OUT_ROOT = Path("extracted/characters")

CRC_FLIP_X = zlib.crc32(b"m_FlipX") & 0xFFFFFFFF  # 555744692
CRC_FLIP_Y = zlib.crc32(b"m_FlipY") & 0xFFFFFFFF  # 1444465954
CRC_WEAPONPOINT = zlib.crc32(b"mainhand_offset/weaponpoint") & 0xFFFFFFFF  # 1518061626
CRC_WEAPONPOINT_SHORT = zlib.crc32(b"weaponpoint") & 0xFFFFFFFF
CRC_OFFHANDPOINT = zlib.crc32(b"offhand_offset/offhandpoint") & 0xFFFFFFFF  # 3460788724

LOOP_ACTIONS = {
    "idle", "walk", "run", "move", "wait", "waitclose", "waitup", "waitdown",
    "waitleft", "waitright", "crouch", "charge", "guard", "stand", "float",
    "dizzy", "sleep", "sit", "fly",
}

WEAPON_PRIORITY_KEYWORDS = (
    "sword", "spear", "lance", "flag", "halberd", "axe", "bow", "crossbow",
    "staff", "wand", "dagger", "knife", "shield", "bag", "book", "gun",
    "hammer", "mace", "scythe", "claw", "fan", "harp", "lute", "lantern",
)

CURATED_SLUGS = [
    "hplayerlittlewitchfset01",      # Beryl (Sword of Convallaria)
    "hknightspaladinfset01",         # Gloria (The Union)
    "hcrimsonlavierfset01",          # Rawiyah (Sword of Convallaria)
    "hplayermercenarygirlfset01",    # Maitha (Sword of Convallaria)
    "hcrimsonsophiafset01",          # Safiyyah (Hanged Men / Iria)
    "hirialadymunafset01",           # Inanna (Iria)
    "hpapalsamanthafset01",          # Samantha (Papal States)
    "hcrimsonhousemaidkillerfset01", # Col (Papal States)
    "hvilderwitchfset01",            # Momo (Vlder)
    "uwhgmset01",                    # Geralt (Collab)
]

_ASSET_BUNDLE_CACHE: dict[str, str] | None = None
_ASSET_DEP_CACHE: dict[str, list[str]] | None = None


def load_asset_bundle_map() -> dict[str, str]:
    global _ASSET_BUNDLE_CACHE
    if _ASSET_BUNDLE_CACHE is None:
        env = UnityPy.load(str(ASSETS_ROOT / "asset_bundle.unity3d"))
        _ASSET_BUNDLE_CACHE = json.loads(
            next(o.read().m_Script for o in env.objects if o.type.name == "TextAsset")
        )
    return _ASSET_BUNDLE_CACHE


def load_asset_dep_map() -> dict[str, list[str]]:
    global _ASSET_DEP_CACHE
    if _ASSET_DEP_CACHE is None:
        env = UnityPy.load(str(ASSETS_ROOT / "asset_dep.unity3d"))
        _ASSET_DEP_CACHE = json.loads(
            next(o.read().m_Script for o in env.objects if o.type.name == "TextAsset")
        )
    return _ASSET_DEP_CACHE


def apply_palette(index_img: Image.Image, pal_img: Image.Image) -> Image.Image:
    """Decode Alpha8 indexed sprite sheet using 16xN RGBA32 palette texture."""
    pal_rgba = pal_img.convert("RGBA")
    pal_pixels = list(pal_rgba.get_flattened_data())
    idx_alpha = list(index_img.convert("RGBA").getchannel("A").get_flattened_data())
    n_pal = len(pal_pixels)
    out = bytearray(len(idx_alpha) * 4)
    for i, idx in enumerate(idx_alpha):
        if idx == 0:
            continue
        c = pal_pixels[idx] if idx < n_pal else (255, 0, 255, 255)
        o = i * 4
        out[o] = c[0]
        out[o + 1] = c[1]
        out[o + 2] = c[2]
        out[o + 3] = c[3]
    return Image.frombytes("RGBA", index_img.size, bytes(out))


def _parse_streamed_clip(streamed_clip: Any) -> dict[int, tuple[list[float], list[tuple[float, float, float, float]]]]:
    words = list(getattr(streamed_clip, "data", []) or [])
    curves_times: dict[int, list[float]] = {}
    curves_coeffs: dict[int, list[tuple[float, float, float, float]]] = {}
    idx = 0
    total = len(words)
    while idx + 2 <= total:
        t = struct.unpack("<f", struct.pack("<I", words[idx] & 0xFFFFFFFF))[0]
        count = words[idx + 1]
        idx += 2
        is_sentinel = math.isnan(t) or math.isinf(t) or t > 1e10
        eff_t = 0.0 if t < -1e10 else t
        for _ in range(count):
            if idx + 5 > total:
                break
            cidx = words[idx]
            if not is_sentinel:
                c0, c1, c2, c3 = struct.unpack(
                    "<4f",
                    struct.pack(
                        "<4I",
                        words[idx + 1] & 0xFFFFFFFF,
                        words[idx + 2] & 0xFFFFFFFF,
                        words[idx + 3] & 0xFFFFFFFF,
                        words[idx + 4] & 0xFFFFFFFF,
                    ),
                )
                times_list = curves_times.setdefault(cidx, [])
                coeffs_list = curves_coeffs.setdefault(cidx, [])
                # Avoid duplicate t=0.0 from sentinel (-3.4e38) followed immediately by t=0.0
                if times_list and abs(times_list[-1] - eff_t) < 1e-6:
                    coeffs_list[-1] = (c0, c1, c2, c3)
                else:
                    times_list.append(eff_t)
                    coeffs_list.append((c0, c1, c2, c3))
            idx += 5
    return {cidx: (curves_times[cidx], curves_coeffs[cidx]) for cidx in curves_times}


def _eval_streamed(curve_data: tuple[list[float], list[tuple[float, float, float, float]]], t: float) -> float:
    times, coeffs = curve_data
    pos = bisect.bisect_right(times, t) - 1
    if pos < 0:
        return coeffs[0][3]
    t0 = times[pos]
    c0, c1, c2, c3 = coeffs[pos]
    dt = t - t0
    return ((c0 * dt + c1) * dt + c2) * dt + c3


def _eval_dense(
    sample_array: list[float],
    frame_count: int,
    curve_count: int,
    begin_time: float,
    sample_rate: float,
    local_curve: int,
    t: float,
) -> float:
    if frame_count <= 0 or curve_count <= 0:
        return 0.0
    if frame_count == 1 or sample_rate <= 0:
        return float(sample_array[local_curve])
    f = (t - begin_time) * sample_rate
    if f <= 0.0:
        return float(sample_array[local_curve])
    if f >= frame_count - 1:
        return float(sample_array[(frame_count - 1) * curve_count + local_curve])
    i0 = int(f)
    frac = f - i0
    v0 = float(sample_array[i0 * curve_count + local_curve])
    v1 = float(sample_array[(i0 + 1) * curve_count + local_curve])
    return v0 + (v1 - v0) * frac


def _binding_dim(gb: Any) -> int:
    if getattr(gb, "typeID", 0) == 4:
        attr = getattr(gb, "attribute", 0)
        if attr in (1, 3, 4):
            return 3
        if attr == 2:
            return 4
    return 1


def parse_clip_action_dir(clip_name: str, prefix: str) -> tuple[str, str]:
    tail = clip_name[len(prefix) + 1:] if clip_name.lower().startswith(prefix.lower() + "_") else clip_name
    m = re.match(r"^(.*)_(RF|LF|RB|LB)$", tail, flags=re.IGNORECASE)
    if m:
        return m.group(1), m.group(2).upper()
    return tail, ""


def decode_sprite_clip(
    clip: Any,
    prefix: str,
    collected_sprites: dict[str, Any],
) -> dict[str, Any] | None:
    """Decode a Sword of Convallaria SpriteRenderer AnimationClip into timed keyframes."""
    clip_name = (getattr(clip, "m_Name", "") or "").strip()
    mc = getattr(clip, "m_MuscleClip", None)
    if mc is None:
        return None
    duration = float(getattr(mc, "m_StopTime", 0.0) or 0.0)
    if duration < 0 or math.isnan(duration) or math.isinf(duration):
        return None
    sample_rate = float(getattr(clip, "m_SampleRate", 30.0) or 30.0)

    clip_ptr = getattr(mc, "m_Clip", None)
    cdata = getattr(clip_ptr, "data", clip_ptr) if clip_ptr is not None else None
    binding = getattr(clip, "m_ClipBindingConstant", None)
    if cdata is None or binding is None:
        return None

    gbs = list(getattr(binding, "genericBindings", []) or [])
    pptr_map = list(getattr(binding, "pptrCurveMapping", []) or [])
    if not gbs:
        return None

    sc = getattr(cdata, "m_StreamedClip", None)
    dc = getattr(cdata, "m_DenseClip", None)
    cc = getattr(cdata, "m_ConstantClip", None)

    streamed_count = int(getattr(sc, "curveCount", 0) or 0) if sc is not None else 0
    dense_count = int(getattr(dc, "m_CurveCount", 0) or 0) if dc is not None else 0
    dense_frames = int(getattr(dc, "m_FrameCount", 0) or 0) if dc is not None else 0
    dense_sr = float(getattr(dc, "m_SampleRate", 30.0) or 30.0) if dc is not None else 30.0
    dense_begin = float(getattr(dc, "m_BeginTime", 0.0) or 0.0) if dc is not None else 0.0
    dense_samples = list(getattr(dc, "m_SampleArray", []) or []) if dc is not None else []
    const_data = list(getattr(cc, "data", []) or []) if cc is not None else []
    streamed_curves = _parse_streamed_clip(sc) if sc is not None and streamed_count > 0 else {}

    def eval_curve(cidx: int, t: float) -> float:
        if cidx < streamed_count:
            cd = streamed_curves.get(cidx)
            return _eval_streamed(cd, t) if cd is not None else 0.0
        if cidx < streamed_count + dense_count:
            return _eval_dense(dense_samples, dense_frames, dense_count, dense_begin, dense_sr, cidx - streamed_count, t)
        const_idx = cidx - streamed_count - dense_count
        if 0 <= const_idx < len(const_data):
            return float(const_data[const_idx])
        return 0.0

    # Resolve PPtr sprites
    resolved_sprites: list[str | None] = []
    for p in pptr_map:
        sp_name = None
        if getattr(p, "m_PathID", 0):
            try:
                sp = p.read()
                sp_name = getattr(sp, "m_Name", "") or ""
                if sp_name and sp_name not in collected_sprites:
                    collected_sprites[sp_name] = sp
            except Exception:
                pass
        resolved_sprites.append(sp_name)

    # Locate relevant curve indices
    sprite_curve_idx: int | None = None
    flipx_curve_idx: int | None = None
    root_pos_idx: int | None = None
    weapon_pos_idx: int | None = None

    cptr = 0
    for gb in gbs:
        dim = _binding_dim(gb)
        base = cptr
        cptr += dim
        path_crc = int(getattr(gb, "path", 0) or 0) & 0xFFFFFFFF
        type_id = int(getattr(gb, "typeID", 0) or 0)
        attr = int(getattr(gb, "attribute", 0) or 0) & 0xFFFFFFFF
        is_pptr = bool(getattr(gb, "isPPtrCurve", 0))

        if type_id == 212 and is_pptr and path_crc == 0 and sprite_curve_idx is None:
            sprite_curve_idx = base
        elif type_id == 212 and not is_pptr and attr == CRC_FLIP_X and path_crc == 0:
            flipx_curve_idx = base
        elif type_id == 4 and attr == 1 and path_crc == 0 and root_pos_idx is None:
            root_pos_idx = base
        elif type_id == 4 and attr == 1 and path_crc in (CRC_WEAPONPOINT, CRC_WEAPONPOINT_SHORT) and weapon_pos_idx is None:
            weapon_pos_idx = base

    if sprite_curve_idx is None and not resolved_sprites:
        return None

    # Gather all event timestamps where sprite or offset changes
    event_times: set[float] = {0.0}
    for cidx in (sprite_curve_idx, flipx_curve_idx):
        if cidx is not None and cidx in streamed_curves:
            for t in streamed_curves[cidx][0]:
                if 0.0 <= t <= duration + 1e-4:
                    event_times.add(round(t, 5))
    for base_idx in (root_pos_idx, weapon_pos_idx):
        if base_idx is not None:
            for k in range(3):
                ci = base_idx + k
                if ci in streamed_curves:
                    for t in streamed_curves[ci][0]:
                        if 0.0 <= t <= duration + 1e-4:
                            event_times.add(round(t, 5))
    # If dense clip drives sprite/position, sample at clip sample rate
    if (sprite_curve_idx is not None and streamed_count <= sprite_curve_idx < streamed_count + dense_count) or (
        root_pos_idx is not None and streamed_count <= root_pos_idx < streamed_count + dense_count
    ):
        steps = max(2, int(round(duration * min(sample_rate, 30.0))) + 1)
        for i in range(steps):
            event_times.add(round(duration * i / max(1, steps - 1), 5))

    sorted_times = sorted(event_times)
    frames: list[dict[str, Any]] = []
    for t in sorted_times:
        sp_name = None
        if sprite_curve_idx is not None:
            raw_idx = int(round(eval_curve(sprite_curve_idx, t)))
            if 0 <= raw_idx < len(resolved_sprites):
                sp_name = resolved_sprites[raw_idx]
        elif resolved_sprites:
            sp_name = resolved_sprites[0]

        flip_x = bool(eval_curve(flipx_curve_idx, t) >= 0.5) if flipx_curve_idx is not None else False
        offset = [0.0, 0.0, 0.0]
        if root_pos_idx is not None:
            offset = [round(eval_curve(root_pos_idx + k, t), 4) for k in range(3)]
        weapon_offset = [0.0, 0.0, -0.01]
        if weapon_pos_idx is not None:
            weapon_offset = [round(eval_curve(weapon_pos_idx + k, t), 4) for k in range(3)]

        frame: dict[str, Any] = {
            "t": round(t, 4),
            "sprite": sp_name,
        }
        if flip_x:
            frame["flipX"] = True
        if any(abs(v) > 1e-4 for v in offset):
            frame["offset"] = offset
        if any(abs(a - b) > 1e-4 for a, b in zip(weapon_offset, (0.0, 0.0, -0.01))):
            frame["weaponOffset"] = weapon_offset
        frames.append(frame)

    # Filter out frames that have no sprite at all unless the clip genuinely hides it
    if not any(f.get("sprite") for f in frames):
        return None

    action, direction = parse_clip_action_dir(clip_name, prefix)
    base_flip = any(f.get("flipX") for f in frames)
    return {
        "name": clip_name,
        "action": action,
        "dir": direction,
        "duration": round(max(duration, 0.0333), 4),
        "sampleRate": sample_rate,
        "flipX": base_flip,
        "loop": action.lower() in LOOP_ACTIONS or action.lower().startswith(("idle", "walk", "run", "move", "wait")),
        "frames": frames,
    }


def extract_sprite_records(sprites: dict[str, Any], sheet_height: int) -> dict[str, dict[str, Any]]:
    records: dict[str, dict[str, Any]] = {}
    for name, sp in sorted(sprites.items()):
        r = sp.m_Rect
        w = int(round(float(r.width)))
        h = int(round(float(r.height)))
        if w <= 0 or h <= 0:
            continue
        x = int(round(float(r.x)))
        # Convert Unity bottom-up rect Y to top-down PNG/Canvas Y
        y = int(round(sheet_height - (float(r.y) + float(r.height))))
        records[name] = {
            "x": max(0, x),
            "y": max(0, y),
            "w": w,
            "h": h,
            "pivotX": round(float(sp.m_Pivot.x), 4),
            "pivotY": round(float(sp.m_Pivot.y), 4),
            "ppu": round(float(getattr(sp, "m_PixelsToUnits", 43.0) or 43.0), 3),
        }
    return records


def find_sheet_and_palette(env: Any, prefix: str, collected_sprites: dict[str, Any]) -> tuple[Image.Image | None, Image.Image | None, Image.Image | None]:
    """Resolve main Texture2D, optional Palette Texture2D, and optional Normal map for a unit/weapon prefix."""
    low_pref = prefix.lower()
    main_tex_obj = None
    pal_tex_obj = None
    norm_tex_obj = None

    # 1. Prefer exact <prefix>_palette Material
    for obj in env.objects:
        if obj.type.name != "Material":
            continue
        try:
            d = obj.read()
        except Exception:
            continue
        mname = (getattr(d, "m_Name", "") or "").lower()
        if mname in (f"{low_pref}_palette", low_pref):
            for slot, tenv in d.m_SavedProperties.m_TexEnvs:
                if not tenv.m_Texture.m_PathID:
                    continue
                try:
                    td = tenv.m_Texture.read()
                except Exception:
                    continue
                if slot == "_MainTex" and main_tex_obj is None:
                    main_tex_obj = td
                elif slot == "_PaletteTex" and pal_tex_obj is None:
                    pal_tex_obj = td
                elif slot == "_BumpMap" and norm_tex_obj is None:
                    norm_tex_obj = td
            if main_tex_obj is not None:
                break

    # 2. Fallback: take texture directly from any collected Sprite's m_RD.texture
    if main_tex_obj is None:
        for sp in collected_sprites.values():
            rd = getattr(sp, "m_RD", None)
            tp = getattr(rd, "texture", None) if rd else None
            if tp and tp.m_PathID:
                try:
                    main_tex_obj = tp.read()
                    break
                except Exception:
                    pass

    # 3. Fallback: search Texture2D by exact name
    if main_tex_obj is None or pal_tex_obj is None:
        for obj in env.objects:
            if obj.type.name != "Texture2D":
                continue
            try:
                td = obj.read()
            except Exception:
                continue
            tn = (getattr(td, "m_Name", "") or "").lower()
            if tn == low_pref and main_tex_obj is None:
                main_tex_obj = td
            elif tn == f"{low_pref}_palette" and pal_tex_obj is None:
                pal_tex_obj = td
            elif tn == f"{low_pref}_n" and norm_tex_obj is None:
                norm_tex_obj = td

    if main_tex_obj is None:
        return None, None, None

    raw_img = main_tex_obj.image
    if raw_img is None:
        return None, None, None

    if pal_tex_obj is not None and pal_tex_obj.image is not None and int(main_tex_obj.m_TextureFormat) == 1:
        sheet_img = apply_palette(raw_img, pal_tex_obj.image)
    else:
        sheet_img = raw_img.convert("RGBA")

    norm_img = norm_tex_obj.image.convert("RGBA") if (norm_tex_obj is not None and norm_tex_obj.image is not None) else None
    pal_img = pal_tex_obj.image.convert("RGBA") if (pal_tex_obj is not None and pal_tex_obj.image is not None) else None
    return sheet_img, pal_img, norm_img


def extract_portrait(slug: str, ab_map: dict[str, str], out_dir: Path) -> str | None:
    low = slug.lower()
    candidates = [
        f"icon/character_head/character_head_{low}",
        f"icon/face/face_{low}",
        f"icon/character/character_{low}",
    ]
    for key in candidates:
        bundle_rel = ab_map.get(key)
        if not bundle_rel:
            continue
        bpath = ASSETS_ROOT / f"{bundle_rel}.unity3d"
        if not bpath.exists():
            continue
        target_name = key.split("/")[-1].lower()
        try:
            env = UnityPy.load(str(bpath))
            for obj in env.objects:
                if obj.type.name in ("Sprite", "Texture2D"):
                    d = obj.read()
                    if (getattr(d, "m_Name", "") or "").lower() == target_name:
                        img = d.image
                        if img is not None:
                            out_path = out_dir / "portrait.png"
                            img.convert("RGBA").save(str(out_path))
                            return "portrait.png"
        except Exception:
            continue
    return None


def pick_default_weapon(weapons: list[dict[str, Any]]) -> str | None:
    if not weapons:
        return None
    def score(w: dict[str, Any]) -> tuple[int, int]:
        low = w["suffix"].lower()
        prio = 0
        for idx, kw in enumerate(WEAPON_PRIORITY_KEYWORDS):
            if kw in low:
                prio = 100 - idx
                break
        # Prefer weapons with walk/idle animations
        has_walk = any(a.get("action", "").lower() in ("walk", "idle") for a in w["animations"].values())
        return (prio + (50 if has_walk else 0), len(w["animations"]))
    best = max(weapons, key=score)
    return best["id"]


def load_bundle_with_deps(bundle_key: str, dep_map: dict[str, list[str]]) -> tuple[Any, set[str]]:
    bpath = ASSETS_ROOT / f"{bundle_key}.unity3d"
    main_names = {a.name for a in UnityPy.load(str(bpath)).assets}
    paths = [bpath]
    seen = {bpath}
    for dep in dep_map.get(bundle_key, []):
        dp = ASSETS_ROOT / f"{dep}.unity3d"
        if dp.exists() and dp not in seen:
            seen.add(dp)
            paths.append(dp)
    env = UnityPy.load(*[str(p) for p in paths])
    return env, main_names


def extract_weapon_overlay(
    slug: str,
    weapon_name: str,
    weapon_bundle: str,
    dep_map: dict[str, list[str]],
    out_dir: Path,
) -> dict[str, Any] | None:
    env, main_names = load_bundle_with_deps(weapon_bundle, dep_map)
    low_w = weapon_name.lower()
    collected_sprites: dict[str, Any] = {}
    animations: dict[str, dict[str, Any]] = {}

    for obj in env.objects:
        if obj.assets_file.name not in main_names:
            continue
        if obj.type.name == "AnimationClip":
            try:
                clip = obj.read()
            except Exception:
                continue
            cname = getattr(clip, "m_Name", "") or ""
            if not cname.lower().startswith(low_w + "_"):
                continue
            decoded = decode_sprite_clip(clip, weapon_name, collected_sprites)
            if decoded:
                # Key by normalized action_dir so body clip "walk_RF" matches weapon clip "walk_RF"
                key = f"{decoded['action']}_{decoded['dir']}" if decoded["dir"] else decoded["action"]
                animations[key] = decoded

    if not animations:
        return None

    sheet_img, _, _ = find_sheet_and_palette(env, weapon_name, collected_sprites)
    if sheet_img is None:
        return None

    suffix = weapon_name[len(slug):] if weapon_name.lower().startswith(slug.lower()) else weapon_name
    safe_suffix = re.sub(r"[^A-Za-z0-9_-]+", "_", suffix).strip("_") or "weapon"
    sheet_filename = f"weapon_{safe_suffix}.png"
    sheet_img.save(str(out_dir / sheet_filename))
    sprite_records = extract_sprite_records(collected_sprites, sheet_img.height)

    return {
        "id": safe_suffix,
        "name": weapon_name,
        "suffix": suffix,
        "bundle": f"{weapon_bundle}.unity3d",
        "sheet": {
            "path": sheet_filename,
            "width": sheet_img.width,
            "height": sheet_img.height,
        },
        "spriteCount": len(sprite_records),
        "animationCount": len(animations),
        "sprites": sprite_records,
        "animations": animations,
    }


def extract_character(slug: str, out_root: Path = OUT_ROOT, include_weapons: bool = True) -> dict[str, Any]:
    ab_map = load_asset_bundle_map()
    dep_map = load_asset_dep_map()

    low_slug = slug.lower()
    unit_key = f"battle/unit/{low_slug}"
    if unit_key not in ab_map:
        raise ValueError(f"Unknown character slug: {slug}")
    bundle_key = ab_map[unit_key]

    env, main_names = load_bundle_with_deps(bundle_key, dep_map)
    collected_sprites: dict[str, Any] = {}
    animations: dict[str, dict[str, Any]] = {}

    # Detect actual case-preserved clip prefix (some units use slightly different prefix in clips)
    clip_objs = []
    for obj in env.objects:
        if obj.assets_file.name not in main_names or obj.type.name != "AnimationClip":
            continue
        try:
            clip = obj.read()
        except Exception:
            continue
        cname = getattr(clip, "m_Name", "") or ""
        if cname.lower().startswith(low_slug + "_"):
            clip_objs.append(clip)

    # Fallback: resolve clips through AnimatorController named <slug>
    if not clip_objs:
        for obj in env.objects:
            if obj.assets_file.name not in main_names or obj.type.name != "AnimatorController":
                continue
            try:
                ac = obj.read()
            except Exception:
                continue
            if (getattr(ac, "m_Name", "") or "").lower() == low_slug:
                for cref in getattr(ac, "m_AnimationClips", []) or []:
                    try:
                        clip_objs.append(cref.read())
                    except Exception:
                        continue
                break

    actual_prefix = slug
    if clip_objs:
        first_name = getattr(clip_objs[0], "m_Name", "") or ""
        if "_" in first_name:
            actual_prefix = first_name.split("_", 1)[0]

    for clip in clip_objs:
        decoded = decode_sprite_clip(clip, actual_prefix, collected_sprites)
        if decoded:
            key = f"{decoded['action']}_{decoded['dir']}" if decoded["dir"] else decoded["action"]
            animations[key] = decoded

    # Also grab any sprites matching prefix if animations didn't reference all of them
    if not collected_sprites:
        for obj in env.objects:
            if obj.type.name == "Sprite":
                try:
                    sp = obj.read()
                    if (getattr(sp, "m_Name", "") or "").lower().startswith(actual_prefix.lower()):
                        collected_sprites[sp.m_Name] = sp
                except Exception:
                    continue

    sheet_img, pal_img, norm_img = find_sheet_and_palette(env, actual_prefix, collected_sprites)
    if sheet_img is None:
        raise RuntimeError(f"Could not find sprite sheet texture for {slug} (prefix={actual_prefix})")

    out_dir = out_root / low_slug
    out_dir.mkdir(parents=True, exist_ok=True)

    sheet_img.save(str(out_dir / "sheet.png"))
    if norm_img is not None:
        norm_img.save(str(out_dir / "normal.png"))
    if pal_img is not None:
        pal_img.save(str(out_dir / "palette.png"))

    portrait_path = extract_portrait(low_slug, ab_map, out_dir)
    sprite_records = extract_sprite_records(collected_sprites, sheet_img.height)
    ppu = next((s["ppu"] for s in sprite_records.values()), 43.0)

    # Extract matching weapon overlays
    weapons: list[dict[str, Any]] = []
    if include_weapons:
        matching_weapons = sorted(
            (k.split("/", 2)[2], v)
            for k, v in ab_map.items()
            if k.startswith(f"battle/weapon/{low_slug}") and len(k.split("/", 2)[2]) > len(low_slug)
        )
        for wname, wbundle in matching_weapons:
            try:
                wdata = extract_weapon_overlay(low_slug, wname, wbundle, dep_map, out_dir)
                if wdata:
                    weapons.append(wdata)
            except Exception:
                continue

    display_name, faction = humanize_unit_slug(low_slug)
    category = classify_unit(low_slug)
    default_weapon = pick_default_weapon(weapons)

    # Organize action list
    actions = sorted({a["action"] for a in animations.values()})
    directions = sorted({a["dir"] for a in animations.values() if a["dir"]})

    payload = {
        "schemaVersion": 1,
        "slug": low_slug,
        "prefix": actual_prefix,
        "displayName": display_name,
        "faction": faction,
        "category": category,
        "bundle": f"{bundle_key}.unity3d",
        "portrait": portrait_path,
        "sheet": {
            "path": "sheet.png",
            "width": sheet_img.width,
            "height": sheet_img.height,
            "ppu": ppu,
            "hasPalette": pal_img is not None,
            "hasNormalMap": norm_img is not None,
        },
        "stats": {
            "spriteCount": len(sprite_records),
            "animationCount": len(animations),
            "actionCount": len(actions),
            "weaponCount": len(weapons),
        },
        "actions": actions,
        "directions": directions,
        "defaultWeapon": default_weapon,
        "sprites": sprite_records,
        "animations": animations,
        "weapons": weapons,
    }

    (out_dir / "character.json").write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return payload


def build_character_index(out_root: Path = OUT_ROOT) -> dict[str, Any]:
    ab_map = load_asset_bundle_map()
    units = []
    extracted_count = 0
    for key, bundle in sorted(ab_map.items()):
        if not key.startswith("battle/unit/"):
            continue
        slug = key.split("/", 2)[2].lower()
        display_name, faction = humanize_unit_slug(slug)
        category = classify_unit(slug)
        char_json = out_root / slug / "character.json"
        is_extracted = char_json.exists()
        meta: dict[str, Any] = {}
        if is_extracted:
            extracted_count += 1
            try:
                data = json.loads(char_json.read_text(encoding="utf-8"))
                meta = {
                    "animationCount": data.get("stats", {}).get("animationCount", 0),
                    "spriteCount": data.get("stats", {}).get("spriteCount", 0),
                    "weaponCount": data.get("stats", {}).get("weaponCount", 0),
                    "portrait": data.get("portrait"),
                    "actions": data.get("actions", []),
                }
            except Exception:
                pass
        units.append({
            "slug": slug,
            "displayName": display_name,
            "faction": faction,
            "category": category,
            "bundle": f"{bundle}.unity3d",
            "isExtracted": is_extracted,
            "isCurated": slug in CURATED_SLUGS,
            **meta,
        })

    # Sort extracted & curated heroes first, then heroes, then rest
    cat_order = {"hero": 0, "boss": 1, "unit": 2, "monster": 3, "npc": 4, "animal": 5, "prop": 6}
    units.sort(key=lambda u: (0 if u["isExtracted"] else 1, 0 if u["isCurated"] else 1, cat_order.get(u["category"], 9), u["displayName"].lower()))

    index_payload = {
        "schemaVersion": 1,
        "characterCount": len(units),
        "extractedCount": extracted_count,
        "characters": units,
    }
    out_root.mkdir(parents=True, exist_ok=True)
    (out_root / "index.json").write_text(json.dumps(index_payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return index_payload


def main() -> int:
    parser = argparse.ArgumentParser(description="Extract Sword of Convallaria characters, sprites, weapons, and animations.")
    parser.add_argument("--slug", help="Extract a single character slug (e.g. hcrimsonlavierfset01).")
    parser.add_argument("--curated", action="store_true", help="Extract the curated showcase roster of 10 iconic heroes.")
    parser.add_argument("--list", action="store_true", help="List available character slugs.")
    parser.add_argument("--category", help="Filter --list by category (hero, boss, unit, monster, npc, animal, prop).")
    parser.add_argument("--search", help="Filter --list by substring.")
    parser.add_argument("--no-weapons", action="store_true", help="Skip extracting matching weapon overlays.")
    parser.add_argument("--out-root", type=Path, default=OUT_ROOT)
    args = parser.parse_args()

    if args.list:
        ab_map = load_asset_bundle_map()
        rows = []
        for k, b in sorted(ab_map.items()):
            if not k.startswith("battle/unit/"):
                continue
            slug = k.split("/", 2)[2].lower()
            cat = classify_unit(slug)
            name, faction = humanize_unit_slug(slug)
            if args.category and cat != args.category:
                continue
            if args.search and args.search.lower() not in f"{slug} {name} {faction}".lower():
                continue
            rows.append((slug, name, faction, cat, b))
        for slug, name, faction, cat, b in rows:
            print(f"{slug:36s} | {name:26s} | {cat:8s} | {faction:20s} | {b}")
        print(f"Total: {len(rows)}")
        return 0

    targets: list[str] = []
    if args.curated:
        targets.extend(CURATED_SLUGS)
    if args.slug:
        targets.append(args.slug.lower())

    if not targets:
        idx = build_character_index(args.out_root)
        print(f"Updated {args.out_root / 'index.json'} ({idx['extractedCount']} / {idx['characterCount']} extracted)")
        return 0

    for slug in targets:
        try:
            res = extract_character(slug, out_root=args.out_root, include_weapons=not args.no_weapons)
            s = res["stats"]
            print(
                f"Extracted {slug} ({res['displayName']}): "
                f"{s['animationCount']} clips ({s['actionCount']} actions), "
                f"{s['spriteCount']} sprites, {s['weaponCount']} weapons, "
                f"sheet={res['sheet']['width']}x{res['sheet']['height']}, "
                f"portrait={res['portrait'] or 'none'}"
            )
        except Exception as exc:
            print(f"FAILED {slug}: {exc}")

    idx = build_character_index(args.out_root)
    print(f"Updated {args.out_root / 'index.json'} ({idx['extractedCount']} / {idx['characterCount']} extracted)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
