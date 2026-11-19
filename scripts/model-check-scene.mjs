// Scene half of model-check: animated models, LOD switching, prefabs, GPU instancing and terrain tools.
export async function scenePart({ call, check, save }) {
  const t0 = Date.now();
  const sc = (await call('scene_create', { name: 'Showcase', id: 'show', template: 'empty' })).json.id;
  await call('environment_update', { sceneId: sc, patch: { background: 'gradient', gradientTop: '#9fb4c8', gradientBottom: '#d9d4c4', environmentLighting: 'studio', environmentIntensity: 0.5, grading: true, vignette: 0.2, grain: 0.02, fog: 'none' } });
  await call('light_create', { sceneId: sc, id: 'sun', kind: 'directional', position: [30, 40, 20], intensity: 2.2, castShadow: true, target: [0, 0, 0], props: { shadowArea: 40 } });
  await call('light_create', { sceneId: sc, id: 'sky', kind: 'hemisphere', intensity: 0.8, color: '#dfe8f0', groundColor: '#4a4436' });

  // ── terrain: bake, sculpt, paint, trees, details ──
  await call('object_create', { sceneId: sc, id: 'ground', name: 'Terrain', components: [{ type: 'terrain', props: { size: [80, 80], resolution: 128, height: 6, noiseScale: 0.03, flattenRadius: 10, color: '#6b7a4c', slopeColor: '#77705f', snowLine: 1.5, layers: [{ name: 'Grass', color: '#62773f', tiling: 4 }, { name: 'Path', color: '#a08f6a', tiling: 3 }, { name: 'Rock', color: '#7d7a74', tiling: 6 }], trees: [{ type: 'plant', plant: 'pine', color: '#2d3a2b' }, { type: 'model', assetId: 'tree' }], details: [{ type: 'plant', plant: 'grass', color: '#4f6a34' }] } }] });
  const info0 = (await call('terrain_info', { objectId: 'ground' })).json;
  const sculpt = (await call('terrain_sculpt', { objectId: 'ground', op: 'raise', points: [[-20, 0, -20], [-14, 0, -26], [-6, 0, -28]], radius: 9, strength: 1.2, hardness: 0.2 })).json;
  await call('terrain_sculpt', { objectId: 'ground', op: 'smooth', points: [[-14, 0, -24]], radius: 12, strength: 0.6 });
  await call('terrain_sculpt', { objectId: 'ground', op: 'flatten', points: [[0, 0, 0], [3, 0, 3]], radius: 6, strength: 1 });
  const info1 = (await call('terrain_info', { objectId: 'ground', samples: [[-14, 0, -26]] })).json;
  check(info1.sculpted && info1.maxHeight > info0.maxHeight && sculpt.dabs > 3, `terrain sculpted (max height ${info0.maxHeight.toFixed(2)} → ${info1.maxHeight.toFixed(2)} m, ${sculpt.dabs} dabs)`);
  await call('terrain_paint', { objectId: 'ground', layer: 1, points: [[-30, 0, 30], [-10, 0, 10], [0, 0, 0], [12, 0, -14], [30, 0, -30]], radius: 3, strength: 0.9, hardness: 0.5 });
  await call('terrain_paint', { objectId: 'ground', layer: 2, points: [[-14, 0, -26]], radius: 10, strength: 0.8 });
  const trees = (await call('terrain_place', { objectId: 'ground', set: 'trees', prototype: 0, points: [[-25, 0, -15], [-20, 0, -30], [25, 0, 20], [20, 0, -25]], radius: 12, density: 3, spacing: 3.5, seed: 4 })).json;
  await call('terrain_place', { objectId: 'ground', set: 'trees', prototype: 1, points: [[-25, 0, 22], [28, 0, 5]], radius: 9, density: 1.5, spacing: 4, scaleMin: 0.9, scaleMax: 1.3, seed: 8 });
  const details = (await call('terrain_place', { objectId: 'ground', set: 'details', prototype: 0, points: [[-8, 0, 12], [8, 0, 12], [14, 0, 2]], radius: 7, density: 30, spacing: 0.35, scaleMin: 0.3, scaleMax: 0.6, seed: 2 })).json;
  check(trees.count > 20 && details.count > 100, `trees (${trees.count}) and details (${details.count}) painted on the terrain`);

  // ── animated FBX and glTF models ──
  await call('object_create', { sceneId: sc, id: 'dancer', name: 'Dancer', position: [-2, 0, 2], components: [{ type: 'model', props: { assetId: 'samba', animation: '*' } }] });
  await call('object_create', { sceneId: sc, id: 'fox-obj', name: 'Fox', position: [2.5, 0, 2.5], rotation: [0, -40, 0], scale: [0.02, 0.02, 0.02], components: [{ type: 'model', props: { assetId: 'fox', animation: 'Run', animationSpeed: 1 } }] });
  await call('object_create', { sceneId: sc, id: 'helmet-obj', name: 'Helmet', position: [0, 1.4, -1], components: [{ type: 'model', props: { assetId: 'helmet' } }] });

  // ── prefab: a lamp post from primitives, instantiated three times ──
  const pole = (await call('material_create', { name: 'Pole', props: { color: '#2b2d31', roughness: 0.6, metalness: 0.4 } })).json.id;
  const glow = (await call('material_create', { name: 'Glow', props: { color: '#fff2cc', emissive: '#ffd27a', emissiveIntensity: 2 } })).json.id;
  await call('object_create', { sceneId: sc, id: 'lamp', name: 'Lamp Post', position: [5, 0, -3] });
  await call('object_create', { sceneId: sc, parentId: 'lamp', name: 'Pole', position: [0, 1.5, 0], components: [{ type: 'mesh', props: { geometry: 'cylinder', radius: 0.06, height: 3, materialId: pole } }] });
  await call('object_create', { sceneId: sc, parentId: 'lamp', name: 'Bulb', position: [0, 3.05, 0], components: [{ type: 'mesh', props: { geometry: 'sphere', radius: 0.18, materialId: glow, castShadow: false } }] });
  const pf = (await call('prefab_create', { objectId: 'lamp', name: 'Lamp Post', id: 'lamp-prefab' })).json;
  await call('prefab_instantiate', { prefabId: 'lamp-prefab', sceneId: sc, position: [-5, 0, -3] });
  await call('prefab_instantiate', { prefabId: 'lamp-prefab', sceneId: sc, position: [0, 0, -7] });
  const prefabs = (await call('prefab_list')).json;
  check(pf.instanceId === 'lamp' && prefabs[0].instances === 3, `prefab created from a hierarchy and instantiated (${prefabs[0].instances} instances, ${prefabs[0].objects.length} objects)`);

  // ── GPU instancer: models + prefab, painted with the scatter brush and in a volume ──
  await call('object_create', { sceneId: sc, id: 'rocks', name: 'Scattered', components: [{ type: 'instancer', props: { prototypes: [{ type: 'model', assetId: 'helmet' }, { type: 'prefab', prefabId: 'lamp-prefab' }, { type: 'plant', plant: 'rock', color: '#8a857a' }] } }] });
  const sc1 = (await call('instances_scatter', { objectId: 'rocks', mode: 'surface', terrainObjectId: 'ground', points: [[-10, 0, 20], [10, 0, 22], [24, 0, 14]], radius: 6, density: 3, spacing: 1.2, prototype: 2, scaleMin: 0.5, scaleMax: 1.4, alignToNormal: 0.6, seed: 3 })).json;
  await call('instances_scatter', { objectId: 'rocks', mode: 'surface', terrainObjectId: 'ground', points: [[-12, 0, 6]], radius: 4, density: 1, spacing: 2, prototype: 0, scaleMin: 0.5, scaleMax: 0.8, seed: 5 });
  await call('instances_add', { objectId: 'rocks', instances: [{ position: [8, 0, 6], prototype: 1 }, { position: [-8, 0, 6], prototype: 1, yaw: 45 }] });
  const sc2 = (await call('instances_scatter', { objectId: 'rocks', mode: 'volume', points: [[0, 6, -16]], radius: 4, density: 40, prototype: 2, scaleMin: 0.1, scaleMax: 0.3, seed: 9 })).json;
  const erase = (await call('instances_erase', { objectId: 'rocks', points: [[10, 0, 22]], radius: 2 })).json;
  check(sc1.count > 10 && sc2.count > sc1.count && erase.removed >= 0, `instancer painted on the surface (${sc1.count}), in a volume (${sc2.count}), erased ${erase.removed}`);
  await call('object_create', { sceneId: sc, id: 'herd', name: 'Fox Herd (volume)', position: [18, 0, 14], components: [{ type: 'instancer', props: { mode: 'volume', prototypes: [{ type: 'model', assetId: 'fox' }], volumeSize: [16, 0, 16], count: 40, scaleMin: 0.012, scaleMax: 0.02, terrainObjectId: 'ground', maxSlope: 35 } }] });

  // ── camera + renders ──
  await call('camera_create', { sceneId: sc, id: 'cam', name: 'Camera', position: [9, 4.2, 13], lookAt: [0, 1.2, 0], fov: 45, setActive: true });
  const near = await call('render_frame', { sceneId: sc, width: 1280, height: 720, ambientTime: 0.4 });
  save('showcase-near.png', near.images[0]);
  const near2 = await call('render_frame', { sceneId: sc, width: 1280, height: 720, ambientTime: 1.1 });
  save('showcase-near-t2.png', near2.images[0]);
  check(near.images[0].data !== near2.images[0].data, 'animated models move between ambient times');
  console.log(`      near: ${JSON.stringify(near.json.rendered ?? near.json.stats?.rendered)} warnings ${JSON.stringify(near.json.warnings)}`);
  check(!(near.json.warnings ?? []).length, `no runtime errors (${JSON.stringify(near.json.warnings)})`);
  await call('camera_configure', { cameraId: 'cam', position: [40, 30, 50], lookAt: [0, 0, 0] });
  const far = await call('render_frame', { sceneId: sc, width: 1280, height: 720, ambientTime: 0.4 });
  save('showcase-far.png', far.images[0]);
  await call('camera_configure', { cameraId: 'cam', position: [0, 9, 34], lookAt: [0, 0, -4] });
  const wide = await call('render_frame', { sceneId: sc, width: 1280, height: 720, ambientTime: 0.4 });
  save('showcase-wide.png', wide.images[0]);
  await call('camera_configure', { cameraId: 'cam', position: [18, 6, 30], lookAt: [18, 0, 14] });
  const herd = await call('render_frame', { sceneId: sc, width: 640, height: 480 });
  save('herd.png', herd.images[0]);
  console.log(`      instancers: ${JSON.stringify(herd.json.instancers)}`);
  check((herd.json.instancers ?? []).find((i) => i.id === 'herd')?.drawn > 10, 'volume instancer (foxes on the terrain) drawn');
  await call('camera_configure', { cameraId: 'cam', position: [-2, 1.3, 6], lookAt: [-2, 0.9, 2] });
  save('dancer.png', (await call('render_frame', { sceneId: sc, width: 640, height: 480, ambientTime: 0.8 })).images[0]);
  // LOD: the helmet alone, close vs far
  await call('camera_configure', { cameraId: 'cam', position: [0, 1.5, 1.2], lookAt: [0, 1.4, -1] });
  const hNear = (await call('render_frame', { sceneId: sc, width: 640, height: 360 })).json;
  save('helmet-near.png', (await call('render_frame', { sceneId: sc, width: 640, height: 360 })).images[0]);
  console.log(`      helmet near rendered ${JSON.stringify(hNear.rendered)} | far view ${JSON.stringify(far.json.rendered)}`);
  check(hNear.rendered && far.json.rendered, 'render reports drawn calls/triangles');
  console.log(`      scene part ${Date.now() - t0} ms`);
}
