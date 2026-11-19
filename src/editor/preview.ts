/** Material preview spheres rendered by the real runtime (cached by material props). */
import * as THREE from 'three';
import type { Material, Project } from '../core/types';
import { emptyScene } from '../core/project';
import { SceneRuntime } from '../runtime/scene';

let renderer: THREE.WebGLRenderer | null = null;
const cache = new Map<string, string>();
const pending = new Map<string, Promise<string>>();
let chain: Promise<unknown> = Promise.resolve();

export function materialPreview(project: Project, m: Material, size = 96): Promise<string> {
  const key = `${m.id}|${size}|${JSON.stringify(m.props)}`;
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  const p0 = pending.get(key);
  if (p0) return p0;
  const p = (chain = chain.then(async () => {
    renderer ??= new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(size, size, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const scene = emptyScene('preview', 'preview');
    Object.assign(scene.environment, { background: 'transparent', environmentLighting: 'studio', environmentIntensity: 1, shadows: false, grading: false, toneMapping: 'agx' });
    scene.objects = [
      { id: 's', name: 's', parentId: null, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, visible: true, enabled: true, tags: [], prefabId: null, components: [{ id: 'c', type: 'mesh', enabled: true, props: { geometry: 'sphere', size: [1, 1, 1], radius: 1, height: 1, tube: 0.1, segments: 48, detail: 0, materialId: m.id, castShadow: false, receiveShadow: false } }] },
      { id: 'l', name: 'l', parentId: null, transform: { position: [3, 4, 5], rotation: [0, 0, 0], scale: [1, 1, 1] }, visible: true, enabled: true, tags: [], prefabId: null, components: [{ id: 'cl', type: 'light', enabled: true, props: { kind: 'directional', color: '#ffffff', intensity: 2, groundColor: '#000000', distance: 0, decay: 2, angle: 30, penumbra: 0, target: [0, 0, 0], castShadow: false, shadowBias: 0, shadowArea: 5 } }] },
    ];
    const proj = { ...project, scenes: [scene], materials: [m] } as Project;
    const rt = new SceneRuntime(proj, 'preview', { renderer, assetUrl: (a) => `/project-assets/${a.file}`, quality: 'medium', editor: true });
    await rt.ready();
    rt.update(0, size, 1);
    const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
    cam.position.set(0, 0, 4.2);
    rt.configureRenderer(renderer);
    renderer.setClearColor(0x000000, 0);
    renderer.render(rt.scene, cam);
    const url = renderer.domElement.toDataURL('image/png');
    rt.dispose();
    cache.set(key, url);
    pending.delete(key);
    return url;
  })) as Promise<string>;
  pending.set(key, p);
  return p;
}
