/**
 * Vendor-neutral MCP interface. Every tool calls the same Engine commands
 * the editor uses, against the same live Session, so agents and humans
 * always share one project state. Works over stdio and Streamable HTTP.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { COMMANDS, NotFoundError, ValidationError } from '../core/engine';
import { describeFields } from '../core/fields';
import { BLOCKS, COMPONENTS, ENVIRONMENT_FIELDS, MATERIAL_FIELDS, THEME_FIELDS, UI_ELEMENTS } from '../core/registry';
import { EASINGS, ACTION_TYPES } from '../core/types';
import { sampleClip } from '../core/animation';
import { worldPosition } from '../core/math';
import type { Exporter } from './exporter';
import type { RenderService } from './render';
import type { Session } from './session';

export interface Services {
  session: Session;
  renderer: RenderService;
  exporter: Exporter;
  baseUrl: () => string;
  version: string;
}

const vec3 = z.tuple([z.number(), z.number(), z.number()]);
const vec2 = z.tuple([z.number(), z.number()]);
const props = z.record(z.string(), z.unknown());
const action = z.object({ type: z.enum(ACTION_TYPES as [string, ...string[]]), target: z.string() });
const rect = z.object({ anchorMin: vec2.optional(), anchorMax: vec2.optional(), pivot: vec2.optional(), offset: vec2.optional(), size: vec2.optional() });
const keyValue = z.union([z.number(), z.array(z.number()), z.string(), z.boolean()]);
const keyframe = z.object({ time: z.number().min(0), value: keyValue, easing: z.enum(EASINGS as [string, ...string[]]).optional() });
const quality = z.enum(['high', 'medium', 'low']);

export const GUIDE = `# Tukesburry engine — agent guide

Tukesburry is an MCP-first engine for cinematic 3D websites. All tools operate on the live project
shared with the editor GUI (open ${'`'}<host>/${'`'} in a browser to watch changes live).

## Typical loop
1. project_create (or project_open) → a project folder with project.json + assets/.
2. scene_create / object_create / light_create / camera_create / material_create / environment_update.
3. render_frame → you receive the actual WebGL render (same renderer as the exported site). Inspect it, adjust, render again.
4. animation_clip_create + animation_set_track for camera moves; render_contact_sheet to review motion.
5. page_create (sceneId + clipId, mode "scroll") → section_create with blocks (text, images, links...) at scroll ranges.
6. page_capture → screenshot of the composed website (HTML + 3D) at a scroll progress, desktop or mobile.
7. project_save, then export_build → export_test (real browser test of the static output).

## Conventions
- Units are meters. +Y is up. Cameras look down their local -Z axis. Rotations are Euler XYZ in DEGREES.
- IDs are stable strings. Most create tools accept an optional "id" (letters, digits, _ and -) so you can choose readable ids.
- Components: ${Object.keys(COMPONENTS).join(', ')}. Use schema_describe for every field, default and range.
- Cameras can follow a spline: camera props path (world points) + pathProgress 0..1; lookAtMode point|object|path.
  With N path points, pathProgress = i/(N-1) lands exactly on point i (same for pathTargets), so key one view per section.
  Animate "camera.pathProgress" in a clip and bind the clip to a scroll page to make scrolling fly the camera.
- Animatable properties: position | rotation | scale | visible | <component>.<field> (e.g. camera.fov, light.intensity,
  text.opacity, path.progress) | material.<field> (per-object material instance) | objectId "$env" with an environment
  field (fogDensity, exposure, bloomStrength...) | objectId "$scene" property "activeCameraId" (camera cuts, step easing).
- Easings: ${EASINGS.join(', ')}. Keyframe easing applies from that key to the next.
- Pages: mode scroll (scroll drives clip time = progress × duration), explore (orbit + hotspots open sections),
  document (readable long-form page with a 3D hero). Sections have range [start,end] in 0..1 scroll progress.
- Actions (buttons, hotspots, nav, UI): ${ACTION_TYPES.join(', ')}.
- Every command validates input and is atomic. "batch" runs many engine commands in ONE undoable transaction;
  list the command names with schema_describe {category:"commands"}.
- Accessibility is enforced at export: give images alt text, give each page an h1 (heading level "1"), keep section text concise.

## Atmosphere, nature and site motion
- project_create {template:"forest"} builds a complete sample (fog-filled forest, day to night, rain, sound gate). Study it with
  project_get / render_frame before building a similar site from scratch.
- Fog: environment heightFog (+ heightFogBase/Falloff/Noise), fogSun/fogSunColor/fogSunDirection for sun in-scattering.
  "fogVolume" objects are ray-marched noise boxes (size, density, noiseScale, noiseStrength, heightFalloff, edgeFade, wind,
  scattering, ambient); up to 6 are rendered. "smoke" is billboard sprites (mist banks, chimney smoke). Both are animatable (e.g. fogVolume.density).
- Post-process volumes: "postVolume" (size, blendDistance, weight, priority, overrides {envField: value}) blends environment
  overrides as the camera enters the box. Grading fields: monochrome, contrast, saturation, grain, grainSize, vignette,
  shadowsTint, highlightsTint, chromaticAberration; plus bloom* and dof*.
- Nature: "terrain" (procedural heightfield); "forest" (kind pine|fir|broadleaf|dead|rock|grass, instanced, set terrainObjectId
  to sit on a terrain); "stars"; "weather" (rain|snow, lightning flashes); "lensFlare" (put it on a distant sun object; the flare
  is occluded by geometry); environment wind sways vegetation.
- Day to night: key $env fields (background colours, fogColor, exposure), light intensities, stars.opacity and weather.opacity
  in the scroll clip.
- Pages: gate "sound" shows an entry screen (gateEnter / gateMuted labels) that unlocks audio; scrollSnap glides to sections.
- Sections: reveal fade|rise|blur|none, backdrop none|solid|diagonal|circle (+ backdropColor), textTheme auto|light|dark,
  textAnimation none|words|letters.

## Models, LODs and prefabs
- asset_import accepts .glb/.gltf/.fbx/.obj/.dae/.stl/.ply. Everything becomes an optimised GLB: dedup/weld/prune,
  animation resampling, static meshes joined, LOD1/LOD2 generated (meshoptimizer), meshopt compression and quantisation,
  big textures re-encoded to WebP. FBX/DAE in centimetres are scaled to metres. The original stays in assets/.source/;
  asset_optimize re-runs the pipeline with other options (lods: [] disables LODs, maxTextureSize, join, compress, unitScale).
  The asset meta lists triangles per LOD, animations and anything that went wrong (missingFiles, optimizationError).
- model component: animation (clip name or "*"), animationMode loop|once|pingpong|timeline (timeline = driven by
  model.animationTime in a clip), animationSpeed, animationOffset; lodBias (>1 keeps detail longer), cullSize (skip when tiny).
  LODs switch by on-screen size; meshes named *_LOD1, *_LOD2 in your own files are used as LODs too.
- Prefabs: prefab_create turns an object and its children into a reusable prefab (the object becomes its first instance);
  prefab_instantiate places more; edit one instance and prefab_apply it, or prefab_update; prefab_unpack makes an instance
  plain objects again. Objects inside instances have ids "<instanceId>/<prefabObjectId>" in renders but are edited via the prefab.

## GPU instancing and terrain
- "instancer" draws thousands of copies of models, prefabs or built-in plants (prototypes [{type:"model",assetId} |
  {type:"prefab",prefabId} | {type:"plant",plant}]) with per-instance culling, LODs and baked shadow proxies.
  mode "painted": instances_scatter {mode:"surface", terrainObjectId} (brush disc dropped onto a terrain) or {mode:"volume"}
  (fills spheres: debris, floating rocks, fish), instances_add for exact placements, instances_erase, instances_clear.
  mode "volume": count instances scattered in volumeSize, optionally onto terrainObjectId. Animated (skinned) models are
  instanced in one static pose: use separate model objects for characters that must move.
- "terrain": procedural until sculpted. terrain_sculpt (raise|lower|set|smooth|flatten|noise), terrain_paint (texture
  layers, set terrain.layers first: [{name,color,map?,tiling}], max 8), terrain_place set "trees"|"details" (prototypes in
  terrain.trees / terrain.details), terrain_generate (bake the noise settings), terrain_resize, terrain_info (heights at
  points). Points are world positions along a stroke; radius in metres. Every call is one undo step.
- Trees and details stay glued to the surface when it is sculpted later; details are culled beyond detailDistance.

## Performance
- The exported runtime adapts quality to hold 60 fps (resolution, volume resolution, depth of field, bloom); shadow maps,
  noise and static meshes are baked automatically. Nothing to configure for most scenes.
- Keep objects that never move free of animation tracks and motion components: they are then merged into one draw call.
- Fully transparent effects (opacity 0) and dark point/spot lights cost nothing, so animate opacity/intensity instead of
  adding and removing objects. forest.lodDistance overrides the automatic low-detail switch distance.
- render_frame and page_capture render single frames at full quality (no temporal accumulation, no adaptation).
`;

function text(v: unknown) {
  return { content: [{ type: 'text' as const, text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] };
}

function errorResult(e: unknown) {
  const err = e as Error;
  const kind = e instanceof ValidationError ? 'ValidationError' : e instanceof NotFoundError ? 'NotFoundError' : 'Error';
  return { isError: true, content: [{ type: 'text' as const, text: `${kind}: ${err?.message ?? String(e)}` }] };
}

export function createMcpServer(s: Services): McpServer {
  const server = new McpServer(
    { name: 'tukesburry', version: s.version },
    { capabilities: { logging: {} }, instructions: 'Tukesburry 3D website engine. Call engine_guide first for conventions. render_frame returns real rendered images you can inspect.' },
  );
  const eng = () => s.session.engine;
  type Extra = { _meta?: { progressToken?: string | number }; sendNotification: (n: any) => Promise<void> };

  const tool = <Shape extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: Shape,
    handler: (args: z.infer<z.ZodObject<Shape>>, extra: Extra) => unknown | Promise<unknown>,
    annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean },
  ) => {
    server.registerTool(name, { description, inputSchema: shape, annotations }, (async (args: any, extra: any) => {
      try {
        const r = await handler(args, extra);
        if (r && typeof r === 'object' && 'content' in (r as object) && Array.isArray((r as any).content)) return r;
        return text(r ?? { ok: true });
      } catch (e) {
        return errorResult(e);
      }
    }) as any);
  };

  const image = (r: { base64: string; mime: string }, info: unknown) => ({
    content: [
      { type: 'image' as const, data: r.base64, mimeType: r.mime },
      { type: 'text' as const, text: JSON.stringify(info, null, 2) },
    ],
  });

  // ───────────── guide & schema ─────────────
  tool('engine_guide', 'Read first: conventions, workflow and property paths for this engine.', {}, () => GUIDE, { readOnlyHint: true });

  tool(
    'schema_describe',
    'Describe schemas: component types and their fields, material/environment/theme fields, website block types, UI element types, or engine command names (for batch).',
    { category: z.enum(['components', 'material', 'environment', 'theme', 'blocks', 'ui', 'commands', 'all']).default('all'), type: z.string().optional().describe('Restrict to one component/block/ui type') },
    ({ category, type }) => {
      const defs = (rec: Record<string, { label: string; description: string; fields: any[] }>) =>
        Object.fromEntries(Object.entries(rec).filter(([k]) => !type || k === type).map(([k, d]) => [k, { label: d.label, description: d.description, fields: describeFields(d.fields) }]));
      const all: Record<string, unknown> = {
        components: defs(COMPONENTS),
        material: describeFields(MATERIAL_FIELDS),
        environment: describeFields(ENVIRONMENT_FIELDS),
        theme: describeFields(THEME_FIELDS),
        blocks: defs(BLOCKS),
        ui: defs(UI_ELEMENTS),
        commands: COMMANDS,
        easings: EASINGS,
        actions: ACTION_TYPES,
      };
      return category === 'all' ? all : { [category]: all[category] };
    },
    { readOnlyHint: true },
  );

  // ───────────── project ─────────────
  tool('project_create', 'Create a new project folder (project.json + assets/) and open it. template "basic" adds a lit starter scene; "forest" builds a complete atmospheric scroll site (terrain, forests, volumetric fog, smoke, day?night, rain, sound gate) to learn from or adapt.', {
    name: z.string().min(1), dir: z.string().optional().describe('Absolute path, or a folder name under the projects root'), template: z.enum(['basic', 'empty', 'forest']).default('basic'),
  }, ({ name, dir, template }) => s.session.create(name, dir, template));

  tool('project_open', 'Open an existing project folder.', { dir: z.string() }, ({ dir }) => s.session.open(dir));
  tool('project_save', 'Save the open project to disk (atomic write, previous version kept as project.json.bak).', {}, () => s.session.save());
  tool('project_list', 'List projects found in the projects root folder.', {}, async () => ({ root: s.session.projectsRoot, projects: await s.session.listProjects() }), { readOnlyHint: true });
  tool('project_info', 'Summary of the open project: scenes, materials, assets, clips, pages, folder, unsaved state, undo history.', {}, () => ({
    dir: s.session.dir, editorUrl: s.baseUrl() + '/', ...eng().summary(), history: eng().history(), lastSavedAt: s.session.lastSavedAt,
  }), { readOnlyHint: true });
  tool('project_update', 'Rename the project.', { name: z.string() }, (a) => eng().updateProject(a));
  tool('history', 'Undo, redo or list the undo history (shared with the editor).', { action: z.enum(['undo', 'redo', 'list']) }, ({ action }) => {
    if (action === 'undo') return { undone: eng().undo() };
    if (action === 'redo') return { redone: eng().redo() };
    return eng().history();
  });
  tool('validate_project', 'Run integrity, accessibility and performance checks. Returns errors/warnings with locations.', {}, async () => {
    const issues = s.session.dir ? await s.exporter.validate() : eng().validate();
    return { errors: issues.filter((i) => i.severity === 'error').length, warnings: issues.filter((i) => i.severity === 'warning').length, issues };
  }, { readOnlyHint: true });
  tool(
    'batch',
    'Run many engine commands atomically as ONE undoable transaction (all succeed or nothing changes). Each op is {method, args} where method is an engine command (see schema_describe {category:"commands"}); args match the corresponding single tool (e.g. createObject {sceneId,name,transform:{position},components:[{type,props}]}).',
    { operations: z.array(z.object({ method: z.string(), args: z.record(z.string(), z.unknown()).optional() })).min(1).max(500), label: z.string().optional() },
    ({ operations, label }) => ({ results: eng().batch(operations, label ?? `batch (${operations.length})`) }),
  );

  // ───────────── scenes ─────────────
  tool('scene_create', 'Create a scene. template "basic" adds a camera, sun, sky light, ground and cube; "empty" adds nothing.', {
    name: z.string(), id: z.string().optional(), template: z.enum(['basic', 'empty']).default('empty'),
  }, (a) => eng().createScene(a));
  tool('scene_get', 'Scene hierarchy (objects, components, positions), environment settings and active camera.', { sceneId: z.string().optional() }, ({ sceneId }) => eng().sceneTree(sceneId), { readOnlyHint: true });
  tool('scene_update', 'Rename a scene, set its active camera, or make it the default scene.', {
    sceneId: z.string(), name: z.string().optional(), activeCameraId: z.string().nullable().optional(), makeDefault: z.boolean().optional(),
  }, ({ makeDefault, ...a }) => eng().transact('update scene', () => {
    const r = eng().updateScene(a);
    if (makeDefault) eng().setDefaultScene({ sceneId: a.sceneId });
    return r;
  }));
  tool('scene_duplicate', 'Duplicate a scene with all objects (and its clips, remapped).', { sceneId: z.string(), name: z.string().optional() }, (a) => eng().duplicateScene(a));
  tool('scene_delete', 'Delete a scene and its clips. Fails if a page uses it.', { sceneId: z.string() }, (a) => eng().deleteScene(a), { destructiveHint: true });
  tool('environment_update', 'Update scene environment: background (color/gradient/sky/texture), image lighting, fog, tone mapping, exposure, shadows, bloom, depth of field, colour grading, vignette, grain. See schema_describe {category:"environment"}.', {
    sceneId: z.string().optional(), patch: props,
  }, (a) => eng().updateEnvironment(a));

  // ───────────── objects ─────────────
  tool('object_create', 'Create an object with optional components, e.g. components:[{type:"mesh",props:{geometry:"sphere",radius:1,materialId:"mat_x"}}].', {
    sceneId: z.string().optional(), name: z.string().optional(), id: z.string().optional(), parentId: z.string().nullable().optional(),
    position: vec3.optional(), rotation: vec3.optional().describe('degrees'), scale: vec3.optional(), visible: z.boolean().optional(), tags: z.array(z.string()).optional(),
    components: z.array(z.object({ type: z.string(), props: props.optional(), enabled: z.boolean().optional() })).optional(),
  }, ({ position, rotation, scale, ...a }) => eng().createObject({ ...a, transform: { position, rotation, scale } as any }));
  tool('object_get', 'Full object data including components, props and world position.', { objectId: z.string() }, ({ objectId }) => {
    const { scene, object } = eng().findObject(objectId);
    return { sceneId: scene.id, ...object, worldPosition: worldPosition(scene, object), children: scene.objects.filter((o) => o.parentId === object.id).map((o) => o.id) };
  }, { readOnlyHint: true });
  tool('object_update', 'Update name/transform/visibility/tags and component props in one call. components is a map {componentTypeOrId: {prop: value}}.', {
    objectId: z.string(), name: z.string().optional(), position: vec3.optional(), rotation: vec3.optional(), scale: vec3.optional(),
    visible: z.boolean().optional(), enabled: z.boolean().optional(), tags: z.array(z.string()).optional(), components: z.record(z.string(), props).optional(),
  }, ({ position, rotation, scale, ...a }) => eng().updateObject({ ...a, transform: { ...(position && { position }), ...(rotation && { rotation }), ...(scale && { scale }) } as any }));
  tool('object_delete', 'Delete an object and its descendants (animation tracks on them are removed).', { objectId: z.string() }, (a) => eng().deleteObject(a), { destructiveHint: true });
  tool('object_duplicate', 'Duplicate an object with its children.', { objectId: z.string(), name: z.string().optional(), offset: vec3.optional() }, (a) => eng().duplicateObject(a));
  tool('object_reparent', 'Move an object under another parent (null = root). Keeps the world transform by default.', {
    objectId: z.string(), parentId: z.string().nullable(), index: z.number().int().optional(), keepWorldTransform: z.boolean().optional(),
  }, (a) => eng().reparentObject(a));
  tool('object_look_at', 'Rotate an object to face a world point [x,y,z] or another object id (cameras/spots aim -Z, others +Z).', {
    objectId: z.string(), target: z.union([vec3, z.string()]),
  }, (a) => eng().lookAt(a as any));
  tool('objects_find', 'Find objects by name substring, tag or component type.', {
    sceneId: z.string().optional(), name: z.string().optional(), tag: z.string().optional(), component: z.string().optional(),
  }, ({ sceneId, name, tag, component }) => {
    const scenes = sceneId ? [eng().scene(sceneId)] : eng().project.scenes;
    return scenes.flatMap((sc) => sc.objects
      .filter((o) => (!name || o.name.toLowerCase().includes(name.toLowerCase())) && (!tag || o.tags.includes(tag)) && (!component || o.components.some((c) => c.type === component)))
      .map((o) => ({ sceneId: sc.id, id: o.id, name: o.name, components: o.components.map((c) => c.type), position: o.transform.position })));
  }, { readOnlyHint: true });
  tool('component_add', 'Add a component to an object.', { objectId: z.string(), type: z.string(), props: props.optional() }, (a) => eng().addComponent(a));
  tool('component_update', 'Update component props (validated against its schema).', { objectId: z.string(), component: z.string().describe('component type or id'), props: props.optional(), enabled: z.boolean().optional() }, (a) => eng().updateComponent(a));
  tool('component_remove', 'Remove a component.', { objectId: z.string(), component: z.string() }, (a) => eng().removeComponent(a), { destructiveHint: true });

  // ───────────── cameras & lights ─────────────
  tool('camera_create', 'Create a camera. Give position and lookAt for quick framing; props for fov/near/far/projection/path etc.', {
    sceneId: z.string().optional(), name: z.string().optional(), id: z.string().optional(), position: vec3.optional(), rotation: vec3.optional(),
    lookAt: vec3.optional(), fov: z.number().optional(), setActive: z.boolean().optional(), props: props.optional(),
  }, ({ fov, props: p, ...a }) => eng().createCamera({ ...a, props: { ...(p ?? {}), ...(fov !== undefined && { fov }) } }));
  tool('camera_configure', 'Configure a camera numerically in one call: transform, aim, projection, fov, clipping, spline path, path progress, depth-of-field focus, and active state.', {
    cameraId: z.string(), position: vec3.optional(), rotation: vec3.optional(), lookAt: z.union([vec3, z.string()]).optional().describe('one-off aim: rotates the camera now'),
    projection: z.enum(['perspective', 'orthographic']).optional(), fov: z.number().optional(), orthoSize: z.number().optional(), near: z.number().optional(), far: z.number().optional(),
    lookAtMode: z.enum(['none', 'point', 'object', 'path']).optional(), lookAtPoint: vec3.optional(), lookAtObjectId: z.string().nullable().optional(),
    path: z.array(vec3).optional(), pathTargets: z.array(vec3).optional(), pathProgress: z.number().min(0).max(1).optional(), focusDistance: z.number().optional(),
    roll: z.number().optional(), shake: z.number().optional(), setActive: z.boolean().optional(),
  }, ({ cameraId, position, rotation, lookAt, setActive, ...cp }) => eng().transact('configure camera', () => {
    const { scene, object } = eng().findObject(cameraId);
    if (!object.components.some((c) => c.type === 'camera')) throw new ValidationError(`${cameraId} is not a camera`);
    const camProps = Object.fromEntries(Object.entries(cp).filter(([, v]) => v !== undefined));
    eng().updateObject({ objectId: cameraId, transform: { ...(position && { position }), ...(rotation && { rotation }) } as any, components: Object.keys(camProps).length ? { camera: camProps } : undefined });
    if (lookAt) eng().lookAt({ objectId: cameraId, target: lookAt as any });
    if (setActive) eng().setActiveCamera({ sceneId: scene.id, cameraId });
    return eng().findObject(cameraId).object;
  }));
  tool('camera_set_active', 'Make a camera the scene\'s active (rendering) camera.', { sceneId: z.string().optional(), cameraId: z.string() }, (a) => eng().setActiveCamera(a));
  tool('light_create', 'Create a light: directional | point | spot | ambient | hemisphere.', {
    sceneId: z.string().optional(), name: z.string().optional(), id: z.string().optional(), kind: z.enum(['directional', 'point', 'spot', 'ambient', 'hemisphere']),
    position: vec3.optional(), color: z.string().optional(), intensity: z.number().optional(), castShadow: z.boolean().optional(), target: vec3.optional(), groundColor: z.string().optional(), props: props.optional(),
  }, (a) => eng().createLight(a));

  // ───────────── materials ─────────────
  tool('material_create', 'Create a PBR material (standard/physical/basic/shader). props: color, metalness, roughness, emissive, emissiveIntensity, opacity, map (texture asset id)...', {
    name: z.string().optional(), id: z.string().optional(), props: props.optional(),
  }, (a) => eng().createMaterial(a));
  tool('material_update', 'Update material props.', { materialId: z.string(), name: z.string().optional(), props: props.optional() }, (a) => eng().updateMaterial(a));
  tool('material_delete', 'Delete a material (force clears references).', { materialId: z.string(), force: z.boolean().optional() }, (a) => eng().deleteMaterial(a), { destructiveHint: true });
  tool('material_list', 'List materials with their props.', {}, () => eng().project.materials, { readOnlyHint: true });

  // ───────────── assets ─────────────
  tool('asset_import', 'Import a file into the project from a local path or http(s) URL: 3D models (glb, gltf, fbx, obj, dae, stl, ply → converted to an optimised GLB with LODs, animations kept), png/jpg/webp textures, mp3/ogg audio, mp4/webm video, woff2/ttf fonts, glsl shaders, pdf documents.', {
    source: z.string(), name: z.string().optional(), folder: z.string().optional(), id: z.string().optional(),
    optimize: z.object({ lods: z.array(z.number().gt(0).lt(1)).optional(), lodMinTriangles: z.number().int().optional(), maxTextureSize: z.number().int().optional(), compress: z.boolean().optional(), join: z.boolean().optional(), unitScale: z.union([z.number().positive(), z.literal('auto')]).optional() }).optional().describe('model import options'),
  }, (a) => s.session.importAsset(a));
  tool('asset_import_base64', 'Import a file from base64 data (when the agent generated or holds the bytes).', {
    fileName: z.string(), base64: z.string(), name: z.string().optional(), folder: z.string().optional(), id: z.string().optional(),
  }, ({ base64, ...a }) => s.session.importAsset({ ...a, data: Buffer.from(base64, 'base64') }));
  tool('asset_list', 'List assets, optionally by kind or folder.', { kind: z.string().optional(), folder: z.string().optional() }, ({ kind, folder }) =>
    eng().project.assets.filter((a) => (!kind || a.kind === kind) && (folder === undefined || a.folder === folder)), { readOnlyHint: true });
  tool('asset_get', 'Asset metadata and where it is referenced. Images are returned as image content so you can see them.', { assetId: z.string() }, async ({ assetId }) => {
    const a = eng().asset(assetId);
    const info = { ...a, url: `${s.baseUrl()}/project-assets/${a.file}`, references: eng().references(a.id) };
    if (a.kind === 'texture' && a.bytes < 4 * 1024 * 1024 && /\.(png|jpe?g|webp|gif)$/i.test(a.file)) {
      const { readFile } = await import('node:fs/promises');
      const buf = await readFile(s.session.assetPath(a));
      const mime = /\.png$/i.test(a.file) ? 'image/png' : /\.webp$/i.test(a.file) ? 'image/webp' : /\.gif$/i.test(a.file) ? 'image/gif' : 'image/jpeg';
      return image({ base64: buf.toString('base64'), mime }, info);
    }
    return info;
  }, { readOnlyHint: true });
  tool('asset_update', 'Rename an asset or move it to a folder (organisation only; the file stays).', { assetId: z.string(), name: z.string().optional(), folder: z.string().optional() }, (a) => eng().updateAsset(a));
  tool('asset_delete', 'Remove an asset from the project and delete its file (force clears references).', { assetId: z.string(), force: z.boolean().optional() }, async (a) => {
    const r = eng().removeAsset(a);
    await s.session.deleteAssetFile(r.removed);
    return r;
  }, { destructiveHint: true });

  tool('asset_optimize', 'Re-run the model pipeline from the original file (kept under assets/.source): LOD ratios, texture size, compression, unit scale. Returns the new stats (triangles per LOD, draw calls, size).', {
    assetId: z.string(),
    lods: z.array(z.number().gt(0).lt(1)).optional().describe('fraction of triangles per LOD level, e.g. [0.5, 0.2]; [] = no LODs'),
    lodMinTriangles: z.number().int().min(0).optional(), maxTextureSize: z.number().int().min(64).max(8192).optional(),
    compress: z.boolean().optional(), join: z.boolean().optional(), unitScale: z.union([z.number().positive(), z.literal('auto')]).optional().describe('FBX/DAE: metres per source unit ("auto" detects centimetres)'),
  }, ({ assetId, ...options }) => s.session.optimizeModelAsset(assetId, options));

  // ───────────── prefabs ─────────────
  tool('prefab_create', 'Turn an object and its children into a reusable prefab. By default the object becomes an instance of it (keeps its id, name and transform).', {
    objectId: z.string(), name: z.string().optional(), id: z.string().optional(), replace: z.boolean().optional(),
  }, (a) => eng().createPrefab(a));
  tool('prefab_instantiate', 'Place an instance of a prefab in a scene. Editing the prefab (prefab_apply) updates every instance.', {
    prefabId: z.string(), sceneId: z.string().optional(), parentId: z.string().nullable().optional(), name: z.string().optional(), id: z.string().optional(),
    position: vec3.optional(), rotation: vec3.optional(), scale: vec3.optional(),
  }, ({ position, rotation, scale, ...a }) => eng().instantiatePrefab({ ...a, transform: { position, rotation, scale } }));
  tool('prefab_list', 'List prefabs with their objects and instance counts.', {}, () =>
    eng().project.prefabs.map((p) => ({ id: p.id, name: p.name, objects: p.objects.map((o) => ({ id: o.id, name: o.name, components: o.components.map((c) => c.type) })), instances: eng().project.scenes.reduce((n, sc) => n + sc.objects.filter((o) => o.prefabId === p.id).length, 0) })), { readOnlyHint: true });
  tool('prefab_unpack', 'Turn a prefab instance into ordinary objects (to edit them one by one).', { objectId: z.string() }, (a) => eng().unpackPrefab(a));
  tool('prefab_apply', 'Overwrite a prefab with an object subtree (e.g. after unpacking and editing). Every instance updates.', { objectId: z.string(), prefabId: z.string(), replace: z.boolean().optional() }, (a) => eng().applyPrefab(a));
  tool('prefab_update', 'Rename a prefab.', { prefabId: z.string(), name: z.string() }, (a) => eng().updatePrefab(a));
  tool('prefab_delete', 'Delete a prefab (force unpacks its instances first).', { prefabId: z.string(), force: z.boolean().optional() }, (a) => eng().deletePrefab(a), { destructiveHint: true });

  // ───────────── terrain ─────────────
  const pts = z.array(vec3).min(1).describe('brush positions (a stroke); world space unless space:"local". y is ignored for terrain brushes');
  const brush = {
    radius: z.number().positive(), strength: z.number().optional().describe('raise/lower/noise: metres per dab; set/smooth/flatten: 0..1 blend'),
    hardness: z.number().min(0).max(1).optional().describe('0 = soft falloff, 1 = hard edge'), spacing: z.number().positive().optional().describe('dab spacing as a fraction of the radius (default 0.25)'),
    space: z.enum(['world', 'local']).optional(),
  };
  tool('terrain_info', 'Terrain size, resolution, height range, layer/tree/detail counts, and optional height/normal samples at world points.', { objectId: z.string(), samples: z.array(vec3).optional() }, ({ objectId, samples }) => s.session.data.terrainInfo(objectId, samples), { readOnlyHint: true });
  tool('terrain_generate', 'Bake the procedural generator into an editable heightmap (optionally with new noise props / resolution). Sculpting does this automatically.', {
    objectId: z.string(), resolution: z.number().int().min(8).max(1024).optional(), noise: props.optional().describe('terrain props to set first: height, noiseScale, octaves, ridge, seed, flattenRadius...'),
  }, (a) => s.session.data.terrainGenerate(a));
  tool('terrain_resize', 'Resample the heightmap to another resolution (cells per side).', { objectId: z.string(), resolution: z.number().int().min(8).max(1024) }, (a) => s.session.data.terrainResize(a));
  tool('terrain_sculpt', 'Sculpt brush stroke: raise, lower, set (to target height), smooth, flatten (to the height under the first point), noise.', {
    objectId: z.string(), op: z.enum(['raise', 'lower', 'set', 'smooth', 'flatten', 'noise']), points: pts, ...brush,
    target: z.number().optional().describe('set/flatten: world height'), noiseScale: z.number().positive().optional(), seed: z.number().optional(),
  }, (a) => s.session.data.terrainSculpt(a as any));
  tool('terrain_paint', 'Texture brush: paints layer N of terrain.layers (set layers first: [{name, color, map?, tiling}]).', {
    objectId: z.string(), layer: z.number().int().min(0).max(7), points: pts, ...brush,
  }, (a) => s.session.data.terrainPaint(a as any));
  tool('terrain_place', 'Tree / detail brush: scatter prototype N of terrain.trees or terrain.details around the points (or erase). Instances always follow the terrain surface.', {
    objectId: z.string(), set: z.enum(['trees', 'details']), prototype: z.number().int().describe('index; with erase, -1 = all'), points: pts, radius: z.number().positive(),
    density: z.number().positive().optional().describe('per 100 m² per dab'), spacing: z.number().min(0).optional().describe('minimum distance between instances (m)'),
    scaleMin: z.number().positive().optional(), scaleMax: z.number().positive().optional(), randomYaw: z.boolean().optional(), seed: z.number().optional(),
    maxSlope: z.number().min(0).max(90).optional(), erase: z.boolean().optional(), space: z.enum(['world', 'local']).optional(),
  }, (a) => s.session.data.terrainPlace(a as any));

  // ───────────── GPU instancing ─────────────
  tool('instances_add', 'Add explicit instances to a painted instancer (models/prefabs/plants drawn with GPU instancing, culling and LODs).', {
    objectId: z.string(), space: z.enum(['world', 'local']).optional(),
    instances: z.array(z.object({ position: vec3, yaw: z.number().optional().describe('degrees'), scale: z.union([z.number(), vec3]).optional(), prototype: z.number().int().optional(), normal: vec3.optional(), align: z.number().min(0).max(1).optional() })).min(1),
  }, (a) => s.session.data.instancesAdd(a as any));
  tool('instances_scatter', 'Brush scatter into a painted instancer: "surface" drops instances onto a terrain inside the brush disc; "volume" fills spheres around the points (floating debris, underwater plants...).', {
    objectId: z.string(), mode: z.enum(['surface', 'volume']), points: pts, radius: z.number().positive(), terrainObjectId: z.string().optional(),
    density: z.number().positive().optional().describe('surface: per 100 m² per dab; volume: per 1000 m³ per dab'), spacing: z.number().min(0).optional(),
    scaleMin: z.number().positive().optional(), scaleMax: z.number().positive().optional(), randomYaw: z.boolean().optional(), alignToNormal: z.number().min(0).max(1).optional(),
    prototype: z.number().int().optional(), seed: z.number().optional(), maxSlope: z.number().min(0).max(90).optional(), space: z.enum(['world', 'local']).optional(),
  }, (a) => s.session.data.instancesScatter(a as any));
  tool('instances_erase', 'Erase painted instances near the points (cylinder by default; ignoreHeight:false for spheres).', {
    objectId: z.string(), points: pts, radius: z.number().positive(), prototype: z.number().int().optional(), ignoreHeight: z.boolean().optional(), space: z.enum(['world', 'local']).optional(),
  }, (a) => s.session.data.instancesErase(a as any), { destructiveHint: true });
  tool('instances_clear', 'Remove every painted instance of an instancer.', { objectId: z.string() }, (a) => s.session.data.instancesClear(a), { destructiveHint: true });
  tool('instances_info', 'Instance count (per prototype) of an instancer.', { objectId: z.string() }, (a) => s.session.data.instancesInfo(a), { readOnlyHint: true });

  // ───────────── animation ─────────────
  tool('animation_clip_create', 'Create an animation clip for a scene.', { sceneId: z.string().optional(), name: z.string(), id: z.string().optional(), duration: z.number().positive(), loop: z.boolean().optional() }, (a) => eng().createClip(a));
  tool('animation_clip_update', 'Rename a clip or change duration/loop.', { clipId: z.string(), name: z.string().optional(), duration: z.number().positive().optional(), loop: z.boolean().optional() }, (a) => eng().updateClip(a));
  tool('animation_clip_delete', 'Delete a clip.', { clipId: z.string() }, (a) => eng().deleteClip(a), { destructiveHint: true });
  tool('animation_get', 'Full clip: tracks and keyframes.', { clipId: z.string() }, ({ clipId }) => eng().clip(clipId), { readOnlyHint: true });
  tool('animation_set_track', 'Create or replace the keyframes of one animated property. property examples: position, rotation, camera.fov, camera.pathProgress, light.intensity, material.emissiveIntensity, ($env) fogDensity, ($scene) activeCameraId.', {
    clipId: z.string(), objectId: z.string().describe('object id, "$env" or "$scene"'), property: z.string(), keyframes: z.array(keyframe),
  }, (a) => eng().setTrack(a as any));
  tool('animation_add_keyframe', 'Add or replace one keyframe (same time replaces).', {
    clipId: z.string(), objectId: z.string(), property: z.string(), time: z.number().min(0), value: keyValue, easing: z.enum(EASINGS as [string, ...string[]]).optional(),
  }, (a) => eng().addKeyframe(a as any));
  tool('animation_remove', 'Remove a whole track, or one keyframe when keyframeIndex is given.', { clipId: z.string(), trackId: z.string(), keyframeIndex: z.number().int().optional() }, ({ clipId, trackId, keyframeIndex }) =>
    keyframeIndex === undefined ? eng().removeTrack({ clipId, trackId }) : eng().removeKeyframe({ clipId, trackId, index: keyframeIndex }), { destructiveHint: true });
  tool('animation_sample', 'Evaluate a clip at a time and return every animated value (numeric preview without rendering).', { clipId: z.string(), time: z.number() }, ({ clipId, time }) => sampleClip(eng().clip(clipId), time), { readOnlyHint: true });

  // ───────────── rendering ─────────────
  tool('render_frame', 'Render a real stillframe from a scene camera (same WebGL renderer + post-processing as the exported site) and return the image. Optionally at a clip time or progress. Saved under <project>/renders/.', {
    sceneId: z.string().optional(), cameraId: z.string().optional().describe('defaults to the scene active camera'), width: z.number().int().optional(), height: z.number().int().optional(),
    clipId: z.string().optional(), time: z.number().optional(), progress: z.number().min(0).max(1).optional(), ambientTime: z.number().optional().describe('time for particles/ambient motion'),
    quality: quality.optional(), format: z.enum(['png', 'jpeg', 'webp']).optional(), name: z.string().optional(),
  }, async (a) => {
    const r = await s.renderer.frame(a);
    return image(r, { file: r.file, width: r.width, height: r.height, ...r.info });
  }, { readOnlyHint: true });
  tool('render_contact_sheet', 'Render N evenly spaced frames of a clip into one labelled grid image to review camera motion and animation.', {
    clipId: z.string(), frames: z.number().int().min(1).max(36).optional(), columns: z.number().int().min(1).max(8).optional(), width: z.number().int().optional(), height: z.number().int().optional(), cameraId: z.string().optional(), quality: quality.optional(),
  }, async (a) => {
    const r = await s.renderer.sheet(a);
    return image(r, { file: r.file, times: r.times, ...r.info });
  }, { readOnlyHint: true });
  tool('render_list', 'List saved renders and page captures.', {}, () => s.renderer.listRenders(), { readOnlyHint: true });
  tool('render_get', 'Retrieve a previously saved render image by file path or name.', { file: z.string() }, async ({ file }) => {
    const r = await s.renderer.readRender(file);
    return image(r, { file: r.file });
  }, { readOnlyHint: true });

  // ───────────── website ─────────────
  tool('site_get', 'Website structure: settings, theme, navigation, pages with sections and blocks, UI components.', { pageId: z.string().optional().describe('return only this page in full') }, ({ pageId }) => {
    if (pageId) return eng().page(pageId);
    const site = eng().project.site;
    return { ...site, pages: site.pages.map((p) => ({ ...p, sections: p.sections.map((x) => ({ id: x.id, slug: x.slug, title: x.title, range: x.range, layout: x.layout, blocks: x.blocks.map((b) => ({ id: b.id, type: b.type })) })), overlay: p.overlay.map((e) => ({ id: e.id, name: e.name, type: e.type })) })) };
  }, { readOnlyHint: true });
  tool('site_update', 'Site title, description, language, author, home page, theme (fonts, colours, panel style) and navigation [{label, action:{type,target}}].', {
    title: z.string().optional(), description: z.string().optional(), lang: z.string().optional(), author: z.string().optional(), homePageId: z.string().nullable().optional(),
    theme: props.optional(), nav: z.array(z.object({ label: z.string(), action })).optional(),
  }, (a) => eng().updateSite(a as any));
  const pageShape = {
    title: z.string().optional(), slug: z.string().optional(), description: z.string().optional(), summary: z.string().optional(), tags: z.array(z.string()).optional(),
    kind: z.enum(['main', 'project', 'document']).optional(), mode: z.enum(['scroll', 'explore', 'document']).optional(), sceneId: z.string().nullable().optional(),
    clipId: z.string().nullable().optional(), introClipId: z.string().nullable().optional(), scrollLength: z.number().optional().describe('viewport heights of scrolling'), theme: props.optional(),
  };
  tool('page_create', 'Create a website page. kind main|project|document; mode scroll|explore|document; bind a scene and a clip (scroll drives clip time).', { ...pageShape, title: z.string(), id: z.string().optional() }, (a) => eng().createPage(a as any));
  tool('page_update', 'Update page settings.', { pageId: z.string(), ...pageShape }, (a) => eng().updatePage(a as any));
  tool('page_delete', 'Delete a page.', { pageId: z.string() }, (a) => eng().deletePage(a), { destructiveHint: true });
  const blockIn = z.object({ type: z.string(), props: props.optional(), id: z.string().optional() });
  const sectionShape = {
    title: z.string().optional(), slug: z.string().optional(), navLabel: z.string().optional(), range: vec2.optional().describe('scroll progress [start,end]'),
    layout: z.enum(['left', 'right', 'center', 'wide', 'full']).optional(), panel: z.enum(['none', 'glass', 'solid']).optional(), cameraId: z.string().nullable().optional(),
  };
  tool('section_create', 'Add a section to a page, optionally with blocks [{type:"heading",props:{text,level:"1"}}, {type:"text",props:{text}}...]. See schema_describe {category:"blocks"}.', {
    pageId: z.string(), ...sectionShape, title: z.string(), index: z.number().int().optional(), id: z.string().optional(), blocks: z.array(blockIn).optional(),
  }, (a) => eng().createSection(a as any));
  tool('section_update', 'Update a section (title, range, layout, panel style, camera).', { sectionId: z.string(), ...sectionShape }, (a) => eng().updateSection(a as any));
  tool('section_delete', 'Delete a section.', { sectionId: z.string() }, (a) => eng().deleteSection(a), { destructiveHint: true });
  tool('section_move', 'Reorder a section.', { sectionId: z.string(), index: z.number().int() }, (a) => eng().moveSection(a));
  tool('block_add', 'Add a content block to a section.', { sectionId: z.string(), type: z.string(), props: props.optional(), index: z.number().int().optional(), id: z.string().optional() }, (a) => eng().addBlock(a));
  tool('block_update', 'Update block props.', { blockId: z.string(), props }, (a) => eng().updateBlock(a));
  tool('block_delete', 'Delete a block.', { blockId: z.string() }, (a) => eng().deleteBlock(a), { destructiveHint: true });
  tool('block_move', 'Reorder a block, optionally into another section.', { blockId: z.string(), index: z.number().int(), sectionId: z.string().optional() }, (a) => eng().moveBlock(a));
  const uiShape = {
    name: z.string().optional(), parentId: z.string().nullable().optional(), rect: rect.optional().describe('RectTransform: anchorMin/anchorMax/pivot (0..1), offset/size (px)'),
    mobileRect: rect.nullable().optional(), hideOnMobile: z.boolean().optional(), props: props.optional(), visibleRange: vec2.optional(), action: action.optional(),
  };
  tool('ui_element_add', 'Add a UI canvas element to a page overlay (pageId) or a reusable UI component (componentId). Types: panel, text, button, image, progress, sectionTitle, soundToggle, instance.', {
    pageId: z.string().optional(), componentId: z.string().optional(), type: z.string(), id: z.string().optional(), ...uiShape,
  }, (a) => eng().addUIElement(a as any));
  tool('ui_element_update', 'Update a UI element (rect, props, action, visibility range, mobile overrides).', { elementId: z.string(), ...uiShape }, (a) => eng().updateUIElement(a as any));
  tool('ui_element_delete', 'Delete a UI element and its children.', { elementId: z.string() }, (a) => eng().deleteUIElement(a), { destructiveHint: true });
  tool('ui_component_create', 'Create a reusable UI component with exposed params ({{param}} placeholders in text/labels).', {
    name: z.string(), id: z.string().optional(), params: z.array(z.object({ key: z.string(), default: z.string().optional() })).optional(), size: vec2.optional(),
  }, (a) => eng().createUIComponent(a));
  tool('ui_component_update', 'Update a UI component definition.', { componentId: z.string(), name: z.string().optional(), params: z.array(z.object({ key: z.string(), default: z.string().optional() })).optional(), size: vec2.optional() }, (a) => eng().updateUIComponent(a));
  tool('ui_component_delete', 'Delete a UI component (force clears instances).', { componentId: z.string(), force: z.boolean().optional() }, (a) => eng().deleteUIComponent(a), { destructiveHint: true });
  tool('page_capture', 'Screenshot the composed website page (HTML content + UI overlay + 3D) from the live preview at a scroll progress, desktop or mobile. Use to check layout and readability.', {
    pageId: z.string().optional(), progress: z.number().min(0).max(1).optional(), time: z.number().optional(), width: z.number().int().optional(), height: z.number().int().optional(),
    mobile: z.boolean().optional(), reducedMotion: z.boolean().optional(), fullPage: z.boolean().optional(),
  }, async (a) => {
    const site = eng().project.site;
    const page = a.pageId ? eng().page(a.pageId) : site.pages.find((p) => p.id === site.homePageId);
    if (!page) throw new ValidationError('No page to capture; create one with page_create');
    const url = `${s.baseUrl()}/preview/${page.slug}/?capture=1&progress=${a.progress ?? 0}&time=${a.time ?? 0}`;
    const r = await s.renderer.capturePage({ url, width: a.width, height: a.height, mobile: a.mobile, reducedMotion: a.reducedMotion, fullPage: a.fullPage, name: `page-${page.slug}` });
    return image(r, { file: r.file, ...r.info });
  }, { readOnlyHint: true });
  tool('preview_url', 'URLs for the live website preview and the editor (open in any browser).', { pageId: z.string().optional() }, ({ pageId }) => {
    const p = pageId ? eng().page(pageId) : undefined;
    return { editor: `${s.baseUrl()}/`, preview: `${s.baseUrl()}/preview/${p ? p.slug + '/' : ''}`, exported: `${s.baseUrl()}/exported/` };
  }, { readOnlyHint: true });

  // ───────────── export ─────────────
  tool('export_configure', 'Export settings: outDir, siteUrl, poster, maxDpr, mobileDpr, shadowsOnMobile, postOnMobile, budgets (budgetTriangles, budgetDownloadMB, budgetTextureSize, budgetLights).', { settings: props }, ({ settings }) => eng().updateExportSettings(settings as any));
  tool('export_build', 'Build the deployable static website: validates, optimises referenced images, renders poster frames, writes semantic HTML per page, runtime bundle and a performance report. Returns the report.', {
    force: z.boolean().optional().describe('build even with validation errors'), posters: z.boolean().optional(),
  }, async (a, extra) => {
    const token = extra?._meta?.progressToken;
    const r = await s.exporter.build({
      ...a,
      onProgress: (p) => {
        if (token !== undefined) extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: Math.round(p.progress * 100), total: 100, message: `${p.stage}${p.message ? ': ' + p.message : ''}` } }).catch(() => undefined);
      },
    });
    return { ...r, issues: r.issues.filter((i) => i.severity !== 'info') };
  });
  tool('export_validate', 'Validate the project for export without building.', {}, async () => {
    const issues = await s.exporter.validate();
    return { ok: !issues.some((i) => i.severity === 'error'), issues };
  }, { readOnlyHint: true });
  tool('export_report', 'The last build report (sizes, per-page scene stats, warnings).', {}, () => s.exporter.lastReport ?? { message: 'No build yet' }, { readOnlyHint: true });
  tool('export_files', 'List generated files with sizes.', {}, async () => ({ outDir: s.session.dir ? s.exporter.outDir() : null, files: await s.exporter.files() }), { readOnlyHint: true });
  tool('export_read_file', 'Read a generated text file (html/json/js) from the export folder.', { path: z.string() }, ({ path }) => s.exporter.readFile(path), { readOnlyHint: true });
  tool('export_test', 'Test the exported static site in real headless browsers (desktop, mobile, reduced motion, JavaScript disabled), served only from the export folder. Reports errors, failed requests, timings and screenshots.', {
    pages: z.array(z.string()).optional(),
  }, async (a) => {
    const r = await s.exporter.test(a);
    const { screenshots, ...rest } = r;
    return {
      content: [
        { type: 'text' as const, text: JSON.stringify(rest, null, 2) },
        ...screenshots.slice(0, 8).flatMap((sh) => [{ type: 'text' as const, text: sh.label }, { type: 'image' as const, data: sh.base64, mimeType: 'image/jpeg' }]),
      ],
    };
  }, { readOnlyHint: true });

  // ───────────── resources ─────────────
  server.registerResource('guide', 'tukesburry://guide', { description: 'Engine conventions and workflow', mimeType: 'text/markdown' }, async (uri) => ({ contents: [{ uri: uri.href, text: GUIDE, mimeType: 'text/markdown' }] }));
  server.registerResource('project', 'tukesburry://project', { description: 'Full live project document (JSON)', mimeType: 'application/json' }, async (uri) => ({ contents: [{ uri: uri.href, text: JSON.stringify(eng().toJSON(), null, 2), mimeType: 'application/json' }] }));
  server.registerResource('schemas', 'tukesburry://schemas', { description: 'All component/material/environment/block/UI schemas', mimeType: 'application/json' }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify({ components: Object.fromEntries(Object.entries(COMPONENTS).map(([k, d]) => [k, describeFields(d.fields)])), material: describeFields(MATERIAL_FIELDS), environment: describeFields(ENVIRONMENT_FIELDS), theme: describeFields(THEME_FIELDS), blocks: Object.fromEntries(Object.entries(BLOCKS).map(([k, d]) => [k, describeFields(d.fields)])), ui: Object.fromEntries(Object.entries(UI_ELEMENTS).map(([k, d]) => [k, describeFields(d.fields)])) }, null, 2) }],
  }));

  return server;
}
