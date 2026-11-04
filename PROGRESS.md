# Progress record

Last updated: 2026-11-03.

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
- Desktop app: Electron 45, packaged with electron-builder → `release/Tukesburry-Setup-0.4.0.exe` (NSIS,
  per-user, unsigned, 121.5 MB) and `release/win-unpacked/Tukesburry.exe`.
- Portfolio: built entirely through MCP from `portfolio/content.json`, which is still placeholder content.

## Verified (commands actually run, all passing)

- `npx tsc --noEmit -p tsconfig.json`: clean. `node scripts/build.mjs`: all 6 bundles.
- `node scripts/perf-bench.mjs`, forest export at 1920×1080:
  - RTX 3050 Laptop, pinned high: 1.4–1.7 ms GPU and about 1.2 ms CPU per frame, 590–820 fps.
    Before: 16 ms GPU, 10–33 ms CPU, 30–90 fps with stalls of up to 0.9 s.
  - Intel UHD (16 EU), adaptive: settles at medium quality with 75% resolution, 90–110 fps
    (GPU-bound estimate). Before: 0–8 fps.
- `node scripts/forest-check.mjs`: 0 errors and 0 warnings, 17 draw calls, export 1.28 MB gzip, 4/4
  browser profiles. Renders were compared by eye with the pre-optimisation renders.
- `node scripts/editor-smoke.mjs`: 18/18. `node scripts/e2e-mcp.mjs`: 17/17.
- `node portfolio/build-portfolio.mjs`: 0 errors, 20/20 browser-test runs.
- `node scripts/desktop-smoke.mjs release/win-unpacked/Tukesburry.exe`: 9/9 against the packaged 0.4.0 app.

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
- Prefabs, layers and tags-as-layers do not exist yet.
- No KTX2 or GLB optimisation, a fixed fragment-shader material model and non-spatial HTMLAudio. The
  editor still rebuilds the whole scene per edit (now about 25 ms for the forest).

## Next steps (suggested order)

1. Replace the portfolio content, rebuild and review the renders.
2. Measure on phones and on Safari/Firefox; tune the ladder thresholds there.
3. Sign the Windows build. Add macOS/Linux targets (`electron-builder --mac --linux`).
4. Rendering: depth-soft smoke, volumetric light shafts, impostors for very large forests.
5. Editor: incremental scene updates instead of rebuilds, floating windows, key copy/paste, tangent editing.
6. Export: GLB optimisation (gltf-transform) and KTX2 textures.
