/**
 * Declarative registry for every schema-driven thing in a project:
 * object components, materials, scene environment, site theme, website
 * blocks and UI canvas elements. The inspector, MCP schema tool and
 * validators all read from here, so adding a type in one place surfaces it everywhere.
 */
import type { Field } from './fields';
import { ACTION_TYPES } from './types';

export interface TypeDef {
  type: string;
  label: string;
  category: string;
  description: string;
  fields: Field[];
}

const actionFields = (prefix = 'action'): Field[] => [
  { key: `${prefix}Type`, kind: 'enum', options: ACTION_TYPES, default: 'none', help: 'What happens on click.' },
  { key: `${prefix}Target`, kind: 'string', default: '', help: 'pageId / sectionId / url / clipId / scroll progress / objectId depending on the action type.' },
];

// ───────────────────────────── Components ─────────────────────────────

export const COMPONENTS: Record<string, TypeDef> = {
  mesh: {
    type: 'mesh',
    label: 'Mesh',
    category: 'Rendering',
    description: 'Procedural geometry rendered with a material.',
    fields: [
      { key: 'geometry', kind: 'enum', default: 'box', options: ['box', 'sphere', 'plane', 'cylinder', 'cone', 'torus', 'torusKnot', 'icosahedron', 'octahedron', 'capsule', 'ring', 'circle'] },
      { key: 'size', kind: 'vec3', default: [1, 1, 1], help: 'Box width/height/depth; plane uses x and y.' },
      { key: 'radius', kind: 'number', default: 0.5, min: 0, help: 'Sphere/cylinder/cone/torus/capsule/ring/circle radius.' },
      { key: 'height', kind: 'number', default: 1, min: 0, help: 'Cylinder/cone/capsule height.' },
      { key: 'tube', kind: 'number', default: 0.15, min: 0, help: 'Torus tube radius or ring inner radius.' },
      { key: 'segments', kind: 'number', default: 32, min: 3, max: 256, step: 1 },
      { key: 'detail', kind: 'number', default: 0, min: 0, max: 6, step: 1, help: 'Icosahedron/octahedron subdivision.' },
      { key: 'materialId', kind: 'ref', refType: 'material', default: null },
      { key: 'castShadow', kind: 'boolean', default: true },
      { key: 'receiveShadow', kind: 'boolean', default: true },
    ],
  },
  model: {
    type: 'model',
    label: 'Model',
    category: 'Rendering',
    description: 'An imported 3D model (glTF/GLB, or FBX/OBJ/DAE/STL/PLY converted to GLB on import) with embedded animations and automatic LODs.',
    fields: [
      { key: 'assetId', kind: 'ref', refType: 'asset', assetKind: 'model', default: null },
      { key: 'materialOverrideId', kind: 'ref', refType: 'material', default: null, help: 'Replace every material in the model.' },
      { key: 'animation', kind: 'string', default: '', help: 'Embedded animation to play ("" = none, "*" = first). Names are listed in the asset (asset_get).' },
      { key: 'animationMode', kind: 'enum', default: 'loop', options: ['loop', 'once', 'pingpong', 'timeline'], help: '"timeline": the animation follows animationTime, which you can keyframe (e.g. scroll-driven).' },
      { key: 'animationSpeed', kind: 'number', default: 1, min: 0, max: 10 },
      { key: 'animationTime', kind: 'number', default: 0, min: 0, help: 'Seconds into the animation for animationMode "timeline" (animatable).' },
      { key: 'animationOffset', kind: 'number', default: 0, help: 'Start offset in seconds (desynchronises copies of the same model).' },
      { key: 'castShadow', kind: 'boolean', default: true },
      { key: 'receiveShadow', kind: 'boolean', default: true },
      { key: 'lodBias', kind: 'number', default: 1, min: 0.1, max: 10, help: 'Multiplies the LOD switch distances (>1 keeps detail longer).' },
      { key: 'cullSize', kind: 'number', default: 0.004, min: 0, max: 0.5, help: 'Hide the model when it covers less than this fraction of the view height (0 = never).' },
    ],
  },
  text: {
    type: 'text',
    label: '3D Text',
    category: 'Rendering',
    description: 'Typography rendered on a plane inside the 3D world.',
    fields: [
      { key: 'text', kind: 'string', default: 'Text', multiline: true },
      { key: 'height', kind: 'number', default: 0.4, min: 0.01, help: 'World-space height of one text line.' },
      { key: 'color', kind: 'color', default: '#ffffff' },
      { key: 'font', kind: 'enum', default: 'display', options: ['display', 'body', 'mono'] },
      { key: 'weight', kind: 'enum', default: '600', options: ['300', '400', '500', '600', '700', '800'] },
      { key: 'align', kind: 'enum', default: 'center', options: ['left', 'center', 'right'] },
      { key: 'letterSpacing', kind: 'number', default: 0, min: -0.2, max: 1 },
      { key: 'opacity', kind: 'number', default: 1, min: 0, max: 1 },
      { key: 'glow', kind: 'number', default: 1, min: 0, max: 20, help: 'Brightness multiplier (values > 1 bloom).' },
      { key: 'billboard', kind: 'boolean', default: false, help: 'Always face the camera.' },
    ],
  },
  path: {
    type: 'path',
    label: 'Path / Tube',
    category: 'Rendering',
    description: 'A smooth tube along control points. Animate "progress" to draw it.',
    fields: [
      { key: 'points', kind: 'vec3list', default: [[0, 0, 0], [1, 0.5, -1], [2, 0, -2]] },
      { key: 'radius', kind: 'number', default: 0.02, min: 0.001 },
      { key: 'closed', kind: 'boolean', default: false },
      { key: 'progress', kind: 'number', default: 1, min: 0, max: 1 },
      { key: 'materialId', kind: 'ref', refType: 'material', default: null },
      { key: 'color', kind: 'color', default: '#ffffff', help: 'Used when no material is assigned (unlit).' },
      { key: 'glow', kind: 'number', default: 2, min: 0, max: 20 },
      { key: 'segments', kind: 'number', default: 200, min: 8, max: 2000, step: 1 },
    ],
  },
  light: {
    type: 'light',
    label: 'Light',
    category: 'Lighting',
    description: 'Directional, point, spot, ambient or hemisphere light.',
    fields: [
      { key: 'kind', kind: 'enum', default: 'point', options: ['directional', 'point', 'spot', 'ambient', 'hemisphere'] },
      { key: 'color', kind: 'color', default: '#ffffff' },
      { key: 'intensity', kind: 'number', default: 1, min: 0 },
      { key: 'groundColor', kind: 'color', default: '#202020', help: 'Hemisphere only.' },
      { key: 'distance', kind: 'number', default: 0, min: 0, help: 'Point/spot range, 0 = infinite.' },
      { key: 'decay', kind: 'number', default: 2, min: 0 },
      { key: 'angle', kind: 'number', default: 35, min: 1, max: 89, help: 'Spot cone angle in degrees.' },
      { key: 'penumbra', kind: 'number', default: 0.3, min: 0, max: 1 },
      { key: 'target', kind: 'vec3', default: [0, 0, 0], help: 'World point aimed at by directional/spot lights.' },
      { key: 'castShadow', kind: 'boolean', default: false },
      { key: 'shadowBias', kind: 'number', default: -0.0005 },
      { key: 'shadowArea', kind: 'number', default: 10, min: 1, help: 'Directional shadow camera half-size.' },
    ],
  },
  camera: {
    type: 'camera',
    label: 'Camera',
    category: 'Camera',
    description: 'A scene camera. Optionally aims at a point/object and/or travels along a spline path.',
    fields: [
      { key: 'projection', kind: 'enum', default: 'perspective', options: ['perspective', 'orthographic'] },
      { key: 'fov', kind: 'number', default: 50, min: 1, max: 170, help: 'Vertical field of view in degrees.' },
      { key: 'orthoSize', kind: 'number', default: 5, min: 0.01, help: 'Half the vertical view height for orthographic cameras.' },
      { key: 'near', kind: 'number', default: 0.1, min: 0.0001 },
      { key: 'far', kind: 'number', default: 500, min: 0.01 },
      { key: 'aspect', kind: 'number', default: 0, min: 0, help: '0 = use viewport aspect.' },
      { key: 'lookAtMode', kind: 'enum', default: 'none', options: ['none', 'point', 'object', 'path'], help: 'none = use rotation; path = look along pathTargets.' },
      { key: 'lookAtPoint', kind: 'vec3', default: [0, 0, 0] },
      { key: 'lookAtObjectId', kind: 'ref', refType: 'object', default: null },
      { key: 'roll', kind: 'number', default: 0, help: 'Roll in degrees applied after look-at.' },
      { key: 'path', kind: 'vec3list', default: [], help: 'World-space spline control points. When ≥2 points, position follows the path.' },
      { key: 'pathTargets', kind: 'vec3list', default: [], help: 'Spline of look-at points sampled with the same progress (lookAtMode "path").' },
      { key: 'pathProgress', kind: 'number', default: 0, min: 0, max: 1 },
      { key: 'focusDistance', kind: 'number', default: 8, min: 0.01, help: 'Depth-of-field focus distance when DOF is enabled.' },
      { key: 'shake', kind: 'number', default: 0, min: 0, max: 1, help: 'Subtle handheld motion amount.' },
      { key: 'portraitFit', kind: 'boolean', default: true, help: 'On portrait screens, widen the vertical FOV so framing designed for landscape still fits.' },
    ],
  },
  particles: {
    type: 'particles',
    label: 'Particles',
    category: 'Effects',
    description: 'GPU-light ambient particles (dust, fireflies, stars).',
    fields: [
      { key: 'count', kind: 'number', default: 400, min: 1, max: 50000, step: 1 },
      { key: 'area', kind: 'vec3', default: [10, 5, 10] },
      { key: 'size', kind: 'number', default: 0.05, min: 0.001 },
      { key: 'color', kind: 'color', default: '#ffffff' },
      { key: 'opacity', kind: 'number', default: 0.8, min: 0, max: 1 },
      { key: 'speed', kind: 'number', default: 0.2, min: 0 },
      { key: 'glow', kind: 'number', default: 1.5, min: 0, max: 20 },
      { key: 'seed', kind: 'number', default: 1, step: 1 },
    ],
  },
  scatter: {
    type: 'scatter',
    label: 'Scatter (instancing)',
    category: 'Rendering',
    description: 'Draws the object mesh many times in one draw call.',
    fields: [
      { key: 'count', kind: 'number', default: 100, min: 1, max: 100000, step: 1 },
      { key: 'area', kind: 'vec3', default: [20, 0, 20] },
      { key: 'scaleMin', kind: 'number', default: 0.5, min: 0 },
      { key: 'scaleMax', kind: 'number', default: 1.5, min: 0 },
      { key: 'randomRotation', kind: 'boolean', default: true },
      { key: 'seed', kind: 'number', default: 1, step: 1 },
    ],
  },
  instancer: {
    type: 'instancer',
    label: 'GPU Instancer',
    category: 'Rendering',
    description:
      'Draws many copies of models, prefabs or plants with GPU instancing, per-instance culling and LODs. "painted": instances placed with brushes (instances_paint / Scene view brush) and stored in a data asset. "volume": scattered procedurally inside a box, optionally snapped onto a terrain.',
    fields: [
      { key: 'prototypes', kind: 'json', default: [], help: 'What to draw: [{type:"model",assetId} | {type:"prefab",prefabId} | {type:"plant",plant:"pine|fir|broadleaf|dead|rock|grass",color?,trunkColor?}]. Instances reference these by index.' },
      { key: 'mode', kind: 'enum', default: 'painted', options: ['painted', 'volume'] },
      { key: 'data', kind: 'ref', refType: 'asset', assetKind: 'data', default: null, help: 'Painted instances (written by the brush tools; leave alone).' },
      { key: 'volumeSize', kind: 'vec3', default: [20, 4, 20], help: 'Volume mode: box size around the object.' },
      { key: 'count', kind: 'number', default: 200, min: 0, max: 200000, step: 1, help: 'Volume mode: instances (split evenly between prototypes).' },
      { key: 'seed', kind: 'number', default: 1, step: 1 },
      { key: 'scaleMin', kind: 'number', default: 0.8, min: 0 },
      { key: 'scaleMax', kind: 'number', default: 1.2, min: 0 },
      { key: 'randomYaw', kind: 'boolean', default: true },
      { key: 'terrainObjectId', kind: 'ref', refType: 'object', default: null, help: 'Volume mode: drop instances onto this terrain.' },
      { key: 'alignToNormal', kind: 'number', default: 0, min: 0, max: 1, help: 'Volume mode on terrain: tilt instances with the slope.' },
      { key: 'maxSlope', kind: 'number', default: 90, min: 0, max: 90, help: 'Volume mode on terrain: skip slopes steeper than this (degrees).' },
      { key: 'castShadow', kind: 'boolean', default: true },
      { key: 'receiveShadow', kind: 'boolean', default: true },
      { key: 'lodBias', kind: 'number', default: 1, min: 0.1, max: 10 },
      { key: 'cullSize', kind: 'number', default: 0.004, min: 0, max: 0.5, help: 'Skip instances smaller than this fraction of the view height.' },
      { key: 'wind', kind: 'number', default: 0.4, min: 0, max: 3, help: 'Sway for plant prototypes.' },
    ],
  },
  motion: {
    type: 'motion',
    label: 'Ambient Motion',
    category: 'Behaviour',
    description: 'Continuous spin and floating motion (disabled under reduced motion).',
    fields: [
      { key: 'spinAxis', kind: 'vec3', default: [0, 1, 0] },
      { key: 'spinSpeed', kind: 'number', default: 0, help: 'Degrees per second.' },
      { key: 'floatAmplitude', kind: 'number', default: 0, min: 0 },
      { key: 'floatSpeed', kind: 'number', default: 1, min: 0 },
      { key: 'phase', kind: 'number', default: 0 },
    ],
  },
  hotspot: {
    type: 'hotspot',
    label: 'Hotspot',
    category: 'Interaction',
    description: 'Makes an object interactive: an accessible labelled button anchored in 3D.',
    fields: [
      { key: 'label', kind: 'string', default: 'Open' },
      { key: 'description', kind: 'string', default: '' },
      ...actionFields(),
      { key: 'showMarker', kind: 'boolean', default: true },
      { key: 'offset', kind: 'vec3', default: [0, 0.6, 0], help: 'Label offset from the object origin.' },
      { key: 'range', kind: 'vec2', default: [0, 1], help: 'Scroll progress range in which the hotspot is visible.' },
    ],
  },
  fogVolume: {
    type: 'fogVolume',
    label: 'Volumetric Fog',
    category: 'Atmosphere',
    description: 'Ray-marched volumetric fog/smoke inside a box: animated 3D noise, height falloff, light scattering from the sun direction.',
    fields: [
      { key: 'size', kind: 'vec3', default: [20, 6, 20], help: 'Box size in meters (the object scale multiplies it).' },
      { key: 'color', kind: 'color', default: '#c9ccd1' },
      { key: 'density', kind: 'number', default: 0.35, min: 0, max: 5, step: 0.01 },
      { key: 'noiseScale', kind: 'number', default: 0.18, min: 0.001, max: 4, step: 0.005, help: 'Smaller = larger smoke features.' },
      { key: 'noiseStrength', kind: 'number', default: 0.8, min: 0, max: 1, help: '0 = uniform haze, 1 = fully billowing smoke.' },
      { key: 'heightFalloff', kind: 'number', default: 0.6, min: 0, max: 4, help: 'How fast density thins towards the top of the box.' },
      { key: 'edgeFade', kind: 'number', default: 0.25, min: 0, max: 0.5, help: 'Softens the box edges (fraction of the box).' },
      { key: 'wind', kind: 'vec3', default: [0.4, 0.05, 0.15], help: 'Drift speed of the noise field (m/s).' },
      { key: 'lightColor', kind: 'color', default: '#ffffff' },
      { key: 'lightDirection', kind: 'vec3', default: [0.4, 0.8, 0.2], help: 'Direction towards the main light (for forward scattering).' },
      { key: 'scattering', kind: 'number', default: 0.55, min: -0.9, max: 0.95, help: 'Henyey-Greenstein anisotropy: >0 glows towards the light.' },
      { key: 'absorption', kind: 'number', default: 0.6, min: 0, max: 4 },
      { key: 'ambient', kind: 'number', default: 0.7, min: 0, max: 2 },
      { key: 'steps', kind: 'number', default: 48, min: 8, max: 160, step: 1, help: 'Ray-march steps (quality tiers scale this down).' },
      { key: 'opacity', kind: 'number', default: 1, min: 0, max: 1 },
    ],
  },
  smoke: {
    type: 'smoke',
    label: 'Smoke / Mist Sprites',
    category: 'Atmosphere',
    description: 'Soft, camera-facing smoke puffs (cheap volumetric look, works on every device). Use for mist banks, chimney smoke or clouds.',
    fields: [
      { key: 'count', kind: 'number', default: 40, min: 1, max: 2000, step: 1 },
      { key: 'area', kind: 'vec3', default: [16, 2, 16] },
      { key: 'size', kind: 'number', default: 5, min: 0.05, max: 100, help: 'Puff diameter in meters.' },
      { key: 'sizeVariation', kind: 'number', default: 0.5, min: 0, max: 1 },
      { key: 'color', kind: 'color', default: '#d0d3d8' },
      { key: 'opacity', kind: 'number', default: 0.35, min: 0, max: 1 },
      { key: 'speed', kind: 'number', default: 0.15, min: 0, max: 5, help: 'Drift and swirl speed.' },
      { key: 'rise', kind: 'number', default: 0, min: -5, max: 5, help: 'Upward speed (m/s); puffs wrap inside the area.' },

      { key: 'lit', kind: 'boolean', default: true, help: 'Tint by the scene fog/ambient colour.' },
      { key: 'seed', kind: 'number', default: 3, step: 1 },
    ],
  },
  postVolume: {
    type: 'postVolume',
    label: 'Post-process Volume',
    category: 'Atmosphere',
    description: 'Overrides post-processing and fog while the camera is inside the box (with a blend distance), or everywhere when Global. Like Unity\'s Volume.',
    fields: [
      { key: 'global', kind: 'boolean', default: false },
      { key: 'size', kind: 'vec3', default: [10, 10, 10] },
      { key: 'blendDistance', kind: 'number', default: 3, min: 0, help: 'Meters outside the box over which the overrides fade in.' },
      { key: 'weight', kind: 'number', default: 1, min: 0, max: 1 },
      { key: 'priority', kind: 'number', default: 0, step: 1, help: 'Higher priority volumes are applied last.' },
      { key: 'overrides', kind: 'json', default: { exposure: 1, saturation: 1, contrast: 1, vignette: 0.3 }, help: 'Environment fields to override (numbers and colours blend, others switch at 50%).' },
    ],
  },
  lensFlare: {
    type: 'lensFlare',
    label: 'Lens Flare',
    category: 'Atmosphere',
    description: 'Procedural lens flare and glare drawn when this object (e.g. the sun or a lamp) is on screen and not occluded.',
    fields: [
      { key: 'color', kind: 'color', default: '#ffe8c4' },
      { key: 'intensity', kind: 'number', default: 1, min: 0, max: 5 },
      { key: 'size', kind: 'number', default: 0.35, min: 0.01, max: 3, help: 'Glare size relative to the screen height.' },
      { key: 'ghosts', kind: 'number', default: 4, min: 0, max: 8, step: 1, help: 'Ghost reflections along the flare axis. The flare hides automatically when geometry blocks the source.' },
    ],
  },
  weather: {
    type: 'weather',
    label: 'Weather',
    category: 'Atmosphere',
    description: 'Falling rain or snow in a box around the object, with optional lightning flashes (brightens the scene exposure).',
    fields: [
      { key: 'kind', kind: 'enum', default: 'rain', options: ['rain', 'snow'] },
      { key: 'count', kind: 'number', default: 6000, min: 1, max: 100000, step: 1 },
      { key: 'area', kind: 'vec3', default: [40, 25, 40] },
      { key: 'speed', kind: 'number', default: 14, min: 0, max: 60, help: 'Fall speed (m/s); snow ≈ 1.5.' },
      { key: 'color', kind: 'color', default: '#c9d2dc' },
      { key: 'opacity', kind: 'number', default: 0.55, min: 0, max: 1 },
      { key: 'lightning', kind: 'number', default: 0, min: 0, max: 3, help: 'Flash frequency (0 = none, 1 ≈ every 9 s).' },
      { key: 'lightningIntensity', kind: 'number', default: 2.5, min: 0, max: 10, help: 'Exposure boost at the peak of a flash.' },
      { key: 'seed', kind: 'number', default: 21, step: 1 },
    ],
  },
  terrain: {
    type: 'terrain',
    label: 'Terrain',
    category: 'Environment',
    description:
      'Heightfield terrain (Unity-style). Starts procedural (fractal noise); sculpting bakes it into a heightmap. Texture layers are painted into a splatmap; trees and detail objects are painted per prototype and always sit on the surface. Chunked with distance LODs.',
    fields: [
      { key: 'size', kind: 'vec2', default: [120, 120] },
      { key: 'resolution', kind: 'number', default: 160, min: 8, max: 1024, step: 1, help: 'Grid cells per side (heightmap resolution - 1 once sculpted).' },
      { key: 'heightData', kind: 'ref', refType: 'asset', assetKind: 'data', default: null, help: 'Sculpted heightmap (written by terrain_sculpt / the sculpt brushes).' },
      { key: 'layers', kind: 'json', default: [], help: 'Texture layers painted with terrain_paint: [{name, color, map?: textureAssetId, normalMap?, tiling: metres per repeat, roughness?}] (max 8). Empty = height/slope colours.' },
      { key: 'splatData', kind: 'ref', refType: 'asset', assetKind: 'data', default: null, help: 'Painted layer weights (written by the paint brush).' },
      { key: 'trees', kind: 'json', default: [], help: 'Tree prototypes for the tree brush: [{type:"plant",plant:"pine",...} | {type:"model",assetId} | {type:"prefab",prefabId}].' },
      { key: 'treeData', kind: 'ref', refType: 'asset', assetKind: 'data', default: null },
      { key: 'details', kind: 'json', default: [], help: 'Detail prototypes (grass, flowers, pebbles) for the detail brush; same format as trees. No shadows, culled at detailDistance.' },
      { key: 'detailData', kind: 'ref', refType: 'asset', assetKind: 'data', default: null },
      { key: 'detailDistance', kind: 'number', default: 60, min: 1, help: 'Details are not drawn beyond this distance.' },
      { key: 'treeWind', kind: 'number', default: 0.45, min: 0, max: 3 },
      { key: 'lodBias', kind: 'number', default: 1, min: 0.1, max: 10, help: 'Terrain chunk and tree LOD distance multiplier.' },
      { key: 'castShadow', kind: 'boolean', default: false },
      { key: 'height', kind: 'number', default: 14, min: 0, max: 500 },
      { key: 'noiseScale', kind: 'number', default: 0.025, min: 0.0005, max: 1, step: 0.0005 },
      { key: 'octaves', kind: 'number', default: 5, min: 1, max: 8, step: 1 },
      { key: 'ridge', kind: 'number', default: 0.25, min: 0, max: 1, help: 'Blend towards ridged mountains.' },
      { key: 'flattenRadius', kind: 'number', default: 8, min: 0, help: 'Flat area around the object origin (for a building or path).' },
      { key: 'flattenHeight', kind: 'number', default: 0 },
      { key: 'seed', kind: 'number', default: 7, step: 1 },
      { key: 'color', kind: 'color', default: '#4a4f45' },
      { key: 'slopeColor', kind: 'color', default: '#5c5a55', help: 'Colour of steep slopes (rock).' },
      { key: 'peakColor', kind: 'color', default: '#e8e8e8', help: 'Colour above the snow line.' },
      { key: 'snowLine', kind: 'number', default: 0.85, min: 0, max: 1.5, help: 'Fraction of the height where snow starts (>1 = none).' },
      { key: 'roughness', kind: 'number', default: 0.95, min: 0, max: 1 },
      { key: 'materialId', kind: 'ref', refType: 'material', default: null, help: 'Optional material instead of the height/slope colours.' },
      { key: 'receiveShadow', kind: 'boolean', default: true },
    ],
  },
  forest: {
    type: 'forest',
    label: 'Forest / Vegetation',
    category: 'Environment',
    description: 'Instanced procedural trees (pines, firs, broadleaf, dead) or rocks placed on terrain, with wind sway. One draw call per kind.',
    fields: [
      { key: 'kind', kind: 'enum', default: 'pine', options: ['pine', 'fir', 'broadleaf', 'dead', 'rock', 'grass'] },
      { key: 'count', kind: 'number', default: 300, min: 1, max: 20000, step: 1 },
      { key: 'area', kind: 'vec2', default: [100, 100] },
      { key: 'clearRadius', kind: 'number', default: 6, min: 0, help: 'Keep a clearing around the object origin.' },
      { key: 'minHeight', kind: 'number', default: 5, min: 0.05 },
      { key: 'maxHeight', kind: 'number', default: 11, min: 0.05 },
      { key: 'color', kind: 'color', default: '#1e2a22' },
      { key: 'colorVariation', kind: 'number', default: 0.25, min: 0, max: 1 },
      { key: 'trunkColor', kind: 'color', default: '#2b231d' },
      { key: 'terrainObjectId', kind: 'ref', refType: 'object', default: null, help: 'Place on this object\'s Terrain surface.' },
      { key: 'wind', kind: 'number', default: 0.4, min: 0, max: 3, help: 'Sway strength (0 = still).' },
      { key: 'detail', kind: 'enum', default: 'medium', options: ['low', 'medium', 'high'] },
      { key: 'lodDistance', kind: 'number', default: 0, min: 0, help: 'Beyond this distance plants switch to a low-detail mesh (0 = automatic from on-screen size).' },
      { key: 'castShadow', kind: 'boolean', default: true },
      { key: 'seed', kind: 'number', default: 11, step: 1 },
    ],
  },
  stars: {
    type: 'stars',
    label: 'Star Field',
    category: 'Environment',
    description: 'Twinkling stars on a far sphere around the camera. Animate "opacity" for day → night.',
    fields: [
      { key: 'count', kind: 'number', default: 2500, min: 1, max: 50000, step: 1 },
      { key: 'radius', kind: 'number', default: 400, min: 10 },
      { key: 'size', kind: 'number', default: 1.6, min: 0.1, max: 10, help: 'Pixels.' },
      { key: 'color', kind: 'color', default: '#ffffff' },
      { key: 'opacity', kind: 'number', default: 1, min: 0, max: 1 },
      { key: 'minElevation', kind: 'number', default: -5, min: -90, max: 90, help: 'Degrees; stars below this are not generated.' },
      { key: 'twinkle', kind: 'number', default: 0.5, min: 0, max: 1 },
      { key: 'seed', kind: 'number', default: 5, step: 1 },
    ],
  },
  audio: {
    type: 'audio',
    label: 'Audio',
    category: 'Audio',
    description: 'Ambient or positional sound. Starts after the visitor enables sound.',
    fields: [
      { key: 'assetId', kind: 'ref', refType: 'asset', assetKind: 'audio', default: null },
      { key: 'volume', kind: 'number', default: 0.6, min: 0, max: 1 },
      { key: 'loop', kind: 'boolean', default: true },
      { key: 'positional', kind: 'boolean', default: false },
      { key: 'refDistance', kind: 'number', default: 3, min: 0.01 },
      { key: 'range', kind: 'vec2', default: [0, 1], help: 'Scroll range where the sound is audible (fades at edges).' },
    ],
  },
};

// ───────────────────────────── Materials ─────────────────────────────

export const MATERIAL_FIELDS: Field[] = [
  { key: 'type', kind: 'enum', default: 'standard', options: ['standard', 'physical', 'basic', 'shader'] },
  { key: 'color', kind: 'color', default: '#cccccc' },
  { key: 'metalness', kind: 'number', default: 0, min: 0, max: 1 },
  { key: 'roughness', kind: 'number', default: 0.6, min: 0, max: 1 },
  { key: 'emissive', kind: 'color', default: '#000000' },
  { key: 'emissiveIntensity', kind: 'number', default: 1, min: 0 },
  { key: 'opacity', kind: 'number', default: 1, min: 0, max: 1 },
  { key: 'transparent', kind: 'boolean', default: false },
  { key: 'side', kind: 'enum', default: 'front', options: ['front', 'back', 'double'] },
  { key: 'wireframe', kind: 'boolean', default: false },
  { key: 'flatShading', kind: 'boolean', default: false },
  { key: 'map', kind: 'ref', refType: 'asset', assetKind: 'texture', default: null, help: 'Colour texture (image or video asset).' },
  { key: 'normalMap', kind: 'ref', refType: 'asset', assetKind: 'texture', default: null },
  { key: 'roughnessMap', kind: 'ref', refType: 'asset', assetKind: 'texture', default: null },
  { key: 'emissiveMap', kind: 'ref', refType: 'asset', assetKind: 'texture', default: null },
  { key: 'uvScale', kind: 'vec2', default: [1, 1] },
  { key: 'clearcoat', kind: 'number', default: 0, min: 0, max: 1, help: 'Physical only.' },
  { key: 'transmission', kind: 'number', default: 0, min: 0, max: 1, help: 'Physical only (glass). Costly on mobile.' },
  { key: 'ior', kind: 'number', default: 1.5, min: 1, max: 2.333 },
  { key: 'thickness', kind: 'number', default: 0.5, min: 0 },
  { key: 'envMapIntensity', kind: 'number', default: 1, min: 0 },
  { key: 'shaderAssetId', kind: 'ref', refType: 'asset', assetKind: 'shader', default: null, help: 'GLSL fragment shader asset (type "shader").' },
  { key: 'fog', kind: 'boolean', default: true },
  { key: 'depthWrite', kind: 'boolean', default: true },
];

// ───────────────────────────── Environment ─────────────────────────────

export const ENVIRONMENT_FIELDS: Field[] = [
  { key: 'background', kind: 'enum', default: 'color', options: ['color', 'gradient', 'sky', 'texture', 'transparent'] },
  { key: 'backgroundColor', kind: 'color', default: '#0b0d12' },
  { key: 'gradientTop', kind: 'color', default: '#1b2233' },
  { key: 'gradientBottom', kind: 'color', default: '#05060a' },
  { key: 'backgroundTexture', kind: 'ref', refType: 'asset', assetKind: 'texture', default: null, help: 'Equirectangular image.' },
  { key: 'sunElevation', kind: 'number', default: 8, min: -10, max: 90, help: 'Sky background sun elevation in degrees.' },
  { key: 'sunAzimuth', kind: 'number', default: 180, min: 0, max: 360 },
  { key: 'skyTurbidity', kind: 'number', default: 6, min: 0, max: 20 },
  { key: 'environmentLighting', kind: 'enum', default: 'studio', options: ['none', 'studio', 'background'], help: 'Image-based lighting for reflections.' },
  { key: 'environmentIntensity', kind: 'number', default: 0.6, min: 0 },
  { key: 'fog', kind: 'enum', default: 'none', options: ['none', 'linear', 'exp2'] },
  { key: 'fogColor', kind: 'color', default: '#0b0d12' },
  { key: 'fogNear', kind: 'number', default: 5, min: 0 },
  { key: 'fogFar', kind: 'number', default: 60, min: 0 },
  { key: 'fogDensity', kind: 'number', default: 0.03, min: 0 },
  { key: 'heightFog', kind: 'boolean', default: false, help: 'Exponential height fog: thicker in valleys, thinner with altitude (affects every material).' },
  { key: 'heightFogBase', kind: 'number', default: 0, help: 'World Y where height fog is densest.' },
  { key: 'heightFogFalloff', kind: 'number', default: 0.15, min: 0.001, max: 5, help: 'How quickly fog thins with altitude.' },
  { key: 'heightFogNoise', kind: 'number', default: 0.3, min: 0, max: 1, help: 'Animated patchiness of the height fog.' },
  { key: 'fogSun', kind: 'number', default: 0, min: 0, max: 4, help: 'In-scattering glow in the fog towards the sun.' },
  { key: 'fogSunColor', kind: 'color', default: '#fff2d6' },
  { key: 'fogSunDirection', kind: 'vec3', default: [0.3, 0.25, -1] },
  { key: 'toneMapping', kind: 'enum', default: 'agx', options: ['none', 'aces', 'agx', 'neutral', 'cineon'] },
  { key: 'exposure', kind: 'number', default: 1, min: 0 },
  { key: 'shadows', kind: 'boolean', default: true },
  { key: 'bloom', kind: 'boolean', default: false },
  { key: 'bloomStrength', kind: 'number', default: 0.8, min: 0 },
  { key: 'bloomRadius', kind: 'number', default: 0.4, min: 0, max: 1 },
  { key: 'bloomThreshold', kind: 'number', default: 0.85, min: 0 },
  { key: 'dof', kind: 'boolean', default: false, help: 'Depth of field (desktop quality tier only).' },
  { key: 'dofAperture', kind: 'number', default: 0.002, min: 0 },
  { key: 'dofMaxBlur', kind: 'number', default: 0.006, min: 0 },
  { key: 'grading', kind: 'boolean', default: true, help: 'Colour grading, vignette and grain pass.' },
  { key: 'saturation', kind: 'number', default: 1, min: 0, max: 3 },
  { key: 'contrast', kind: 'number', default: 1, min: 0, max: 3 },
  { key: 'brightness', kind: 'number', default: 0, min: -1, max: 1 },
  { key: 'tint', kind: 'color', default: '#ffffff' },
  { key: 'vignette', kind: 'number', default: 0.25, min: 0, max: 1 },
  { key: 'grain', kind: 'number', default: 0.03, min: 0, max: 0.5 },
  { key: 'grainSize', kind: 'number', default: 1, min: 0.5, max: 4, help: 'Film grain size in pixels.' },
  { key: 'monochrome', kind: 'number', default: 0, min: 0, max: 1, help: 'Black-and-white film look.' },
  { key: 'shadowsTint', kind: 'color', default: '#ffffff', help: 'Split toning: colour of the shadows.' },
  { key: 'highlightsTint', kind: 'color', default: '#ffffff', help: 'Split toning: colour of the highlights.' },
  { key: 'chromaticAberration', kind: 'number', default: 0, min: 0, max: 0.02, step: 0.0005 },
  { key: 'wind', kind: 'vec3', default: [1, 0, 0.3], help: 'Global wind direction and strength for vegetation, smoke and fog.' },
];

// ───────────────────────────── Site theme ─────────────────────────────

export const FONT_STACKS: Record<string, string> = {
  grotesk: '"Inter", "Helvetica Neue", Helvetica, Arial, system-ui, sans-serif',
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif',
  serif: '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Times New Roman", serif',
  editorial: '"Didot", "Bodoni 72", "Bodoni MT", "Playfair Display", Georgia, serif',
  mono: 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace',
};

export const THEME_FIELDS: Field[] = [
  { key: 'fontDisplay', kind: 'enum', default: 'grotesk', options: Object.keys(FONT_STACKS) },
  { key: 'fontBody', kind: 'enum', default: 'sans', options: Object.keys(FONT_STACKS) },
  { key: 'fontMono', kind: 'enum', default: 'mono', options: Object.keys(FONT_STACKS) },
  { key: 'fontDisplayAsset', kind: 'ref', refType: 'asset', assetKind: 'font', default: null, help: 'Custom font file used for display text.' },
  { key: 'fontBodyAsset', kind: 'ref', refType: 'asset', assetKind: 'font', default: null },
  { key: 'colorBg', kind: 'color', default: '#07080b' },
  { key: 'colorText', kind: 'color', default: '#eceae4' },
  { key: 'colorMuted', kind: 'color', default: '#9a9a94' },
  { key: 'colorAccent', kind: 'color', default: '#ffb35c' },
  { key: 'colorPanel', kind: 'color', default: '#0c0e13' },
  { key: 'panelOpacity', kind: 'number', default: 0.72, min: 0, max: 1 },
  { key: 'panelBlur', kind: 'number', default: 14, min: 0, max: 60 },
  { key: 'radius', kind: 'number', default: 4, min: 0, max: 40 },
  { key: 'baseSize', kind: 'number', default: 17, min: 12, max: 24 },
  { key: 'headingScale', kind: 'number', default: 1, min: 0.5, max: 2.5 },
  { key: 'displayTracking', kind: 'number', default: -0.02, min: -0.1, max: 0.4 },
  { key: 'measure', kind: 'number', default: 62, min: 30, max: 120, help: 'Max line length in characters.' },
];

// ───────────────────────────── Website blocks ─────────────────────────────

export const BLOCKS: Record<string, TypeDef> = {
  heading: {
    type: 'heading', label: 'Heading', category: 'Text', description: 'Section heading with optional eyebrow.',
    fields: [
      { key: 'text', kind: 'string', default: 'Heading' },
      { key: 'eyebrow', kind: 'string', default: '' },
      { key: 'level', kind: 'enum', default: '2', options: ['1', '2', '3'] },
      { key: 'size', kind: 'enum', default: 'l', options: ['s', 'm', 'l', 'xl', 'display'] },
    ],
  },
  text: {
    type: 'text', label: 'Text', category: 'Text', description: 'Paragraphs. Supports **bold**, *italic*, `code`, [links](url) and blank-line paragraphs.',
    fields: [
      { key: 'text', kind: 'string', default: 'Write something.', multiline: true },
      { key: 'size', kind: 'enum', default: 'm', options: ['s', 'm', 'l'] },
    ],
  },
  image: {
    type: 'image', label: 'Image', category: 'Media', description: 'Responsive image with required alt text.',
    fields: [
      { key: 'assetId', kind: 'ref', refType: 'asset', assetKind: 'texture', default: null },
      { key: 'alt', kind: 'string', default: '' },
      { key: 'caption', kind: 'string', default: '' },
    ],
  },
  video: {
    type: 'video', label: 'Video', category: 'Media', description: 'Video asset or external URL (YouTube/Vimeo are embedded).',
    fields: [
      { key: 'assetId', kind: 'ref', refType: 'asset', assetKind: 'video', default: null },
      { key: 'url', kind: 'string', default: '' },
      { key: 'title', kind: 'string', default: '' },
      { key: 'caption', kind: 'string', default: '' },
      { key: 'autoplay', kind: 'boolean', default: false },
    ],
  },
  gallery: {
    type: 'gallery', label: 'Gallery', category: 'Media', description: 'Grid of images. items: [{ assetId, alt, caption }].',
    fields: [{ key: 'items', kind: 'json', default: [] }],
  },
  list: {
    type: 'list', label: 'List', category: 'Text', description: 'items: string[].',
    fields: [
      { key: 'items', kind: 'json', default: [] },
      { key: 'ordered', kind: 'boolean', default: false },
    ],
  },
  links: {
    type: 'links', label: 'Links', category: 'Navigation', description: 'items: [{ label, url, note? }]. Source code, papers, documents.',
    fields: [{ key: 'items', kind: 'json', default: [] }],
  },
  button: {
    type: 'button', label: 'Button', category: 'Navigation', description: 'Call to action.',
    fields: [{ key: 'label', kind: 'string', default: 'Continue' }, ...actionFields(), { key: 'style', kind: 'enum', default: 'primary', options: ['primary', 'ghost'] }],
  },
  stats: {
    type: 'stats', label: 'Stats', category: 'Text', description: 'items: [{ value, label }].',
    fields: [{ key: 'items', kind: 'json', default: [] }],
  },
  quote: {
    type: 'quote', label: 'Quote', category: 'Text', description: 'Pull quote.',
    fields: [{ key: 'text', kind: 'string', default: '', multiline: true }, { key: 'cite', kind: 'string', default: '' }],
  },
  code: {
    type: 'code', label: 'Code', category: 'Text', description: 'Preformatted code.',
    fields: [{ key: 'code', kind: 'string', default: '', multiline: true }, { key: 'language', kind: 'string', default: '' }, { key: 'caption', kind: 'string', default: '' }],
  },
  timeline: {
    type: 'timeline', label: 'Timeline', category: 'Text', description: 'items: [{ date, title, text }].',
    fields: [{ key: 'items', kind: 'json', default: [] }],
  },
  projectIndex: {
    type: 'projectIndex', label: 'Project index', category: 'Navigation', description: 'Direct links to project pages. pageIds: [] = all project pages.',
    fields: [{ key: 'pageIds', kind: 'json', default: [] }, { key: 'style', kind: 'enum', default: 'list', options: ['list', 'grid'] }],
  },
  callout: {
    type: 'callout', label: 'Callout', category: 'Text', description: 'Highlighted note.',
    fields: [{ key: 'title', kind: 'string', default: '' }, { key: 'text', kind: 'string', default: '', multiline: true }],
  },
  embed: {
    type: 'embed', label: 'Embed', category: 'Media', description: 'Iframe embed (interactive demo, notebook, etc.).',
    fields: [{ key: 'url', kind: 'string', default: '' }, { key: 'title', kind: 'string', default: 'Embedded content' }, { key: 'aspect', kind: 'number', default: 1.777, min: 0.2, max: 5 }],
  },
  divider: { type: 'divider', label: 'Divider', category: 'Layout', description: 'Horizontal rule.', fields: [] },
  spacer: { type: 'spacer', label: 'Spacer', category: 'Layout', description: 'Vertical space.', fields: [{ key: 'size', kind: 'number', default: 4, min: 0, max: 100, help: 'rem' }] },
};

// ───────────────────────────── UI canvas elements ─────────────────────────────

export const UI_ELEMENTS: Record<string, TypeDef> = {
  panel: {
    type: 'panel', label: 'Panel', category: 'Layout', description: 'Container rectangle.',
    fields: [
      { key: 'color', kind: 'color', default: '#0c0e13' },
      { key: 'opacity', kind: 'number', default: 0.6, min: 0, max: 1 },
      { key: 'radius', kind: 'number', default: 6, min: 0 },
      { key: 'blur', kind: 'number', default: 10, min: 0 },
      { key: 'borderColor', kind: 'color', default: '#ffffff' },
      { key: 'borderOpacity', kind: 'number', default: 0.1, min: 0, max: 1 },
    ],
  },
  text: {
    type: 'text', label: 'Text', category: 'Content', description: 'Text label. {{param}} placeholders are filled from component params.',
    fields: [
      { key: 'text', kind: 'string', default: 'Label', multiline: true },
      { key: 'fontSize', kind: 'number', default: 14, min: 6, max: 400 },
      { key: 'font', kind: 'enum', default: 'body', options: ['display', 'body', 'mono'] },
      { key: 'weight', kind: 'enum', default: '400', options: ['300', '400', '500', '600', '700', '800'] },
      { key: 'color', kind: 'color', default: '#eceae4' },
      { key: 'opacity', kind: 'number', default: 1, min: 0, max: 1 },
      { key: 'align', kind: 'enum', default: 'left', options: ['left', 'center', 'right'] },
      { key: 'uppercase', kind: 'boolean', default: false },
      { key: 'letterSpacing', kind: 'number', default: 0, min: -0.2, max: 1 },
      { key: 'lineHeight', kind: 'number', default: 1.3, min: 0.5, max: 3 },
    ],
  },
  button: {
    type: 'button', label: 'Button', category: 'Interactive', description: 'Clickable button running its action.',
    fields: [
      { key: 'label', kind: 'string', default: 'Button' },
      { key: 'variant', kind: 'enum', default: 'ghost', options: ['primary', 'ghost', 'text'] },
      { key: 'fontSize', kind: 'number', default: 13, min: 6, max: 64 },
    ],
  },
  image: {
    type: 'image', label: 'Image', category: 'Content', description: 'Image asset.',
    fields: [
      { key: 'assetId', kind: 'ref', refType: 'asset', assetKind: 'texture', default: null },
      { key: 'alt', kind: 'string', default: '' },
      { key: 'fit', kind: 'enum', default: 'cover', options: ['cover', 'contain', 'fill'] },
      { key: 'opacity', kind: 'number', default: 1, min: 0, max: 1 },
    ],
  },
  progress: {
    type: 'progress', label: 'Scroll progress', category: 'Interactive', description: 'Shows page scroll progress.',
    fields: [
      { key: 'color', kind: 'color', default: '#ffb35c' },
      { key: 'trackColor', kind: 'color', default: '#ffffff' },
      { key: 'trackOpacity', kind: 'number', default: 0.12, min: 0, max: 1 },
      { key: 'direction', kind: 'enum', default: 'horizontal', options: ['horizontal', 'vertical'] },
    ],
  },
  sectionTitle: {
    type: 'sectionTitle', label: 'Current section', category: 'Content', description: 'Shows the active section title / index.',
    fields: [
      { key: 'fontSize', kind: 'number', default: 12, min: 6, max: 120 },
      { key: 'color', kind: 'color', default: '#9a9a94' },
      { key: 'showIndex', kind: 'boolean', default: true },
    ],
  },
  soundToggle: {
    type: 'soundToggle', label: 'Sound toggle', category: 'Interactive', description: 'Enables/disables audio.',
    fields: [{ key: 'labelOn', kind: 'string', default: 'Sound on' }, { key: 'labelOff', kind: 'string', default: 'Sound off' }],
  },
  instance: {
    type: 'instance', label: 'Component instance', category: 'Reusable', description: 'Instance of a reusable UI component with parameters.',
    fields: [
      { key: 'componentId', kind: 'ref', refType: 'uicomponent', default: null },
      { key: 'params', kind: 'json', default: {} },
    ],
  },
};

export const ANIMATABLE_KINDS = new Set(['number', 'vec3', 'vec2', 'color', 'boolean']);

export function listSchemas() {
  return {
    components: COMPONENTS,
    material: MATERIAL_FIELDS,
    environment: ENVIRONMENT_FIELDS,
    theme: THEME_FIELDS,
    blocks: BLOCKS,
    uiElements: UI_ELEMENTS,
  };
}
