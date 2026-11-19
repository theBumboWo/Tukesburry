/**
 * Field descriptors: one declaration drives defaults, validation, the editor
 * inspector, and the MCP schema description. Components, materials, the
 * environment, website blocks and UI elements are all described this way.
 */

export type RefType = 'material' | 'asset' | 'object' | 'clip' | 'page' | 'section' | 'uicomponent' | 'scene' | 'prefab';

export type Field =
  | { key: string; kind: 'number'; label?: string; default: number; min?: number; max?: number; step?: number; help?: string }
  | { key: string; kind: 'boolean'; label?: string; default: boolean; help?: string }
  | { key: string; kind: 'color'; label?: string; default: string; help?: string }
  | { key: string; kind: 'string'; label?: string; default: string; multiline?: boolean; help?: string }
  | { key: string; kind: 'enum'; label?: string; default: string; options: readonly string[]; help?: string }
  | { key: string; kind: 'vec2'; label?: string; default: [number, number]; help?: string }
  | { key: string; kind: 'vec3'; label?: string; default: [number, number, number]; help?: string }
  | { key: string; kind: 'vec3list'; label?: string; default: [number, number, number][]; help?: string }
  | { key: string; kind: 'ref'; label?: string; default: string | null; refType: RefType; assetKind?: string; help?: string }
  | { key: string; kind: 'json'; label?: string; default: unknown; help?: string };

export interface Schema {
  fields: readonly Field[];
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

const HEX = /^#[0-9a-fA-F]{6}$/;

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function defaultsFor(fields: readonly Field[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) out[f.key] = structuredClone(f.default);
  return out;
}

/** Normalises colours like "#fff" or "fff" into "#ffffff". */
export function normalizeColor(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  let s = v.trim();
  if (!s.startsWith('#')) s = '#' + s;
  if (/^#[0-9a-fA-F]{3}$/.test(s)) s = '#' + s.slice(1).split('').map((c) => c + c).join('');
  return HEX.test(s) ? s.toLowerCase() : null;
}

export function coerceField(f: Field, value: unknown, where: string): unknown {
  const fail = (expected: string): never => {
    throw new ValidationError(`${where}.${f.key}: expected ${expected}, got ${JSON.stringify(value)}`);
  };
  switch (f.kind) {
    case 'number': {
      if (!isNum(value)) fail('a finite number');
      const n = value as number;
      if (f.min !== undefined && n < f.min) fail(`a number >= ${f.min}`);
      if (f.max !== undefined && n > f.max) fail(`a number <= ${f.max}`);
      return n;
    }
    case 'boolean':
      if (typeof value !== 'boolean') fail('a boolean');
      return value;
    case 'color': {
      const c = normalizeColor(value);
      if (!c) fail('a hex colour like "#ff8800"');
      return c;
    }
    case 'string':
      if (typeof value !== 'string') fail('a string');
      return value;
    case 'enum':
      if (typeof value !== 'string' || !f.options.includes(value)) fail(`one of ${f.options.join(', ')}`);
      return value;
    case 'vec2':
      if (!Array.isArray(value) || value.length !== 2 || !value.every(isNum)) fail('[x, y]');
      return [...(value as number[])];
    case 'vec3':
      if (!Array.isArray(value) || value.length !== 3 || !value.every(isNum)) fail('[x, y, z]');
      return [...(value as number[])];
    case 'vec3list':
      if (!Array.isArray(value) || !value.every((p) => Array.isArray(p) && p.length === 3 && p.every(isNum))) fail('an array of [x, y, z]');
      return (value as number[][]).map((p) => [...p]);
    case 'ref':
      if (value !== null && typeof value !== 'string') fail('an id string or null');
      return value;
    case 'json':
      return structuredClone(value);
  }
}

/**
 * Validates a partial patch against a schema. Unknown keys are rejected so
 * typos by humans or agents surface immediately instead of being ignored.
 */
export function validatePatch(fields: readonly Field[], patch: Record<string, unknown>, where: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    const f = fields.find((x) => x.key === k);
    if (!f) {
      throw new ValidationError(`${where}: unknown property "${k}". Valid properties: ${fields.map((x) => x.key).join(', ')}`);
    }
    out[k] = coerceField(f, v, where);
  }
  return out;
}

/** Fills missing keys with defaults and drops unknown keys (used when loading files). */
export function normalizeProps(fields: readonly Field[], props: Record<string, unknown> | undefined): Record<string, unknown> {
  const out = defaultsFor(fields);
  if (!props) return out;
  for (const f of fields) {
    if (f.key in props) {
      try {
        out[f.key] = coerceField(f, props[f.key], 'props');
      } catch {
        /* keep default when stored value is invalid */
      }
    }
  }
  return out;
}

/** Compact human/agent readable description of a schema. */
export function describeFields(fields: readonly Field[]): Array<Record<string, unknown>> {
  return fields.map((f) => {
    const d: Record<string, unknown> = { key: f.key, kind: f.kind, default: f.default };
    if (f.kind === 'number') Object.assign(d, { min: f.min, max: f.max });
    if (f.kind === 'enum') d.options = f.options;
    if (f.kind === 'ref') Object.assign(d, { refType: f.refType, assetKind: f.assetKind });
    if (f.help) d.help = f.help;
    return d;
  });
}
