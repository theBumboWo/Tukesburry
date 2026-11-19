# Progress record

Last updated: 2026-11-05.

## State

- Engine core → MCP (stdio + HTTP) → real renders → website authoring → static export → browser tests: working.
- Editor rebuilt in Unity's style: Hub, menu bar, toolbar, dock layout, Scene/Game views, Hierarchy,
  Inspector, Project, Animation (dopesheet + curves + record mode), Console, Website, UI Canvas and Build Settings.
- Atmosphere and nature (for logartis.info-style sites): height fog with sun in-scattering, ray-marched
  fog volumes, smoke sprites, post-process volumes, monochrome/split-tone/chromatic-aberration grading,
  procedural terrain, instanced vegetation with wind, stars, rain/snow with lightning, lens flare.
  Site motion: section reveals, diagonal/circle/solid mask backdrops, per-section text theme, word/letter
  heading animation, a sound gate and scroll snapping. The *Atmospheric Forest* template demonstrates all of it.
- Performance pass (see README "Performance"):
  - Baking: noise volume texture, cached shadow maps, SH light probe on medium/low, static batching,
    and environment maps cached across rebuilds.
  - Single-pass composite post pipeline; depth of field from the depth buffer.
  - Fog volumes at reduced resolution with temporal accumulation.
  - Instance culling, fog culling and LOD for vegetation.
  - Adaptive quality ladder driven by a GPU timer.
  - Background shader precompilation.
  - Editor interactive resolution, and reuse of shader programs across rebuilds.
- Models and world building (v0.5, see README "Models, LODs, prefabs, GPU instancing and terrain"):
  - FBX/OBJ/DAE/STL/PLY/glTF import with animations, converted to optimised GLB with generated LODs,
    meshopt compression and WebP textures. Model animation modes; LOD switching by on-screen size.
  - Prefabs (create, instantiate, apply, unpack) in the engine, MCP, Hierarchy and Project panels.
  - GPU instancer for models, prefabs and plants: painted with brushes or scattered in a volume.
  - Terrain v2: heightmap, 8 splat layers, trees and details, chunked LOD mesh. Unity-style Inspector
    tools (Sculpt, Paint, Trees, Details, Objects) with Scene-view brushes, plus matching MCP tools.
- Desktop app: Electron 45, packaged with electron-builder → `release/Tukesburry-Setup-0.5.0.exe` (NSIS,
  per-user, unsigned, 128.3 MB) and `release/win-unpacked/Tukesburry.exe`.
- Portfolio: built entirely through MCP from `portfolio/content.json`, which is still placeholder content.

## Verified (commands actually run, all passing)

- `npx tsc --noEmit -p tsconfig.json`: clean. `node scripts/build.mjs`: all 6 bundles.
- `node scripts/perf-bench.mjs`, forest export at 1920×1080:
  - RTX 3050 Laptop, pinned high: 1.4–1.7 ms GPU and about 1.2 ms CPU per frame, 590–820 fps.
    Before: 16 ms GPU, 10–33 ms CPU, 30–90 fps with stalls of up to 0.9 s.
  - Intel UHD (16 EU), adaptive: settles at medium quality with 75% resolution, 90–110 fps
    (GPU-bound estimate). Before: 0–8 fps.
  - v0.5 (models, instancing, terrain v2), same forest: RTX 1.4–1.6 ms GPU and 0.9–1.6 ms CPU per
    frame; Intel adaptive 100–111 fps. The model-check showcase export: about 0.5 ms GPU on the RTX,
    99–107 fps adaptive on the Intel.
- `node scripts/forest-check.mjs`: passes, 20 draw calls with instancing, 4/4 browser profiles.
- `node scripts/model-check.mjs`: all checks pass.
  - samba.fbx: 9.7 MB → 1.1 MB, centimetres scaled to metres, animation kept, LODs 55,320 / 27,659 / 11,064 triangles.
  - DamagedHelmet: LODs 15,452 / 7,726 / 4,171, textures re-encoded to WebP.
  - Terrain sculpt, paint, trees and details; prefab with 3 instances; surface and volume instancers;
    a 40-fox volume herd; animated models; the showcase is exported.
- `node scripts/editor-smoke.mjs`: all pass. This includes Sculpt, Paint, Trees and GPU-instancer
  strokes dragged in the Scene view and checked on the host, Esc, and Ctrl+Z.
- `node scripts/e2e-mcp.mjs`: all pass (101 tools).
- `node portfolio/build-portfolio.mjs`: 0 errors, 20/20 browser-test runs.
- `node scripts/desktop-smoke.mjs release/win-unpacked/Tukesburry.exe`: all pass against the packaged
  0.5.0 app, including an FBX import with optimisation.

Benchmarks ran in headless Chrome on Windows (ANGLE/D3D11) on one laptop with both GPUs. Phones,
Safari, Firefox, macOS and Linux have **not** been measured.

## Known limitations

- Intel UHD-class GPUs reach 60+ fps at 1080p only by lowering internal resolution (the controller
  does this automatically). Right after load there is a one-off stall of up to about 1 s on such GPUs
  while hidden materials compile in the background.
- With the GPU timer unavailable (Safari, Firefox), the controller probes upward every few seconds,
  and a failed probe can cause a brief dip.
- The installer is unsigned, so Windows SmartScreen warns on first run. A code-signing certificate is
  needed to remove the warning.
- Rendering, export optimisation and export tests use the installed Chrome/Edge (not Electron's Chromium).
- Fog volumes are a screen-space ray-march: no light shafts and no shadowing from geometry. Viewed from
  outside, a volume's box edge can show; raise `edgeFade` to soften it.
- Smoke sprites intersect geometry with hard edges (no depth-soft particles).
- Procedural trees are low-poly; import GLB models for realistic vegetation or animated characters.
- No per-element scroll tweening beyond section reveals, backdrops and heading animation.
- Docking: tabs move between the four fixed groups (left, center, right, bottom). There are no
  arbitrary splits and no floating windows.
- Animation: one interpolation preset per key segment. There are no free tangents, copy/paste of keys
  or animation events.
- Multi-object Inspector editing covers Transform only.
- Layers and tags-as-layers do not exist yet. Prefab variants and nested-prefab overrides are not supported.
- Instanced skinned models are drawn in one static pose; animated characters must be separate model objects.
- Collada (.dae) import is implemented but untested. FBX textures that are not embedded are reported
  in `meta.missingFiles` and must be imported separately.
- Surface scatter over MCP needs a terrain (`terrainObjectId`); the editor brush paints on any mesh.
- Terrain: no holes, no normal-map layers in the splat shader, no terrain stitching across tiles.
  Viewed from outside its footprint at a grazing angle, a short tapered skirt can show where chunk
  seams meet the outer edge.
- No KTX2 textures, a fixed fragment-shader material model and non-spatial HTMLAudio. The editor
  still rebuilds the whole scene per edit (about 25 ms for the forest); a finished brush stroke
  triggers one rebuild, with the new data primed in the cache so nothing is refetched.

## Next steps (suggested order)

1. Replace the portfolio content, rebuild and review the renders.
2. Measure on phones and on Safari/Firefox; tune the ladder thresholds there.
3. Sign the Windows build. Add macOS/Linux targets (`electron-builder --mac --linux`).
4. Rendering: depth-soft smoke, volumetric light shafts, impostors for very large forests.
5. Editor: incremental scene updates instead of rebuilds, floating windows, key copy/paste, tangent editing.
6. Export: KTX2 textures. Models: vertex-animation textures so animated characters can be GPU-instanced.
7. Terrain: holes, normal maps per layer, and impostor billboards for distant trees.
