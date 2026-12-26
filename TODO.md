FIXED
 python .\level_probe\extract_battle_grid.py --bundle battle/map/battle000_007-spcl.unity3d && python .\level_probe\dump_scene_layout.py --bundle battle/map/battle000_007-spcl.unity3d && python .\level_probe\export_grid_json.py --map battle000_007-spcl && python .\level_probe\export_mesh_json.py --map battle000_007-spcl && python .\level_probe\export_level_index.py && start "" cmd /k python .\server.py && timeout /t 3 >nul && start "" "http://localhost:5173/web_level_viewer/?map=battle000_007-spcl"
 
FIXED
 python .\level_probe\extract_battle_grid.py --bundle battle/map/battle000_008.unity3d && python .\level_probe\dump_scene_layout.py --bundle battle/map/battle000_008.unity3d && python .\level_probe\export_grid_json.py --map battle000_008 && python .\level_probe\export_mesh_json.py --map battle000_008 && python .\level_probe\export_level_index.py && start "" cmd /k python .\server.py && timeout /t 3 >nul && start "" "http://localhost:5173/web_level_viewer/?map=battle000_008


--ALL FIXED (2026-12-26)

FIXED: https://spotco.github.io/SwordOfConvallaria_LevelPreview/?map=stage_alm-os-da00201
	billboard sprites tree03 (3) not facing toward camera
	-> Root cause: Unity ShadowCastingMode.ShadowsOnly (m_CastShadows==3) shadow-caster meshes (tree03-shad & shadowonly cubes/cylinders) were exported as visible meshes. Skipped in export_mesh_json.py.

FIXED: http://localhost:5173/web_level_viewer/?map=stage_desert-os-da01201
	tree (5) texture missing transparency
	-> Root cause: (1) tree (5)/tree was a ShadowsOnly (m_CastShadows==3) mesh lying behind the tree, and (2) alpha-clipped URP materials (_ALPHATEST_ON, _Cutoff=0.5) were rendered with alphaTest=0.01 + transparent=true + depthWrite=true instead of proper opaque cutout alphaTest=_Cutoff.

FIXED: http://localhost:5173/web_level_viewer/?map=stage_plain-cp-ni00301
	StageAnimation-trees000-shadow not facing toward camera, and missing transparency
	-> Root cause: StageAnimation-trees000-shadow is a ShadowsOnly (m_CastShadows==3) mesh while the actual 53 visible trees/bushes are SpriteRenderer components that were previously not exported. export_mesh_json.py now skips ShadowsOnly and exports active SpriteRenderers cleanly.