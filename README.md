# Tukesburry

An MCP-first engine for authoring cinematic, interactive 3D websites. Humans work in a
browser-based editor; any MCP-compatible agent (Claude, Codex, Gemini, …) drives the **same
engine and the same live project** through a documented MCP interface. Projects export to a
plain static website that runs in ordinary browsers and deploys to any static host.

The first project built with it is the MIT portfolio in `portfolio/`.

## Quick start

**Desktop app (Windows):** run `release\Tukesburry-Setup-0.4.0.exe`, or start `release\win-unpacked\Tukesburry.exe`
directly without installing. It opens on the Hub, and projects default to `Documents\Tukesburry Projects`.
While the app is open, agents connect to `http://127.0.0.1:7777/mcp` (see *Help ▸ Connect an AI Agent*).

**From source:**

```powershell
npm install
npm run desktop                    # build + launch the Electron app
npm run dist:win                   # build the Windows installer into release/
node dist/cli.mjs serve            # or: browser editor at http://127.0.0.1:7777/  ·  MCP at /mcp
```

Requirements: Node 20+, and Chrome, Edge or Chromium installed (Edge ships with Windows). The engine uses
headless Chrome for real WebGL renders, page captures, image optimisation and export tests. Set `TK_BROWSER`
to the executable if it is not found automatically.

## The editor

The editor follows Unity's layout and conventions:

- **Hub:** project creation (templates, name, location with a native folder picker), recent projects,
  add from disk, remove from list and Show in Explorer. The editor opens only when a project is open.
  *File ▸ Close Project* returns to the Hub, and asks to save first.
- **Menu bar:** File, Edit, Assets, GameObject, Component, Window and Help. It is fully keyboard
  navigable: Alt focuses it, Alt+letter opens a menu, then use the arrows, Enter and Esc.
- **Toolbar:** Pivot/Center, Global/Local, snapping, undo/redo, Play / Pause / Step (Play runs the real
  website in the Game view), connected-agent indicator, Build and Layout.
- **Docked panels:** Hierarchy, Scene, Game, Website, UI Canvas, Inspector, Project, Animation and
  Console. Drag tabs between groups, resize with the splitters, Shift+Space maximizes, Window ▸ Reset Layout.
- **Scene view:** tool strip (Q/W/E/R), Alt+LMB orbit, MMB pan, RMB+WASD/QE fly, wheel zoom, click or
  box select, F frame, view gizmo, grid and snap overlay, Ctrl to snap temporarily.
- **Inspector:** label-drag number scrubbing (Shift ×10, Alt ×0.1), math in number fields, colour
  picker, object fields with search and drag and drop, list editors instead of JSON, component ⋮ menus,
  searchable Add Component, inline material editors with real preview spheres.
- **Animation window:** record mode (Inspector and gizmo edits become keys), transport buttons, time
  field, clip selector with Create New Clip, property list with live values and key toggles, Add
  Property menu, dopesheet with box select, drag (snaps to 1/60 s, Alt for free), double-click to add a
  key, right-click interpolation menu, draggable clip end, wheel zoom, MMB pan, F to frame, K to key,
  Delete, a Curves view with draggable keys, and animated fields tinted in the Inspector.
- **Project window:** folder tree, breadcrumb, an icon grid with a size slider, scenes, materials, clips
  and UI components alongside imported files, drag and drop import and move, and context menus.
- **Console** with level filters and a **status bar** showing the last message, save state and the MCP endpoint.
- All text fields use custom styled controls. There are no browser `prompt`/`confirm` dialogs, no
  selectable chrome text and no default scrollbars.

## Architecture

```
 Editor GUI (browser, React) ──HTTP commands + WebSocket state──┐
                                                                ▼
 MCP agent ──stdio or Streamable HTTP──► Engine host (Node) ── Session ── Engine core (authoritative)
                                            │  │                         project · scenes · objects/components
                                            │  │                         materials · assets · animation · site/UI
                                            │  └─ Render service ── headless Chrome ── SceneRuntime + PostPipeline
                                            └──── Exporter ── static HTML + site.json + hashed assets + runtime
                                                                          ▼
                                                     Exported website (SceneRuntime + website runtime)
```

| Layer | Location | Role |
|---|---|---|
| Engine core | `src/core/` | Project document (`types.ts`), schema registry for components/materials/environment/blocks/UI (`registry.ts`), validated, transactional, undoable commands (`engine.ts`), animation sampling (`animation.ts`). Runs in Node and the browser. |
| Runtime | `src/runtime/` | `SceneRuntime` turns a scene into a three.js graph (meshes, glTF models, 3D text, tube paths, particles, instancing, lights, cameras with spline paths, hotspots, audio). `PostPipeline` adds bloom, depth of field, colour grading, vignette and grain. |
| Website | `src/site/` | `html.ts` renders every page to static, semantic HTML (readable without JS or WebGL). `runtime.ts` progressively enhances it: scroll-driven camera, intro clip, explore mode, hotspots, UI canvas, sound, adaptive quality. |
| Host | `src/host/` | One process, one `Session`: HTTP API + WebSocket for the editor, MCP server (`mcp.ts`), render service, exporter, CLI. |
| Editor | `src/editor/` | Unity-style editor: Hub, dock layout, Scene/Game views, Hierarchy, Inspector, Project, Animation, Console, Website and UI Canvas windows, Build Settings. |
| Desktop | `src/desktop/` | Electron shell: runs the host in-process, native window, folder pickers and Explorer integration. Packaged with electron-builder. |

### Why this architecture

- **The exported site must run in a browser, so the renderer is WebGL (three.js).** Using that same
  runtime in the editor viewports, the headless renderer and the export means an agent's `render_frame`
  shows exactly what visitors will see. A native editor (Unity, Godot, a custom C++ engine) would need a
  second web renderer and would drift from it.
- **The engine core is renderer-independent TypeScript.** Validation, undo and transactions live in one
  place. The GUI, MCP and scripts are thin clients, so there is no second "fake" scene representation.
- **The desktop app is Electron, not Tauri.** The engine host is Node (MCP SDK, puppeteer, file I/O),
  and Electron runs it in the same process with no sidecar. The editor also needs the same Chromium/WebGL
  as the exported site. Tauri would need a bundled Node sidecar, and its WebView2 renderer differs from
  the headless Chrome used for renders. The same editor still runs in a plain browser via `serve`.
- **Headless Chrome for rendering** gives real GPU or SwiftShader WebGL output, page screenshots and
  browser tests, all from one dependency (`puppeteer-core`, using your installed browser).
- **Static export** (HTML + JSON + hashed assets) is the most portable and cacheable hosting format.

## Engine capabilities (implemented)

- **Projects:** create, open, save (atomic write and `.bak`), autosave, list, rename, undo/redo (shared by
  GUI and MCP), batch transactions, integrity validation.
- **Scenes:** create (empty or basic template), rename, duplicate (with clips remapped), delete, switch, default scene.
- **Objects and components:** stable ids (optionally user-chosen), hierarchy with reparenting that keeps
  world transforms, transforms, visibility, enabled state, tags, duplicate and delete. Component types:
  `mesh` (12 primitives), `model` (glTF/GLB, meshopt-compressed, embedded animations), `text` (3D
  typography), `path` (animatable tube), `light` (directional/point/spot/ambient/hemisphere, shadows),
  `camera`, `particles`, `scatter` (GPU instancing), `motion`, `hotspot`, `audio`, and the atmosphere and
  nature components below (`fogVolume`, `smoke`, `postVolume`, `lensFlare`, `weather`, `terrain`,
  `forest`, `stars`). Every field is
  schema-declared with defaults, ranges and validation.
- **Cameras:** perspective and orthographic, FOV, clipping, aspect override, look-at point/object/path,
  Catmull-Rom camera paths with `pathProgress`, roll, handheld shake, depth-of-field focus, portrait FOV
  fit, active camera, camera cuts via `$scene.activeCameraId`, align-with-view.
- **Materials:** standard, physical (clearcoat, transmission), unlit and custom GLSL shader assets;
  colour/normal/roughness/emissive maps (image or video), UV scale.
- **Environment:** colour, gradient, physical sky or equirect backgrounds; studio or sky image lighting;
  linear and exp2 fog; tone mapping and exposure; shadows; bloom; depth of field; grading (saturation,
  contrast, brightness, tint), vignette and grain.
- **Animation:** clips, tracks, keyframes with 8 easings. Animatable: transforms, visibility, any
  numeric/vector/colour/boolean component field, per-object material fields, environment fields and
  camera cuts. Used as time-based, scroll-driven, intro or action-triggered clips.
- **Website:** pages (main/project/document) in three modes (scroll, explore, document), sections with
  scroll ranges, layouts and panel styles, 17 block types (heading, text with inline markdown, image,
  video/YouTube/Vimeo, gallery, list, links, button, stats, quote, code, timeline, project index,
  callout, embed, divider, spacer), navigation, actions (page, section, url, playClip, toggleAudio,
  scrollTo, focusObject), theme (fonts including custom font assets, colours, panels, measure).
- **UI canvas:** RectTransform layout (anchors, pivot, offset, size), per-element mobile overrides,
  hide on mobile, scroll visibility ranges, actions, nesting, and reusable UI components with
  `{{param}}` placeholders and instances.
- **Assets:** import from path, URL, upload or base64; kind detection; image dimensions and GLB
  statistics; folders; reference tracking; safe deletion.
- **Rendering:** stillframes from any camera at any resolution, clip time or progress; contact sheets of
  animations; website page captures (desktop or mobile, reduced motion); saved under `<project>/renders/`.
- **Export:** validation (references, accessibility, budgets), referenced-assets-only copy, image
  downscaling and WebP re-encoding, poster renders per page, hashed filenames, static HTML per page,
  `404.html`, `robots.txt`, `sitemap.xml`, `.nojekyll`, `_headers`, and a build report (sizes, gzip,
  initial load, per-page triangles, draw calls, lights, shadow casters, warnings). Export test in real
  headless browsers: desktop, mobile, reduced motion and JavaScript disabled.
- **Exported runtime:** works without JS or WebGL (static HTML and poster), a Text view toggle, skip
  link, index dialog, reduced-motion handling, keyboard focus following, quality tiers with adaptive
  resolution and effects, mobile DPR and shadow limits, rendering paused when hidden or off screen,
  WebGL context-loss fallback, sound off by default.

## Atmosphere and nature

These features exist to author moody, atmospheric scroll sites (a foggy forest that turns to night,
rain and thunder, mask transitions between chapters). The *Atmospheric Forest* template in the Hub
(`project_create {template:"forest"}` over MCP) uses all of them and is the quickest way to learn them.

- **Height fog:** environment `heightFog` with base, falloff, noise and sun in-scattering
  (`fogSun`, `fogSunColor`, `fogSunDirection`). Computed analytically per pixel from the depth buffer.
- **Fog volumes** (`fogVolume`): boxes ray-marched in screen space with drifting 3D noise, height
  falloff, soft edges and Henyey-Greenstein scattering towards a light. Up to 6 per scene.
- **Smoke** (`smoke`): instanced billboard sprites for mist banks and chimney smoke, fading near the camera.
- **Post-process volumes** (`postVolume`): Unity-style boxes that blend environment overrides (exposure,
  grading, fog, bloom...) as the camera approaches, with blend distance, weight and priority.
- **Grading:** monochrome, split toning (`shadowsTint`, `highlightsTint`), chromatic aberration, grain
  size, on top of the existing contrast, saturation, vignette, bloom and depth of field.
- **Nature:** procedural `terrain`; instanced `forest` (pine, fir, broadleaf, dead tree, rock, grass) that
  sits on a terrain and sways with the environment `wind`; `stars`; `weather` (rain streaks or snow, with
  lightning flashes); `lensFlare` with geometry occlusion.
- **Site motion:** section `reveal` (fade, rise, blur), `backdrop` (solid, diagonal or circle mask that
  wipes in with scroll), `textTheme` (light/dark text per section) and `textAnimation` (heading by word or
  letter); page `gate` (an entry screen offering sound or silence, which also unlocks audio) and `scrollSnap`.
- **Editor:** *GameObject ▸ Environment* and *GameObject ▸ Atmosphere* menus; the Scene view's ✦ toggle
  renders fog, volumes and post effects while you edit (gizmos stay unfogged). The Scene view opens on
  the scene's active camera and remembers its view per project and scene.

Limits: the fog volumes do not cast light shafts or receive shadows from geometry; smoke sprites have
hard intersections with geometry; trees are low-poly procedural shapes (import GLB models for
realistic vegetation or animated characters).

## Models, LODs, prefabs, GPU instancing and terrain

- **Model import:** `.glb`, `.gltf`, `.fbx`, `.obj`, `.dae`, `.stl` and `.ply`, with skeletal and morph
  animations. Non-glTF files are converted in the host's Chrome lane with the three.js loaders. FBX/DAE
  files in centimetres are scaled to metres. The original file is kept in `assets/.source/`, so the
  model can be re-imported with other settings (Inspector ▸ *Model Import*, or `asset_optimize`).
- **Optimisation at import** (gltf-transform + meshoptimizer): dedup, weld and prune; animation keys
  resampled; static models flattened, with meshes that share a material joined; vertex cache/fetch
  reordering; quantisation and meshopt compression; textures over 2048 px or 200 KB re-encoded to WebP.
  The Samba FBX goes from 9.7 MB to 1.1 MB and the DamagedHelmet textures become WebP.
- **LODs:** LOD1 and LOD2 (50% and 20% of the triangles) are generated per mesh above 800 triangles.
  They switch by on-screen size with hysteresis; `lodBias` and `cullSize` tune this per model. Meshes
  named `*_LOD1`, `*_LOD2` (Unity convention) in your own files are used as-is.
- **Animation:** `model.animation` (clip name or `*`), `animationMode` loop, once, ping-pong or
  timeline. Timeline mode drives `model.animationTime` from a scroll clip.
- **Prefabs:** *Hierarchy ▸ Create Prefab* (or `prefab_create`) turns an object and its children into
  a prefab. Instances are listed under *Project ▸ Prefabs* and drawn blue in the Hierarchy; *Apply*,
  *Unpack* and *Place in Scene* work like Unity's.
- **GPU instancer** (`instancer`): thousands of copies of models, prefabs or built-in plants. Each
  instance is frustum-, fog- and size-culled, gets a LOD and is sorted front to back, and static
  proxies draw the shadows. In *painted* mode you paint instances with the Inspector brushes (Paint
  on any surface, Volume fills spheres, Erase). *Volume* mode scatters `count` instances in a box,
  optionally dropped onto a terrain.
- **Terrain** (Inspector ▸ Terrain tools, like Unity's):
  - **Sculpt:** raise/lower, set height, smooth, flatten and noise.
  - **Paint:** up to 8 texture layers (colour, optional texture and tiling) blended by a splatmap.
  - **Trees** and **Details:** instanced, glued to the surface, details culled at `detailDistance`.
  - **Objects:** places separate GameObjects from a model or prefab.
  - Brush size, strength/density, hardness, spacing, scale range and slope limit are adjustable.
    Shift inverts (lower or erase), `[` and `]` resize the brush, and Esc leaves the tool.
  - The heightmap is drawn in chunks with up to 5 LOD levels chosen by screen-space error.

  Each stroke previews live with the same code the host runs, then commits as one undo step. The
  heightmap, splatmap and instance lists are binary data assets under `assets/.data/`, written as a
  new content-hashed file per edit and cleaned up on save once no undo step needs them. Over MCP the
  same operations are `terrain_sculpt`, `terrain_paint`, `terrain_place`, `terrain_generate`,
  `terrain_resize`, `terrain_info` and `instances_*`.

Limits:
- Instanced skinned models are drawn in one static pose. Characters that must move should be separate
  model objects, which keep their animation and LODs.
- Collada import is implemented but untested.
- FBX textures that are not embedded are listed in the asset's `missingFiles`; import them separately.
- Surface scatter over MCP needs a terrain (`terrainObjectId`). The editor brush paints on any mesh.

## Performance

The runtime targets 60 fps or better and adapts to the device. Measured with `scripts/perf-bench.mjs`
on the Atmospheric Forest template at 1920×1080, every scroll section, Chrome with vsync off:

| GPU | Before | After |
|---|---|---|
| NVIDIA RTX 3050 Laptop, pinned to high quality | 16 ms GPU per frame, 10–33 ms CPU, 30–90 fps with stalls of up to 0.9 s | 1.4–1.7 ms GPU, about 1.2 ms CPU, 590–820 fps |
| Intel UHD (16 EU integrated), adaptive | 365 ms GPU per frame, 0–8 fps | holds 90–110 fps once settled (medium quality at 75% resolution) |

What does the work:

- **Baking:** a tiling 64³ 3D noise texture replaces procedural noise in fog, volumes and smoke.
  Shadow maps are cached and re-render only when a caster or shadow light changes (once per run in
  the forest). On medium/low tiers, rough scenes get the environment baked into a 9-coefficient
  spherical-harmonics light probe. Static meshes that share a material are merged into one draw
  call at load (static batching). Baked environment maps and probes are cached across editor rebuilds.
- **Post-processing in one pass:** fog, volume upsampling, depth of field, bloom, tone mapping and
  grading are composited in a single full-resolution pass. Depth of field reuses the depth buffer,
  where three's BokehPass rendered the whole scene a second time. Bloom is a half-resolution
  dual-filter chain. Fog volumes are ray-marched at 1/2–1/4 resolution with a depth-aware upsample,
  and with temporal accumulation that marches 40% of the steps per frame. Effects toggle through
  uniforms, so changing quality never recompiles a shader.
- **Vegetation:** per-instance frustum culling, plus culling of plants the height fog hides
  completely. Two LOD meshes switch by on-screen size (`lodDistance` overrides this) and are drawn
  front to back. A static low-detail proxy draws the shadows. Rough terrain and plants use Lambert
  shading.
- **Zero-cost when invisible:** stars, rain, smoke, lens flares and point/spot lights at zero
  opacity or intensity are skipped. Smoke and fog volumes outside the view are culled.
- **Adaptive quality:** a controller reads a GPU timer query, or probes when none is available. It
  steps through seven levels covering volume resolution, depth of field, render resolution
  (100%→50%) and bloom, and moves back up when there is headroom. Weak GPUs (Intel/AMD integrated,
  Mali, Adreno) start on the medium scene tier. `?quality=high|medium|low` pins a tier.
- **Load:** materials that are not visible yet are compiled in the background after the first
  frame, so the night sky or rain doesn't stall a frame the first time it appears.
- **Editor:** the Scene view renders effects at half resolution while you orbit or fly, then one
  full-resolution frame when you stop. Rebuilding the forest scene after an edit takes about 25 ms
  instead of about 120 ms, because shader programs and environment maps are reused.

With models, LODs, instancing and terrain v2 (v0.5), the forest stays at 1.4–1.6 ms GPU and
0.9–1.6 ms CPU per frame on the RTX 3050, and 100–110 fps adaptive on the Intel UHD. The model-check
showcase (sculpted and painted terrain, 2 tree types, grass, 2 GPU instancers, an animated FBX, LOD
models, prefabs) runs at about 0.5 ms GPU on the RTX 3050 and 99–107 fps adaptive on the Intel UHD.

Run `node scripts/perf-bench.mjs [buildDir] --gpu high|low [--quality auto] [--stages] [--levels]`
for per-section fps and GPU/CPU time. `--stages` adds a per-pass GPU breakdown; `--profile <progress>`
adds a CPU profile.

## MCP capabilities

101 tools, 3 resources (`tukesburry://guide`, `tukesburry://project`, `tukesburry://schemas`). Call
`engine_guide` first.

| Group | Tools |
|---|---|
| Guide and schema | `engine_guide`, `schema_describe` |
| Project | `project_create`, `project_open`, `project_save`, `project_list`, `project_info`, `project_update`, `history`, `validate_project`, `batch` |
| Scenes | `scene_create`, `scene_get`, `scene_update`, `scene_duplicate`, `scene_delete`, `environment_update` |
| Objects | `object_create`, `object_get`, `object_update`, `object_delete`, `object_duplicate`, `object_reparent`, `object_look_at`, `objects_find`, `component_add`, `component_update`, `component_remove` |
| Cameras and lights | `camera_create`, `camera_configure`, `camera_set_active`, `light_create` |
| Materials | `material_create`, `material_update`, `material_delete`, `material_list` |
| Assets | `asset_import` (FBX/OBJ/DAE/STL/PLY/glTF, optimised with LODs), `asset_import_base64`, `asset_optimize`, `asset_list`, `asset_get` (returns images), `asset_update`, `asset_delete` |
| Prefabs | `prefab_create`, `prefab_instantiate`, `prefab_list`, `prefab_update`, `prefab_apply`, `prefab_unpack`, `prefab_delete` |
| Terrain | `terrain_info`, `terrain_generate`, `terrain_resize`, `terrain_sculpt`, `terrain_paint`, `terrain_place` |
| GPU instancing | `instances_add`, `instances_scatter`, `instances_erase`, `instances_clear`, `instances_info` |
| Animation | `animation_clip_create`, `animation_clip_update`, `animation_clip_delete`, `animation_get`, `animation_set_track`, `animation_add_keyframe`, `animation_remove`, `animation_sample` |
| Rendering | `render_frame`, `render_contact_sheet`, `render_list`, `render_get` |
| Website and UI | `site_get`, `site_update`, `page_create`, `page_update`, `page_delete`, `section_create`, `section_update`, `section_delete`, `section_move`, `block_add`, `block_update`, `block_delete`, `block_move`, `ui_element_add`, `ui_element_update`, `ui_element_delete`, `ui_component_create`, `ui_component_update`, `ui_component_delete`, `page_capture`, `preview_url` |
| Export | `export_configure`, `export_build` (with progress notifications), `export_validate`, `export_report`, `export_files`, `export_read_file`, `export_test` |

Every mutating tool calls the same `Engine` command as the GUI, is validated (unknown properties and bad
references are rejected with the list of valid options) and is atomic. `batch` runs up to 500 commands
as one undoable transaction.

## Connecting an MCP client

There are two transports. Both share state with the editor.

**1. Streamable HTTP** (recommended): open the desktop app (or run `node dist/cli.mjs serve`), then point
the client at `http://127.0.0.1:7777/mcp`. *Help ▸ Connect an AI Agent* shows copyable snippets. If port
7777 is busy, the app uses a free port and that dialog shows it.

```json
{ "mcpServers": { "tukesburry": { "url": "http://127.0.0.1:7777/mcp" } } }
```

**2. stdio** (any client that launches a command):

```json
{
  "mcpServers": {
    "tukesburry": {
      "command": "node",
      "args": ["C:/Users/cdev0/Desktop/Tukesburry/dist/cli.mjs", "mcp", "--projects", "C:/Users/cdev0/Desktop/Tukesburry/projects"]
    }
  }
}
```

In stdio mode the CLI checks for a running host on `--port` (default 7777). If one is running, it
bridges to it, so the agent edits what you see in the editor. Otherwise it starts the host in-process,
and the editor URL is printed to stderr. `--standalone` forces a private host.

- Claude Code: `claude mcp add tukesburry -- node <repo>/dist/cli.mjs mcp`, or `claude mcp add --transport http tukesburry http://127.0.0.1:7777/mcp`.
- Codex CLI (`~/.codex/config.toml`): `[mcp_servers.tukesburry]` with `command = "node"` and `args = ["<repo>/dist/cli.mjs", "mcp"]`.
- Gemini CLI (`~/.gemini/settings.json`): the `mcpServers` JSON above.
- Kiro (`.kiro/settings/mcp.json`): the `mcpServers` JSON above.

`export_build` and `export_test` can take more than 60 seconds on large projects. Raise the client's
tool timeout if it uses a short default. The host binds to 127.0.0.1 and rejects requests whose `Host`
or `Origin` is not localhost (DNS-rebinding protection).

## Creating a project

- **Editor:** in the Hub choose *New project*, pick a template, name and location. Add objects from
  *GameObject* or the Hierarchy *+*, edit them in the Inspector, turn on ● Record in the Animation window
  (Ctrl+6) and change values to keyframe them, check the Game view, author pages in *Website* (Ctrl+7),
  lay out overlays in *UI Canvas* (Ctrl+8), then *File ▸ Build Settings*.
- **Agent:** `project_create {name}` → `scene_create` → `batch` of `createMaterial`/`createObject`/`createLight`/`createCamera` → `render_frame` → refine → `page_create` + `section_create` → `page_capture` → `project_save`.
- **Script:** `portfolio/build-portfolio.mjs` is a complete example of an agent-style build over MCP.

Projects are folders: `project.json` (the whole document), `assets/`, `renders/` and `build/`.

## Exporting

- Editor: *Export* panel → *Build website* → *Test export* → *Open exported site*.
- MCP: `export_build` then `export_test`.
- CLI: `node dist/cli.mjs export projects/portfolio --test`

The output folder (default `<project>/build/`) is self-contained: open it from any static server. The
exporter only deletes a folder it created (marker file `.tukesburry-build`).

## Deploying

The build is static and uses relative URLs, so it works at a domain root or under a subpath.

- **GitHub Pages:** push the contents of `build/` to a `gh-pages` branch, or publish it with the
  `actions/upload-pages-artifact` + `actions/deploy-pages` workflow. `.nojekyll` is already included.
- **Netlify / Cloudflare Pages:** drag-and-drop `build/` or set it as the publish directory. `_headers`
  sets long-lived caching for the hashed assets.
- **Vercel:** `vercel deploy build --prod`.
- **Any web server:** copy the folder. Serve `.glb` files as `model/gltf-binary` if your server does not know the type.

Set `siteUrl` in the export settings to your public URL to get canonical links and a sitemap.

## Verification scripts

| Command | What it checks |
|---|---|
| `npm run typecheck` | TypeScript across core, runtime, site, host and editor |
| `npm run build` | All four bundles |
| `npm test` (`scripts/e2e-mcp.mjs`) | Real MCP client over stdio: 101 tools, project create, batch, validation errors, render and refine loop, camera path, clips, contact sheet, page authoring, page capture, save and reopen round-trip, export, browser test |
| `npm run test:editor` | Drives the editor GUI in headless Chrome: Hub → new project, menu bar by mouse and keyboard, Hierarchy arrow keys and F2 rename, Inspector edit, Ctrl+Z, Animation clip + record mode keyframe, every panel, Build Settings, terrain Sculpt/Paint/Trees and GPU instancer brush strokes dragged in the Scene view (checked on the host, then undone), Close Project → save dialog → Hub, no console errors |
| `node scripts/model-check.mjs` | Imports FBX, glTF and OBJ test models over MCP (conversion, optimisation, LODs, animations), sculpts/paints/plants a terrain, builds prefabs and instancers, renders them to `.tk-cache/model-check/` and exports the showcase for `perf-bench` |
| `node scripts/desktop-smoke.mjs [exe]` | Launches the Electron app (dev or `release/win-unpacked/Tukesburry.exe`), checks the Hub, native bridge, editor, an MCP agent connection and `render_frame` from the packaged app |
| `npm run portfolio` | Builds, renders, exports and browser-tests the full portfolio through MCP |
| `node scripts/forest-check.mjs` | Builds the forest template through engine commands, validates it, checks draw calls, renders the scroll frames and page captures to `.tk-cache/forest/`, exports and browser-tests it |
| `node scripts/atmo-check.mjs` | Renders fog volumes, height fog and post-process volumes in isolation |
| `node scripts/perf-bench.mjs` | Frame-rate benchmark of an exported site on the real GPU (default: the forest-check export) |
