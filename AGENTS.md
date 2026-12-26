# Project Notes For Agents

## Sword Level Browser Rendering

Fixed:

1. Export-space camera alignment is now handled during export instead of in the web viewport.
   The grid, mesh, and collider exporters rotate world-space data into a camera-aligned
   frame derived from the embedded `MapProperty.camera`, and the viewer now uses a normal
   non-mirrored orthographic projection with normal pan/rotate/movement controls.
   Reference evidence remains the same for `stage_city-ca-da00101`: Unity's embedded
   camera basis is not aligned with raw world X/Z, so low-X/high-Z objects such as
   `muqiao` must be transformed into camera-oriented export space to appear on the
   correct side of the in-game view.

Current level extraction evidence is documented in:

- `level_probe/reports/level_layout_findings.md`
- `level_probe/reports/threejs_level_visualizer_plan.md`

Immediate pipeline:

1. Export tactical grid reports to browser-ready JSON with `level_probe/export_grid_json.py`.
2. Export collider reports to `colliders.json` when `<map>_colliders.csv` and `<map>_scene_objects.csv` exist.
3. Load the generated map folder from `extracted/web_levels/<map_name>/`.
4. Render the tactical grid using tile X/Y/Z, walkability bucket, and `BlockProperty.type`.
5. Add hover/selection so each tile shows original path, position, type, and collider metadata.
6. Render box collider overlays for visual alignment checks.
7. Export readable embedded Unity meshes to `meshes.json` and render them as an untextured debug layer.
8. Load map dependency bundles from `asset_dep.unity3d` while exporting meshes, but export only objects from the requested map bundle.
9. Write `extracted/web_levels/index.json` so the viewer can show all battle maps and grey out maps that have not been exported.
10. Export material metadata and textures to `materials.json` + `textures/*.png`; render meshes with their diffuse texture in the web viewer using a "Textured" toggle.
11. Next milestone: investigate additional texture slots (`_BumpMap`, `_EmissionMap`, specular), handle transparent/water materials separately, and support batch-exporting all maps.

Mesh export caveat:

- Unity static batching reuses large `Combined Mesh` assets across many renderers.
- For static-batched renderers, only export `m_StaticBatchInfo.firstSubMesh` through `subMeshCount`.
- Static-batched combined vertices are already in scene space; do not apply the GameObject transform again.
- Map bundles reference shared meshes in dependency bundles such as `share/fbx/share_fbx*`.
  `export_mesh_json.py` resolves those through `asset_dep.unity3d`.
- Remaining `unity default resources` misses are Unity built-ins, not normal game asset bundles.

Material/texture export & visual fixes:

- `export_mesh_json.py` writes `materials.json` (schema v2) and `textures/*.png` alongside `meshes.json`.
- Skips `ShadowCastingMode.ShadowsOnly` (`m_CastShadows == 3`), inactive GameObjects (`m_IsActive == False` in hierarchy), disabled renderers, and `shadowonly`/`empty` helper materials.
- Exports active `SpriteRenderer` components (e.g. animated map trees/bushes on `stage_plain-cp-ni00301`, `stage_home-os-da00101-002`, `stage_gh-os-da00101-00`).
- Exports URP material surface metadata (`floats`, `renderQueue`, `keywords`, `m_Scale`/`m_Offset` ST transforms) so the viewer distinguishes opaque, alpha-cutout (`_AlphaClip`/`_Cutoff`), transparent/water (`Water_*` with UV scroll), and additive flipbooks cleanly with `NearestFilter` crisp pixel art.

Character & animation pipeline:

- Full game inventory: `python .\scripts\inventory_game.py` -> writes `reports/game_inventory.json` and `reports/game_inventory.md` (65,759 files, 564 characters, 362 weapons, 543 battle maps, 325 scenario scenes, etc.).
- Character/animation extractor: `python .\scripts\extract_character.py --curated` (or `--slug <slug>` / `--list`) decodes Unity Alpha8 indexed sprite sheets (`fmt=1`) through their `16xN` RGBA32 `_PaletteTex` LUTs, extracts synchronized weapon overlays (`battle/weapon/*`), portraits (`icon/character_head/*`), and decodes Unity `m_StreamedClip`/`m_DenseClip`/`m_ConstantClip` `SpriteRenderer` + `m_FlipX` + `Transform` curves into `extracted/characters/<slug>/character.json`.
- Recommended test targets: `hknightspaladinfset01` (Gloria, 159 clips, sword overlay), `hcrimsonlavierfset01` (Rawiyah, 212 clips, 4 weapons), `hplayerlittlewitchfset01` (Beryl, 136 clips, bouncy walk offset).

Web apps & verification:

```powershell
python .\server.py
```

- Battle Map Viewer: `http://localhost:5173/web_level_viewer/`
- Character & Animation Viewer: `http://localhost:5173/web_character_viewer/`
- Playable Character-on-Map Demo: `http://localhost:5173/demo/`
- Headless WebGL Playwright smoke test: `node .\tests\browser_smoke.mjs`
