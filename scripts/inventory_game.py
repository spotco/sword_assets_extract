#!/usr/bin/env python3
"""Build a comprehensive inventory of all assets in Sword of Convallaria.

Reads the Steam game installation (read-only) and writes:
  - reports/game_inventory.json
  - reports/game_inventory.md

Never writes into the game installation directory.
"""
from __future__ import annotations

import argparse
import json
import re
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import UnityPy

GAME_ROOT = Path(r"C:\Program Files (x86)\Steam\steamapps\common\Sword of Convallaria")
ASSETS_ROOT = GAME_ROOT / "assets"
REPORTS_DIR = Path("reports")

# Curated human-readable display names for recognizable Sword of Convallaria hero slugs
KNOWN_HERO_NAMES: dict[str, tuple[str, str]] = {
    "hplayermercenarygirlfset01": ("Maitha", "Sword of Convallaria"),
    "hplayermercenarygirlf4set01": ("Maitha (Alt)", "Sword of Convallaria"),
    "hplayermercenarygirlf5set01": ("Maitha (SP)", "Sword of Convallaria"),
    "hplayermercenaryboy": ("Faycal", "Sword of Convallaria"),
    "hplayermercenaryboymset01": ("Faycal", "Sword of Convallaria"),
    "secretcat": ("Mysterious Cat", "Elysium"),
    "hplayerlittlewitchfset01": ("Beryl", "Sword of Convallaria"),
    "hplayerlittlewitchfset02": ("Beryl (Alt)", "Sword of Convallaria"),
    "hplayerlittlewitchf4set01": ("Beryl (Skin)", "Sword of Convallaria"),
    "hplayergodfathermset01": ("Magnus", "Iria"),
    "hcrimsonlavierfset01": ("Rawiyah", "Sword of Convallaria"),
    "hcrimsonlavierf2set01": ("Rawiyah (Alt / Nostalgia)", "Sword of Convallaria"),
    "hcrimsonlavierf3set01": ("Rawiyah (Skin)", "Sword of Convallaria"),
    "hcrimsonsophiafset01": ("Safiyyah", "Hanged Men / Iria"),
    "hcrimsonsophiaf2set01": ("Safiyyah (SP / Promise)", "Hanged Men / Iria"),
    "hcrimsonsophiaf3set01": ("Safiyyah (Alt 3)", "Hanged Men / Iria"),
    "hcrimsonsophiaf4set01": ("Safiyyah (Alt 4)", "Hanged Men / Iria"),
    "hcrimsonhousemaidkillerfset01": ("Col", "Papal States"),
    "hcrimsondetectivefset01": ("Layla", "Crimson Night"),
    "hcrimsongeneralfset01": ("Pamina", "Crimson Night"),
    "hcrimsonmafialeaderfset01": ("Kvare", "Crimson Night"),
    "hcrimsonsfathermset01": ("Tristan's Father / Boss", "Crimson Night"),
    "hirialadymunafset01": ("Inanna", "Iria"),
    "hirialadymunaf2set01": ("Inanna (SP)", "Iria"),
    "hirialadymunaf3set01": ("Inanna (Alt 3)", "Iria"),
    "hiriafprincemset01": ("Dantalion", "Iria"),
    "hiriasprincemset01": ("Lutfi", "Iria"),
    "hiriacommandermset01": ("Auguste / Commander", "Union / Iria"),
    "hiriaprincessguardfset01": ("Edda / Princess Guard", "Iria"),
    "hknightspaladinfset01": ("Gloria", "The Union"),
    "hknightspaladinfset02": ("Gloria (Alt)", "The Union"),
    "hknightspaladinf2set01": ("Gloria (Skin)", "The Union"),
    "hknightsoldknightmset01": ("Teadon", "The Union"),
    "hknightscaptainmset01": ("Simona / Captain", "The Union"),
    "hknightsicemagefset01": ("Simona", "The Union"),
    "hknightskingcamelotmset01": ("Camelot", "The Union"),
    "hknightsknightparsifalmset01": ("Parsifal", "The Union"),
    "hknightsknightyserindefset01": ("Yserinde", "The Union"),
    "hpapalsamanthafset01": ("Samantha", "Papal States"),
    "hpapaljudgercfset01": ("Garcia", "Papal States"),
    "hpapaltemplarmasterfset01": ("Caris / Templar Master", "Papal States"),
    "hluciasilverwolffset01": ("Alexei", "Luccia"),
    "hluciasilverwolff2set02": ("Agata", "Luccia"),
    "hluciarabbitricofset01": ("Rico", "Luccia"),
    "hluciafoxsennafset01": ("Senna", "Luccia"),
    "hluciamisslambfset01": ("Lamb / Luccia", "Luccia"),
    "hsolomonparrotgirlfset01": ("Homa", "Elaman"),
    "hsolomonkinghashamset01": ("Acambe / Hasna", "Elaman"),
    "hsolomonladypresidentfset01": ("Taair / Lady President", "Elaman"),
    "hvilderwitchfset01": ("Momo", "Vlder"),
    "hvilderdancerfset01": ("Nonowill", "Vlder"),
    "hvildersisterchieffset01": ("LilyWill", "Vlder"),
    "hvildersistersingerfset01": ("NonoWill / Singer", "Vlder"),
    "hvildergraywolfmset01": ("Iggy", "Vlder"),
    "hvilderjokerfset01": ("Cocoa / Joker", "Vlder"),
    "hvildermusicianmset01": ("Taair / Musician", "Vlder"),
    "htarottheworldfset01": ("Estra / The World", "Tarot"),
    "hbanditthemaskmset01": ("SchackLulu / Masked", "Bandit"),
    "uwhgmset01": ("Geralt (Collab)", "Collab"),
    "uwhyfset01": ("Yennefer (Collab)", "Collab"),
    "uwhtfset01": ("Triss (Collab)", "Collab"),
    "uwhcfset01": ("Ciri (Collab)", "Collab"),
    "uahshorthairfset01": ("Marcille / Collab", "Collab"),
    "uahlongearsfset01": ("Elf / Collab", "Collab"),
    "playermset01": ("Voyager (Male)", "Player"),
    "playerfset01": ("Voyager (Female)", "Player"),
}


def humanize_unit_slug(slug: str) -> tuple[str, str]:
    low = slug.lower()
    if low in KNOWN_HERO_NAMES:
        return KNOWN_HERO_NAMES[low]
    # Try stripping trailing set0N / F2 / M2 variants to match base known hero
    base = re.sub(r"set\d+$", "set01", low)
    if base in KNOWN_HERO_NAMES:
        return (KNOWN_HERO_NAMES[base][0] + f" ({slug[-5:]})", KNOWN_HERO_NAMES[base][1])
    # Categorize by prefix
    if low.startswith("h"):
        return (slug, "Hero")
    if low.startswith(("uwh", "uah")):
        return (slug, "Collab Hero")
    if low.startswith("player"):
        return (slug, "Player")
    if low.startswith("tboss"):
        return (slug, "Tarot Boss")
    if low.startswith(("monster", "uamonster", "uwmonster")):
        return (slug, "Monster")
    if low.startswith(("npc", "uanpc")):
        return (slug, "NPC")
    if low.startswith(("a", "animals", "tk", "blackcat", "birdincage", "secretcat")):
        return (slug, "Animal / Critter")
    if low.startswith(("z", "yc", "dialogue", "stone_", "cocoabook")):
        return (slug, "Prop / FX / Summon")
    return (slug, "Generic Unit")


def classify_unit(slug: str) -> str:
    low = slug.lower()
    if low.startswith(("h", "uwh", "uah", "player")):
        return "hero"
    if low.startswith("tboss"):
        return "boss"
    if low.startswith(("monster", "uamonster", "uwmonster")):
        return "monster"
    if low.startswith(("npc", "uanpc")):
        return "npc"
    if low.startswith(("animals", "tk", "blackcat", "birdincage", "secretcat")) or re.match(r"^a[a-z]+\d*", low) and not low.startswith(("archer",)):
        return "animal"
    if low.startswith(("z", "yc", "dialogue", "stone_", "cocoabook")):
        return "prop"
    return "unit"


def format_bytes(num: int) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if num < 1024 or unit == "GB":
            return f"{num:.2f} {unit}" if unit != "B" else f"{num} B"
        num /= 1024.0
    return f"{num:.2f} GB"


def load_json_textasset(bundle_path: Path) -> dict[str, Any]:
    env = UnityPy.load(str(bundle_path))
    for obj in env.objects:
        if obj.type.name == "TextAsset":
            return json.loads(obj.read().m_Script)
    return {}


def scan_filesystem() -> dict[str, Any]:
    ext_counts: Counter[str] = Counter()
    ext_bytes: Counter[str] = Counter()
    dir_counts: Counter[str] = Counter()
    dir_bytes: Counter[str] = Counter()
    map_categories: dict[str, list[dict[str, Any]]] = defaultdict(list)

    map_dirs = {
        "battle_maps": "battle/map",
        "capital_maps": "capital/map",
        "dreamlands_maps": "dreamlands/map",
        "minisandbox_maps": "minisandbox/map",
        "scenario_scenes": "scenario/scene",
        "infinitechallenge_maps": "infinitechallenge/map",
        "worldboss_maps": "worldboss/map",
    }

    total_files = 0
    total_bytes = 0

    for p in ASSETS_ROOT.rglob("*"):
        if not p.is_file():
            continue
        rel = p.relative_to(ASSETS_ROOT)
        if rel.parts[0].lower() == "report":
            continue
        size = p.stat().st_size
        total_files += 1
        total_bytes += size
        ext = p.suffix.lower() or "(none)"
        ext_counts[ext] += 1
        ext_bytes[ext] += size

        top = rel.parts[0] if len(rel.parts) > 1 else "(root)"
        dir_counts[top] += 1
        dir_bytes[top] += size

        rel_posix = str(rel).replace("\\", "/")
        if ext == ".unity3d":
            for cat, prefix in map_dirs.items():
                if rel_posix.startswith(prefix + "/"):
                    map_categories[cat].append({
                        "name": p.stem,
                        "bundle": rel_posix,
                        "size": size,
                    })
                    break

    for cat in map_categories:
        map_categories[cat].sort(key=lambda x: x["name"])

    return {
        "totalFiles": total_files,
        "totalBytes": total_bytes,
        "byExtension": {
            ext: {"count": ext_counts[ext], "bytes": ext_bytes[ext]}
            for ext, _ in ext_counts.most_common()
        },
        "byTopDirectory": {
            d: {"count": dir_counts[d], "bytes": dir_bytes[d]}
            for d, _ in sorted(dir_counts.items(), key=lambda kv: -dir_bytes[kv[0]])
        },
        "maps": dict(map_categories),
    }


def scan_unit_bundles(ab_map: dict[str, str]) -> dict[str, Any]:
    # Map logical weapons by unit prefix
    weapons_by_slug: dict[str, list[dict[str, str]]] = defaultdict(list)
    all_weapons = []
    for key, bundle in sorted(ab_map.items()):
        if key.startswith("battle/weapon/"):
            wname = key.split("/", 2)[2]
            all_weapons.append({"name": wname, "bundle": f"{bundle}.unity3d"})

    # Map logical unit entries
    unit_entries: list[dict[str, Any]] = []
    unit_slugs = sorted(
        (key.split("/", 2)[2], f"{bundle}.unity3d")
        for key, bundle in ab_map.items()
        if key.startswith("battle/unit/")
    )

    # Index available icon/card/portrait keys
    card_keys = {k.split("/")[-1].lower(): v for k, v in ab_map.items() if k.startswith("icon/card/")}
    card_full_keys = {k.split("/")[-1].lower(): v for k, v in ab_map.items() if k.startswith("icon/card_full/")}
    skin_card_keys = {k.split("/")[-1].lower(): v for k, v in ab_map.items() if k.startswith("icon/skin_card/")}

    # Match weapons to longest unit slug prefix
    slug_set = [s for s, _ in unit_slugs]
    slugs_by_len = sorted(slug_set, key=len, reverse=True)
    for w in all_weapons:
        wn = w["name"].lower()
        for s in slugs_by_len:
            if wn.startswith(s.lower()) and len(wn) > len(s):
                weapons_by_slug[s].append(w)
                break

    # Quickly scan battle/unit/*.unity3d for clip & sprite counts per unit prefix
    bundle_stats: dict[str, dict[str, int]] = {}
    clip_counts_by_prefix: Counter[str] = Counter()
    sprite_counts_by_prefix: Counter[str] = Counter()
    palettes_by_prefix: dict[str, list[str]] = defaultdict(list)

    for bpath in sorted((ASSETS_ROOT / "battle" / "unit").glob("*.unity3d")):
        env = UnityPy.load(str(bpath))
        c_ac = 0
        c_clip = 0
        c_sprite = 0
        c_tex = 0
        for obj in env.objects:
            t = obj.type.name
            if t == "AnimatorController":
                c_ac += 1
            elif t == "AnimationClip":
                c_clip += 1
                try:
                    nm = obj.peek_name() if hasattr(obj, "peek_name") else obj.read().m_Name
                    if nm and "_" in nm:
                        clip_counts_by_prefix[nm.split("_", 1)[0].lower()] += 1
                except Exception:
                    pass
            elif t == "Sprite":
                c_sprite += 1
                try:
                    nm = obj.peek_name() if hasattr(obj, "peek_name") else obj.read().m_Name
                    if nm and "_" in nm:
                        sprite_counts_by_prefix[nm.split("_", 1)[0].lower()] += 1
                except Exception:
                    pass
            elif t == "Texture2D":
                c_tex += 1
                try:
                    nm = obj.peek_name() if hasattr(obj, "peek_name") else obj.read().m_Name
                    if nm and nm.lower().endswith("_palette"):
                        palettes_by_prefix[nm[:-8].lower()].append(nm)
                except Exception:
                    pass
        bundle_stats[bpath.name] = {
            "size": bpath.stat().st_size,
            "controllers": c_ac,
            "clips": c_clip,
            "sprites": c_sprite,
            "textures": c_tex,
        }

    category_counts: Counter[str] = Counter()
    for slug, bundle in unit_slugs:
        cat = classify_unit(slug)
        category_counts[cat] += 1
        display_name, faction = humanize_unit_slug(slug)
        low = slug.lower()
        # Match clip prefix (sometimes unit slug is banditarchermset01 while clips are banditarcherm3, etc.)
        clips = clip_counts_by_prefix.get(low, 0)
        sprites = sprite_counts_by_prefix.get(low, 0)
        has_palette = low in palettes_by_prefix
        unit_entries.append({
            "slug": slug,
            "displayName": display_name,
            "faction": faction,
            "category": cat,
            "bundle": bundle,
            "clipCount": clips,
            "spriteCount": sprites,
            "hasPalette": has_palette,
            "weapons": weapons_by_slug.get(slug, []),
            "hasCard": f"card_{low}" in card_keys or low in card_keys,
            "hasFullCard": f"card_{low}" in card_full_keys or low in card_full_keys,
            "hasSkinCard": f"skin_card_{low}" in skin_card_keys,
        })

    return {
        "unitCount": len(unit_entries),
        "weaponCount": len(all_weapons),
        "categoryCounts": dict(category_counts.most_common()),
        "bundleStats": bundle_stats,
        "units": unit_entries,
        "weapons": all_weapons,
    }


def write_markdown_summary(inv: dict[str, Any], out_path: Path) -> None:
    fs = inv["filesystem"]
    logical = inv["logicalAssets"]
    units = inv["characters"]
    maps = fs["maps"]

    lines = [
        "# Sword of Convallaria — Complete Game Asset Inventory",
        "",
        f"Generated: `{inv['generatedAt']}`",
        f"Game Root: `{GAME_ROOT}`",
        "",
        "## Overview",
        "",
        f"- **Total files scanned**: {fs['totalFiles']:,} ({format_bytes(fs['totalBytes'])})",
        f"- **Logical asset registry (`asset_bundle.unity3d`)**: {logical['totalEntries']:,} named entries",
        f"- **Dependency graph (`asset_dep.unity3d`)**: {logical['dependencyGraphNodes']:,} bundles",
        f"- **Characters / Units (`battle/unit`)**: {units['unitCount']:,} units across {len(units['bundleStats'])} bundles ({units['weaponCount']:,} weapon overlays)",
        f"- **Battle Maps (`battle/map`)**: {len(maps.get('battle_maps', [])):,}",
        f"- **Scenario Scenes (`scenario/scene`)**: {len(maps.get('scenario_scenes', [])):,}",
        f"- **Other 3D Maps**: {len(maps.get('minisandbox_maps', []))} minisandbox, {len(maps.get('capital_maps', []))} capital, {len(maps.get('dreamlands_maps', []))} dreamlands, {len(maps.get('infinitechallenge_maps', []))} infinite challenge, {len(maps.get('worldboss_maps', []))} world boss",
        "",
        "## Files by Extension",
        "",
        "| Extension | File Count | Total Size |",
        "|---|---:|---:|",
    ]
    for ext, info in fs["byExtension"].items():
        lines.append(f"| `{ext}` | {info['count']:,} | {format_bytes(info['bytes'])} |")

    lines += [
        "",
        "## Top-Level Asset Directories",
        "",
        "| Directory | File Count | Total Size |",
        "|---|---:|---:|",
    ]
    for d, info in fs["byTopDirectory"].items():
        lines.append(f"| `{d}` | {info['count']:,} | {format_bytes(info['bytes'])} |")

    lines += [
        "",
        "## Logical Asset Categories (`asset_bundle.unity3d`)",
        "",
        "| Prefix | Entries |",
        "|---|---:|",
    ]
    for pref, count in logical["bySubPrefix"].items():
        lines.append(f"| `{pref}` | {count:,} |")

    lines += [
        "",
        "## Character & Unit Roster Summary",
        "",
        "| Category | Count |",
        "|---|---:|",
    ]
    for cat, count in units["categoryCounts"].items():
        lines.append(f"| `{cat}` | {count:,} |")

    heroes = [u for u in units["units"] if u["category"] == "hero"]
    lines += [
        "",
        f"### Named & Curated Heroes ({len(heroes)} hero/player entries)",
        "",
        "| Slug | Display Name | Faction | Bundle | Clips | Sprites | Weapons |",
        "|---|---|---|---|---:|---:|---:|",
    ]
    for h in heroes:
        lines.append(
            f"| `{h['slug']}` | {h['displayName']} | {h['faction']} | `{h['bundle']}` | "
            f"{h['clipCount']} | {h['spriteCount']} | {len(h['weapons'])} |"
        )

    lines += [
        "",
        "## Map Categories",
        "",
        "| Category | Bundle Count | Largest Map (Size) |",
        "|---|---:|---|",
    ]
    for cat, items in maps.items():
        largest = max(items, key=lambda x: x["size"]) if items else None
        largest_str = f"`{largest['name']}` ({format_bytes(largest['size'])})" if largest else "-"
        lines.append(f"| `{cat}` | {len(items):,} | {largest_str} |")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Build complete Sword of Convallaria asset inventory.")
    parser.add_argument("--out-json", type=Path, default=REPORTS_DIR / "game_inventory.json")
    parser.add_argument("--out-md", type=Path, default=REPORTS_DIR / "game_inventory.md")
    args = parser.parse_args()

    print("Scanning filesystem...")
    fs_data = scan_filesystem()

    print("Loading asset_bundle.unity3d and asset_dep.unity3d...")
    ab_map = load_json_textasset(ASSETS_ROOT / "asset_bundle.unity3d")
    dep_map = load_json_textasset(ASSETS_ROOT / "asset_dep.unity3d")

    sub_prefixes: Counter[str] = Counter()
    for k in ab_map:
        parts = k.split("/")
        pref = "/".join(parts[:2]) if len(parts) >= 2 else parts[0]
        sub_prefixes[pref] += 1

    print("Scanning 29 battle/unit bundles...")
    char_data = scan_unit_bundles(ab_map)

    inventory = {
        "schemaVersion": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "gameRoot": str(GAME_ROOT),
        "filesystem": fs_data,
        "logicalAssets": {
            "totalEntries": len(ab_map),
            "dependencyGraphNodes": len(dep_map),
            "bySubPrefix": dict(sub_prefixes.most_common(40)),
        },
        "characters": char_data,
    }

    args.out_json.parent.mkdir(parents=True, exist_ok=True)
    args.out_json.write_text(json.dumps(inventory, indent=2, ensure_ascii=False), encoding="utf-8")
    write_markdown_summary(inventory, args.out_md)

    print(
        f"Wrote {args.out_json} and {args.out_md}: "
        f"{fs_data['totalFiles']:,} files ({format_bytes(fs_data['totalBytes'])}), "
        f"{char_data['unitCount']} units ({char_data['categoryCounts'].get('hero', 0)} heroes), "
        f"{len(fs_data['maps'].get('battle_maps', []))} battle maps."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
