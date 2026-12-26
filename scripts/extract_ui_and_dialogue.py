#!/usr/bin/env python3
"""Extract real Sword of Convallaria UI art, expressive face portraits, and English dialogue text.

Reads the local Steam installation read-only and outputs:
  extracted/ui/sprites/*.png       (real dialogue frames, speech bubbles, choice buttons, icons)
  extracted/ui/faces/<slug>/*.png  (real expressive character portraits: neutral, happy, anger, etc.)
  extracted/dialogue/town_dialogues.json (real parsed English dialogue trees & town commission lines)
"""
from __future__ import annotations

import json
import re
import struct
from collections import defaultdict
from pathlib import Path
from typing import Any

import UnityPy

from extract_character import ASSETS_ROOT, OUT_ROOT as CHAR_OUT_ROOT, build_character_index, extract_character, load_asset_bundle_map

UI_OUT = Path("extracted/ui")
DIALOGUE_OUT = Path("extracted/dialogue")

# Real UI sprites to extract from official game atlases & UI bundles
UI_SPRITE_SPECS: list[tuple[str, list[str]]] = [
    ("atlas/scenario_atlas.unity3d", [
        "dialogs_normal_frame",
        "dialogs_image_frame_01",
        "dialogs_normal_arrow",
        "dialogs_normal_arrow_middle",
        "dialogbubble_normal_frame",
        "dialogs_shock_frame",
        "dialogs_flower_frame",
        "dialogs_tutorial_frame",
        "dialogs_skip",
        "dialogue_voice",
        "button_bg",
        "button_outline",
        "buttongroup_bg",
    ]),
    ("atlas/messagebox_atlas.unity3d", [
        "messagebox_bg",
        "messagebox_line",
        "button_di2",
        "messagebox_icon",
    ]),
    ("atlas/common_atlas.unity3d", [
        "icon_tag_story",
        "icon_maincity",
        "icon_btnbg00",
        "img_frame",
        "line05",
        "notice_bg",
    ]),
    ("atlas/common2_atlas.unity3d", [
        "bg_selection",
        "figure_infoframe_up",
        "mercenary_line",
        "icon_worldmap_regionbutton",
        "bg_arrow",
    ]),
    ("atlas/chat_atlas.unity3d", [
        "icon_chat",
        "bg_chat",
    ]),
    ("ui/dialogue.unity3d", [
        "next",
        "figure_frame",
        "briefing_bg",
        "line_right",
    ]),
]

TOWN_CAST_SLUGS = [
    "hknightspaladinfset01",         # Gloria
    "hplayerlittlewitchfset01",      # Beryl
    "hcrimsonlavierfset01",          # Rawiyah
    "hplayermercenarygirlfset01",    # Maitha
    "hplayermercenaryboymset01",     # Faycal
    "hirialadymunafset01",           # Inanna
    "hcrimsonsophiafset01",          # Safiyyah
    "hpapalsamanthafset01",          # Samantha
    "hcrimsonhousemaidkillerfset01", # Col
    "hvilderwitchfset01",            # Momo
    "secretcat",                     # Mysterious Cat (Elysium)
]

WANTED_EMOTIONS = {
    "", "happy", "anger", "sad", "shock", "embarrass", "serious", "think",
    "overjoy", "cry", "shy", "speak", "playdumb", "gentlesmile", "hate",
}


def parse_db_lang_en() -> dict[str, dict[tuple[str, int], str]]:
    """Parse localization/en.unity3d db_lang binary database into {table: {(field, id): text}}."""
    env = UnityPy.load(str(ASSETS_ROOT / "localization" / "en.unity3d"))
    full = next(o.get_raw_data() for o in env.objects if o.type.name == "TextAsset")
    nlen = struct.unpack_from("<I", full, 0)[0]
    off = (4 + nlen + 3) & ~3
    dlen = struct.unpack_from("<I", full, off)[0]
    raw = full[off + 4 : off + 4 + dlen]

    db: dict[str, dict[tuple[str, int], str]] = defaultdict(dict)
    pos = 0
    while pos + 2 <= len(raw):
        tlen = struct.unpack_from("<H", raw, pos)[0]; pos += 2
        table = raw[pos : pos + tlen].decode("utf-8", errors="replace"); pos += tlen
        flen = struct.unpack_from("<H", raw, pos)[0]; pos += 2
        field = raw[pos : pos + flen].decode("utf-8", errors="replace"); pos += flen
        rec_id = struct.unpack_from("<I", raw, pos)[0]; pos += 4
        vlen = struct.unpack_from("<H", raw, pos)[0]; pos += 2
        text = raw[pos : pos + vlen].decode("utf-8", errors="replace"); pos += vlen
        db[table][(field, rec_id)] = text
    return db


def clean_rich_text(text: str) -> str:
    """Convert Unity <style=...> rich text tags into clean display text while preserving emphasis."""
    text = re.sub(r"</?style[^>]*>", "", text)
    text = text.replace("{2}", "Convallaria").replace("{黑猫昵称}", "Cat")
    return text.strip()


def extract_ui_sprites() -> dict[str, str]:
    out_dir = UI_OUT / "sprites"
    out_dir.mkdir(parents=True, exist_ok=True)
    exported: dict[str, str] = {}

    for rel_bundle, wanted in UI_SPRITE_SPECS:
        bpath = ASSETS_ROOT / rel_bundle
        if not bpath.exists():
            continue
        wanted_low = {w.lower(): w for w in wanted}
        env = UnityPy.load(str(bpath))
        for obj in env.objects:
            if obj.type.name != "Sprite":
                continue
            try:
                sp = obj.read()
                nm = getattr(sp, "m_Name", "") or ""
            except Exception:
                continue
            key = nm.lower()
            if key in wanted_low and wanted_low[key] not in exported:
                try:
                    img = sp.image
                    if img is not None:
                        fname = f"{wanted_low[key]}.png"
                        img.convert("RGBA").save(str(out_dir / fname))
                        exported[wanted_low[key]] = f"sprites/{fname}"
                except Exception:
                    continue
    return exported


def extract_face_portraits(slugs: list[str]) -> dict[str, dict[str, str]]:
    ab_map = load_asset_bundle_map()
    faces_root = UI_OUT / "faces"
    faces_root.mkdir(parents=True, exist_ok=True)

    # Group needed face keys by bundle to load each icon/face bundle only once
    wanted_by_bundle: dict[str, list[tuple[str, str, str]]] = defaultdict(list)
    for slug in slugs:
        prefix = f"icon/face/face_{slug}"
        for k, bundle in ab_map.items():
            if k == prefix or k.startswith(prefix + "_"):
                emo = "" if k == prefix else k[len(prefix) + 1 :]
                if emo in WANTED_EMOTIONS:
                    wanted_by_bundle[bundle].append((slug, emo or "neutral", k.split("/")[-1].lower()))

    result: dict[str, dict[str, str]] = {s: {} for s in slugs}
    for bundle, items in wanted_by_bundle.items():
        bpath = ASSETS_ROOT / f"{bundle}.unity3d"
        if not bpath.exists():
            continue
        by_target = {target: (slug, emo) for slug, emo, target in items}
        env = UnityPy.load(str(bpath))
        for obj in env.objects:
            if obj.type.name not in ("Sprite", "Texture2D"):
                continue
            try:
                d = obj.read()
                nm = (getattr(d, "m_Name", "") or "").lower()
            except Exception:
                continue
            if nm in by_target:
                slug, emo = by_target[nm]
                if emo in result[slug]:
                    continue
                try:
                    img = d.image
                    if img is not None:
                        sdir = faces_root / slug
                        sdir.mkdir(parents=True, exist_ok=True)
                        fname = f"{emo}.png"
                        img.convert("RGBA").save(str(sdir / fname))
                        result[slug][emo] = f"faces/{slug}/{fname}"
                except Exception:
                    continue
    return result


def build_real_town_dialogues(db: dict[str, dict[tuple[str, int], str]], faces: dict[str, dict[str, str]]) -> dict[str, Any]:
    def get_line(table: str, field: str, rec_id: int) -> dict[str, Any]:
        raw = db.get(table, {}).get((field, rec_id), "")
        return {
            "text": clean_rich_text(raw),
            "source": f"{table}.{field}#{rec_id}",
        }

    def line_node(
        text_ref: tuple[str, str, int],
        *,
        emotion: str = "neutral",
        choices: list[dict[str, Any]] | None = None,
        next_id: str | None = None,
        quest_event: str | None = None,
        anim: str | None = None,
    ) -> dict[str, Any]:
        info = get_line(*text_ref)
        node: dict[str, Any] = {
            "text": info["text"],
            "source": info["source"],
            "emotion": emotion,
        }
        if choices:
            node["choices"] = choices
        if next_id:
            node["next"] = next_id
        if quest_event:
            node["questEvent"] = quest_event
        if anim:
            node["anim"] = anim
        return node

    def choice(text_ref: tuple[str, str, int], next_id: str) -> dict[str, Any]:
        info = get_line(*text_ref)
        return {
            "label": info["text"],
            "source": info["source"],
            "next": next_id,
        }

    npcs = [
        {
            "id": "maitha",
            "slug": "hplayermercenarygirlfset01",
            "name": "Maitha",
            "role": "Sword of Convallaria · Defender",
            "bark": get_line("online_pattern_dialogue", "line", 301)["text"],
            "barkSource": "online_pattern_dialogue.line#301",
            "faces": faces.get("hplayermercenarygirlfset01", {}),
            "startNode": "greet",
            "nodes": {
                "greet": line_node(
                    ("online_pattern_dialogue", "line", 301),
                    emotion="happy",
                    anim="cheer",
                    choices=[
                        choice(("scenario_option", "text", 26003), "hill_memory"),
                        choice(("scenario_option", "text", 46006), "faycal_quest"),
                    ],
                ),
                "hill_memory": line_node(
                    ("online_pattern_dialogue", "line", 341),
                    emotion="happy",
                    next_id="hill_memory_2",
                ),
                "hill_memory_2": line_node(
                    ("online_pattern_dialogue", "line", 351),
                    emotion="neutral",
                    next_id="hill_memory_3",
                ),
                "hill_memory_3": line_node(
                    ("online_pattern_dialogue", "line", 391),
                    emotion="overjoy",
                    anim="cheer",
                ),
                "faycal_quest": line_node(
                    ("online_pattern_dialogue", "line", 10511),
                    emotion="sad",
                    next_id="faycal_quest_2",
                ),
                "faycal_quest_2": line_node(
                    ("online_pattern_dialogue", "line", 10512),
                    emotion="embarrass",
                    next_id="faycal_quest_3",
                ),
                "faycal_quest_3": line_node(
                    ("online_pattern_dialogue", "line", 10514),
                    emotion="happy",
                    quest_event="accept_faycal_check",
                ),
                "faycal_done": line_node(
                    ("online_pattern_dialogue", "line", 311),
                    emotion="overjoy",
                    anim="cheer",
                    next_id="faycal_done_2",
                ),
                "faycal_done_2": line_node(
                    ("online_pattern_dialogue", "line", 371),
                    emotion="happy",
                    quest_event="complete_faycal_check",
                ),
            },
        },
        {
            "id": "faycal",
            "slug": "hplayermercenaryboymset01",
            "name": "Faycal",
            "role": "Sword of Convallaria · Watcher",
            "bark": get_line("online_pattern_dialogue", "line", 501)["text"],
            "barkSource": "online_pattern_dialogue.line#501",
            "faces": faces.get("hplayermercenaryboymset01", {}),
            "startNode": "greet",
            "nodes": {
                "greet": line_node(
                    ("online_pattern_dialogue", "line", 501),
                    emotion="neutral",
                    choices=[
                        choice(("scenario_option", "text", 46005), "about_maitha"),
                        choice(("scenario_option", "text", 11003), "rest_line"),
                    ],
                ),
                "about_maitha": line_node(
                    ("online_pattern_dialogue", "line", 10211),
                    emotion="sad",
                    next_id="about_maitha_2",
                ),
                "about_maitha_2": line_node(
                    ("online_pattern_dialogue", "line", 10212),
                    emotion="happy",
                    next_id="about_maitha_3",
                ),
                "about_maitha_3": line_node(
                    ("online_pattern_dialogue", "line", 10214),
                    emotion="neutral",
                    quest_event="talked_faycal",
                ),
                "rest_line": line_node(
                    ("online_pattern_dialogue", "line", 541),
                    emotion="embarrass",
                    next_id="rest_line_2",
                ),
                "rest_line_2": line_node(
                    ("online_pattern_dialogue", "line", 551),
                    emotion="neutral",
                    quest_event="talked_faycal",
                ),
            },
        },
        {
            "id": "rawiyah",
            "slug": "hcrimsonlavierfset01",
            "name": "Rawiyah",
            "role": "Sword of Convallaria · Lady Boss",
            "bark": get_line("online_pattern_dialogue", "line", 411)["text"],
            "barkSource": "online_pattern_dialogue.line#411",
            "faces": faces.get("hcrimsonlavierfset01", {}),
            "startNode": "greet",
            "nodes": {
                "greet": line_node(
                    ("online_pattern_dialogue", "line", 401),
                    emotion="happy",
                    anim="cheer",
                    choices=[
                        choice(("scenario_option", "text", 26001), "drink_offer"),
                        choice(("scenario_option", "text", 46006), "tavern_dream"),
                    ],
                ),
                "drink_offer": line_node(
                    ("online_pattern_dialogue", "line", 411),
                    emotion="happy",
                    next_id="drink_offer_2",
                ),
                "drink_offer_2": line_node(
                    ("online_pattern_dialogue", "line", 421),
                    emotion="happy",
                    next_id="drink_offer_3",
                ),
                "drink_offer_3": line_node(
                    ("online_pattern_dialogue", "line", 441),
                    emotion="happy",
                    quest_event="toasted_rawiyah",
                ),
                "tavern_dream": line_node(
                    ("online_pattern_dialogue", "line", 10362),
                    emotion="happy",
                    next_id="tavern_dream_2",
                ),
                "tavern_dream_2": line_node(
                    ("online_pattern_dialogue", "line", 10311),
                    emotion="happy",
                    next_id="tavern_dream_3",
                ),
                "tavern_dream_3": line_node(
                    ("online_pattern_dialogue", "line", 10323),
                    emotion="neutral",
                    quest_event="toasted_rawiyah",
                ),
            },
        },
        {
            "id": "beryl",
            "slug": "hplayerlittlewitchfset01",
            "name": "Beryl",
            "role": "Alchemical Workshop · Little Witch",
            "bark": get_line("workshop_dialog_text", "text", 3)["text"],
            "barkSource": "workshop_dialog_text.text#3",
            "faces": faces.get("hplayerlittlewitchfset01", {}),
            "startNode": "greet",
            "nodes": {
                "greet": line_node(
                    ("workshop_dialog_text", "text", 3),
                    emotion="happy",
                    anim="cheer",
                    choices=[
                        choice(("scenario_option", "text", 46006), "potion_offer"),
                        choice(("scenario_option", "text", 23001), "ceiling_blotches"),
                    ],
                ),
                "potion_offer": line_node(
                    ("workshop_dialog_text", "text", 7),
                    emotion="happy",
                    next_id="potion_offer_2",
                ),
                "potion_offer_2": line_node(
                    ("workshop_dialog_text", "text", 10),
                    emotion="happy",
                    next_id="potion_offer_3",
                ),
                "potion_offer_3": line_node(
                    ("online_pattern_dialogue", "line", 28806),
                    emotion="anger",
                    anim="cast",
                    quest_event="tested_beryl_potion",
                ),
                "ceiling_blotches": line_node(
                    ("workshop_dialog_text", "text", 4),
                    emotion="anger",
                    next_id="ceiling_blotches_2",
                ),
                "ceiling_blotches_2": line_node(
                    ("workshop_dialog_text", "text", 8),
                    emotion="sad",
                    next_id="ceiling_blotches_3",
                ),
                "ceiling_blotches_3": line_node(
                    ("workshop_dialog_text", "text", 1),
                    emotion="happy",
                    quest_event="tested_beryl_potion",
                ),
            },
        },
        {
            "id": "gloria",
            "slug": "hknightspaladinfset01",
            "name": "Gloria",
            "role": "The Union · Knight Paladin",
            "bark": get_line("online_pattern_dialogue", "line", 22306)["text"],
            "barkSource": "online_pattern_dialogue.line#22306",
            "faces": faces.get("hknightspaladinfset01", {}),
            "startNode": "greet",
            "nodes": {
                "greet": line_node(
                    ("online_pattern_dialogue", "line", 22101),
                    emotion="neutral",
                    choices=[
                        choice(("scenario_option", "text", 45001), "knight_oath"),
                        choice(("scenario_option", "text", 46001), "bandit_trail"),
                    ],
                ),
                "knight_oath": line_node(
                    ("online_pattern_dialogue", "line", 22305),
                    emotion="neutral",
                    next_id="knight_oath_2",
                ),
                "knight_oath_2": line_node(
                    ("online_pattern_dialogue", "line", 22306),
                    emotion="happy",
                    anim="attack",
                    quest_event="briefed_gloria",
                ),
                "bandit_trail": line_node(
                    ("online_pattern_dialogue", "line", 22103),
                    emotion="anger",
                    next_id="bandit_trail_2",
                ),
                "bandit_trail_2": line_node(
                    ("online_pattern_dialogue", "line", 22204),
                    emotion="neutral",
                    quest_event="briefed_gloria",
                ),
            },
        },
        {
            "id": "inanna",
            "slug": "hirialadymunafset01",
            "name": "Inanna",
            "role": "Kingdom of Iria · Princess",
            "bark": get_line("scenario_option", "text", 44004)["text"],
            "barkSource": "scenario_option.text#44004",
            "faces": faces.get("hirialadymunafset01", {}),
            "startNode": "greet",
            "nodes": {
                "greet": line_node(
                    ("entrust_story_type", "desc", 226),
                    emotion="think",
                    choices=[
                        choice(("scenario_option", "text", 44003), "peace_vow"),
                        choice(("scenario_option", "text", 44001), "escort_report"),
                    ],
                ),
                "peace_vow": line_node(
                    ("entrust_story_type", "desc", 227),
                    emotion="neutral",
                    next_id="peace_vow_2",
                ),
                "peace_vow_2": line_node(
                    ("scenario_option", "text", 45002),
                    emotion="shy",
                    quest_event="met_inanna",
                ),
                "escort_report": line_node(
                    ("entrust_story_type", "desc", 228),
                    emotion="sad",
                    next_id="escort_report_2",
                ),
                "escort_report_2": line_node(
                    ("online_pattern_dialogue", "line", 23403),
                    emotion="neutral",
                    quest_event="met_inanna",
                ),
            },
        },
        {
            "id": "secretcat",
            "slug": "secretcat",
            "name": "Mysterious Cat",
            "role": "Elysium · Keeper of the Sea of Chaos",
            "bark": get_line("online_pattern_dialogue", "line", 121)["text"],
            "barkSource": "online_pattern_dialogue.line#121",
            "faces": faces.get("secretcat", {}),
            "startNode": "greet",
            "nodes": {
                "greet": line_node(
                    ("online_pattern_dialogue", "line", 121),
                    emotion="playdumb",
                    choices=[
                        choice(("scenario_option", "text", 15001), "sea_of_chaos"),
                        choice(("scenario_option", "text", 23001), "other_worlds"),
                    ],
                ),
                "sea_of_chaos": line_node(
                    ("online_pattern_dialogue", "line", 111),
                    emotion="neutral",
                    next_id="sea_of_chaos_2",
                ),
                "sea_of_chaos_2": line_node(
                    ("online_pattern_dialogue", "line", 23101),
                    emotion="overjoy",
                    next_id="sea_of_chaos_3",
                ),
                "sea_of_chaos_3": line_node(
                    ("online_pattern_dialogue", "line", 23102),
                    emotion="happy",
                    quest_event="petted_cat",
                ),
                "other_worlds": line_node(
                    ("online_pattern_dialogue", "line", 131),
                    emotion="embarrass",
                    next_id="other_worlds_2",
                ),
                "other_worlds_2": line_node(
                    ("online_pattern_dialogue", "line", 141),
                    emotion="playdumb",
                    next_id="other_worlds_3",
                ),
                "other_worlds_3": line_node(
                    ("online_pattern_dialogue", "line", 23201),
                    emotion="anger",
                    quest_event="petted_cat",
                ),
            },
        },
    ]

    quests = [
        {
            "id": "town_rounds",
            "title": "Convallaria Town Rounds",
            "desc": "Walk around the square and chat with your companions using real dialogue from the game.",
            "objectives": [
                {"id": "faycal_check", "event": "talked_faycal", "label": "Check in on Faycal (Maitha's request)"},
                {"id": "beryl_potion", "event": "tested_beryl_potion", "label": "Visit Beryl's Alchemy Corner"},
                {"id": "rawiyah_toast", "event": "toasted_rawiyah", "label": "Catch up with Lady Boss Rawiyah"},
                {"id": "gloria_brief", "event": "briefed_gloria", "label": "Hear Gloria's Union patrol report"},
                {"id": "inanna_council", "event": "met_inanna", "label": "Speak with Princess Inanna"},
                {"id": "cat_chat", "event": "petted_cat", "label": "Talk to the Mysterious Cat"},
            ],
        }
    ]

    return {
        "schemaVersion": 1,
        "sourceBundle": "localization/en.unity3d (db_lang)",
        "npcs": npcs,
        "quests": quests,
    }


def main() -> int:
    # 1. Ensure Faycal and Mysterious Cat characters are extracted too
    for extra_slug in ("hplayermercenaryboymset01", "secretcat"):
        if not (CHAR_OUT_ROOT / extra_slug / "character.json").exists():
            res = extract_character(extra_slug)
            print(f"Extracted companion {extra_slug} ({res['displayName']}): {res['stats']['animationCount']} clips")
    build_character_index(CHAR_OUT_ROOT)

    # 2. Extract real UI sprites
    ui_sprites = extract_ui_sprites()
    print(f"Extracted {len(ui_sprites)} real UI sprites into {UI_OUT / 'sprites'}")

    # 3. Extract expressive dialogue portraits
    faces = extract_face_portraits(TOWN_CAST_SLUGS)
    total_faces = sum(len(v) for v in faces.values())
    print(f"Extracted {total_faces} expressive dialogue portraits across {len(faces)} characters")

    # 4. Parse localization/en.unity3d and build town_dialogues.json
    db = parse_db_lang_en()
    payload = build_real_town_dialogues(db, faces)
    payload["uiSprites"] = ui_sprites

    DIALOGUE_OUT.mkdir(parents=True, exist_ok=True)
    out_path = DIALOGUE_OUT / "town_dialogues.json"
    out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Wrote {out_path} with {len(payload['npcs'])} NPC dialogue trees from real db_lang lines")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
