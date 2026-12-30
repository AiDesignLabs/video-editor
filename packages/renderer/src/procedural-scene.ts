import type {
  ICustomShaderUniform,
  IProceduralSceneDefinition,
  ISceneFramesSegment,
  ISceneOverrideValue,
  IVideoProtocol,
} from '@video-editor/shared'
import type { Filter } from 'pixi.js'
import type { EffectUniformDeclaration } from './timeline/effect-registry'
import { Sprite, Texture } from 'pixi.js'
import { createShaderFilterFromSpec, readFilterUniforms } from './timeline/effect-registry'
import {
  extractProtocolCustomShaders,
  normalizeCustomShaderFragment,
  validateCustomShaderDefinition,
  verifyWebGl2FragmentShaderSource,
} from './timeline/protocol-shaders'

export const SCENE_UNIFORM_GROUP = 'uScene'
export const SCENE_WORKER_TIMEOUT_MS = 320
export const MAX_SCENE_CODE_LENGTH = 65536

const builtInSceneRegistry = new Map<string, IProceduralSceneDefinition>()

export function registerProceduralScene(definition: IProceduralSceneDefinition) {
  builtInSceneRegistry.set(definition.id, definition)
}

export function unregisterProceduralScene(id: string): boolean {
  return builtInSceneRegistry.delete(id)
}

export function listProceduralScenes(): IProceduralSceneDefinition[] {
  return [...builtInSceneRegistry.values()]
}

export function getProceduralScene(id: string): IProceduralSceneDefinition | undefined {
  return builtInSceneRegistry.get(id)
}

/**
 * Resolve a procedural scene definition for a `type: 'scene'` frames segment:
 * 1. `protocol.scenes` (explicit procedural scene table)
 * 2. `protocol.shaders` with `kind: 'scene'` (convenience bridge for shader-only agents)
 * 3. Built-in procedural scene registry (`registerProceduralScene`)
 */
export function resolveSceneDefinition(
  protocol: IVideoProtocol | null | undefined,
  sceneId: string | undefined,
): IProceduralSceneDefinition | undefined {
  const wanted = sceneId?.trim()
  if (!wanted)
    return undefined

  const protocolScene = protocol?.scenes?.find(item => item.id.trim() === wanted)
    ?? protocol?.scenes?.find(item => item.id.trim().toLowerCase() === wanted.toLowerCase())
  if (protocolScene)
    return protocolScene

  const shaderScene = extractProtocolCustomShaders(protocol)
    .find(item => item.kind === 'scene' && (item.id === wanted || item.id.toLowerCase() === wanted.toLowerCase()))
  if (shaderScene) {
    return {
      id: shaderScene.id,
      name: shaderScene.name,
      runtime: 'shader',
      code: shaderScene.fragment,
      ...(shaderScene.uniforms ? { uniforms: shaderScene.uniforms } : {}),
    }
  }

  return builtInSceneRegistry.get(wanted)
    ?? [...builtInSceneRegistry.values()].find(item => item.id.toLowerCase() === wanted.toLowerCase())
}

/** Merge schema defaults with non-destructive segment `overrides`. */
export function resolveSceneParams(
  definition: IProceduralSceneDefinition,
  overrides: Record<string, ISceneOverrideValue> | undefined,
): Record<string, ISceneOverrideValue> {
  const out: Record<string, ISceneOverrideValue> = {}
  if (definition.paramsSchema) {
    for (const [key, item] of Object.entries(definition.paramsSchema))
      out[key] = item.default
  }
  if (definition.uniforms) {
    for (const [key, decl] of Object.entries(definition.uniforms)) {
      if (!(key in out))
        out[key] = Array.isArray(decl.value) ? [...decl.value] : decl.value
    }
  }
  if (overrides) {
    for (const [key, val] of Object.entries(overrides)) {
      if (val !== undefined)
        out[key] = Array.isArray(val) ? [...val] : val
    }
  }
  return out
}

export interface ProceduralSceneValidationResult {
  valid: boolean
  errors: string[]
}

const FORBIDDEN_CANVAS2D_IDENTIFIERS = /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|importScripts|SharedWorker|Worker|indexedDB|navigator|localStorage|sessionStorage|cookie|eval|Function)\b/

export function validateProceduralSceneDefinition(input: unknown): ProceduralSceneValidationResult {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return { valid: false, errors: ['Scene definition must be an object.'] }

  const candidate = input as Partial<IProceduralSceneDefinition>
  const errors: string[] = []
  if (typeof candidate.id !== 'string' || !/^[\w-]{1,64}$/.test(candidate.id.trim()))
    errors.push('Scene "id" must be 1-64 characters of letters, digits, "_" or "-".')
  if (typeof candidate.name !== 'string' || !candidate.name.trim())
    errors.push('Scene "name" must be a non-empty string.')
  if (candidate.runtime !== 'shader' && candidate.runtime !== 'canvas2d')
    errors.push('Scene "runtime" must be "shader" or "canvas2d".')
  if (typeof candidate.code !== 'string' || !candidate.code.trim()) {
    errors.push('Scene "code" must be a non-empty string.')
    return { valid: false, errors }
  }
  if (candidate.code.length > MAX_SCENE_CODE_LENGTH)
    errors.push(`Scene "code" exceeds maximum length of ${MAX_SCENE_CODE_LENGTH} characters.`)

  if (candidate.runtime === 'shader') {
    const shaderCheck = validateCustomShaderDefinition({
      id: candidate.id ?? 'scene',
      name: candidate.name ?? 'Scene',
      kind: 'scene',
      fragment: candidate.code,
      uniforms: candidate.uniforms,
    })
    if (!shaderCheck.valid)
      errors.push(...shaderCheck.errors)
  }
  else if (candidate.runtime === 'canvas2d') {
    if (FORBIDDEN_CANVAS2D_IDENTIFIERS.test(candidate.code))
      errors.push('Canvas2D scene code references forbidden browser/network APIs; keep frame(ctx, state) a pure drawing function.')
  }

  return { valid: errors.length === 0, errors }
}

// ============================================================================
// Runtime 1: GPU Shader Frame Generator (`runtime: 'shader'`)
// ============================================================================

export interface ShaderSceneEntry {
  kind: 'shader'
  sceneKey: string
  sprite: Sprite
  texture: Texture
  generatorFilter: Filter
  width: number
  height: number
  declaredUniforms?: Record<string, ICustomShaderUniform>
}

/**
 * Custom vertex shader for procedural scene generators: passes `aPosition` ([0, 1]^2
 * over the output frame) directly as `vTextureCoord`, so Agent-authored shaders get
 * true normalized `[0, 1]` frame UVs independent of Pixi's power-of-two texture pool.
 */
const SCENE_GENERATOR_VERT = `in vec2 aPosition;
out vec2 vTextureCoord;

uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;

vec4 filterVertexPosition(void) {
  vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;
  position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
  position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
  return vec4(position, 0.0, 1.0);
}

void main(void) {
  gl_Position = filterVertexPosition();
  vTextureCoord = aPosition;
}
`

function getBlankStageTexture(width: number, height: number): Texture {
  const safeW = Math.max(2, Math.round(width))
  const safeH = Math.max(2, Math.round(height))
  const canvas = document.createElement('canvas')
  canvas.width = safeW
  canvas.height = safeH
  const c2d = canvas.getContext('2d')
  if (c2d) {
    c2d.fillStyle = 'rgba(0,0,0,0.004)'
    c2d.fillRect(0, 0, safeW, safeH)
  }
  return Texture.from(canvas)
}

export function createShaderSceneEntry(
  definition: IProceduralSceneDefinition,
  stageWidth: number,
  stageHeight: number,
  gl?: WebGL2RenderingContext | null,
): ShaderSceneEntry | undefined {
  const check = validateProceduralSceneDefinition(definition)
  if (!check.valid) {
    console.warn(`[renderer] invalid shader scene "${definition.id}":`, check.errors.join('; '))
    return undefined
  }
  const fragment = normalizeCustomShaderFragment(definition.code)
  const compileVerdict = verifyWebGl2FragmentShaderSource(gl, fragment)
  if (!compileVerdict.ok) {
    console.warn(`[renderer] shader scene "${definition.id}" failed WebGL2 compile:\n${compileVerdict.log ?? ''}`)
    return undefined
  }

  const width = definition.width ?? Math.max(2, stageWidth || 1280)
  const height = definition.height ?? Math.max(2, stageHeight || 720)
  const extraUniforms: Record<string, EffectUniformDeclaration> = {}
  if (definition.uniforms) {
    for (const [name, decl] of Object.entries(definition.uniforms)) {
      extraUniforms[name] = {
        type: decl.type,
        value: Array.isArray(decl.value) ? [...decl.value] : decl.value,
      }
    }
  }

  const generatorFilter = createShaderFilterFromSpec({
    vertex: SCENE_GENERATOR_VERT,
    fragment,
    uniformGroup: SCENE_UNIFORM_GROUP,
    uniforms: {
      uTime: { value: 0, type: 'f32' },
      uDuration: { value: 1, type: 'f32' },
      uProgress: { value: 0, type: 'f32' },
      uResolution: { value: [width, height], type: 'vec2<f32>' },
      ...extraUniforms,
    },
  })

  const texture = getBlankStageTexture(width, height)
  const sprite = new Sprite(texture)

  return {
    kind: 'shader',
    sceneKey: makeSceneStructuralKey(definition, width, height),
    sprite,
    texture,
    generatorFilter,
    width,
    height,
    declaredUniforms: definition.uniforms,
  }
}

export function updateShaderSceneEntry(
  entry: ShaderSceneEntry,
  definition: IProceduralSceneDefinition,
  segment: ISceneFramesSegment,
  localTimeSec: number,
  durationSec: number,
): void {
  const bag = readFilterUniforms(entry.generatorFilter, SCENE_UNIFORM_GROUP)
  if (!bag)
    return

  const safeDur = Math.max(0.001, durationSec)
  bag.uTime = localTimeSec
  bag.uDuration = safeDur
  bag.uProgress = Math.min(1, Math.max(0, localTimeSec / safeDur))
  const res = bag.uResolution
  if (Array.isArray(res) || res instanceof Float32Array) {
    res[0] = entry.width
    res[1] = entry.height
  }

  const merged = resolveSceneParams(definition, segment.overrides)
  for (const [key, val] of Object.entries(merged)) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      if (key in bag)
        bag[key] = val
    }
    else if (typeof val === 'string' && /^#[0-9a-f]{6}$/i.test(val) && key in bag) {
      const rgb = hexToRgbVec3(val)
      const cur = bag[key]
      if (Array.isArray(cur) || cur instanceof Float32Array) {
        cur[0] = rgb[0]
        cur[1] = rgb[1]
        cur[2] = rgb[2]
      }
    }
    else if (Array.isArray(val) && key in bag) {
      const cur = bag[key]
      if (Array.isArray(cur) || cur instanceof Float32Array) {
        for (let i = 0; i < Math.min(cur.length, val.length); i++) {
          if (typeof val[i] === 'number' && Number.isFinite(val[i]))
            cur[i] = val[i]!
        }
      }
    }
  }
}

// ============================================================================
// Runtime 2: Sandboxed Worker OffscreenCanvas 2D (`runtime: 'canvas2d'`)
// Pure `frame(ctx, state)` function of time `t` with deterministic seeded PRNG
// ============================================================================

const WORKER_SANDBOX_SOURCE = `'use strict';
// Lock down network, storage, and sub-worker creation inside the sandboxed Dedicated Worker.
const blocked = () => { throw new Error('Network and external APIs are disabled in procedural frame(t) sandbox.'); };
for (const key of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'Worker', 'SharedWorker', 'indexedDB', 'BroadcastChannel']) {
  try { Object.defineProperty(self, key, { value: blocked, writable: false, configurable: false }); } catch {}
}

// Deterministic Mulberry32 PRNG: frame(t) must be a pure function of timestamp t and seed.
function createSeededRandom(seedInt) {
  let a = (seedInt >>> 0) || 0x2545f491;
  return function random() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const compiledCache = new Map();
let surface = null;
let surfaceCtx = null;

function compileUserCode(code) {
  let fn = compiledCache.get(code);
  if (fn) return fn;
  // Support either a full function declaration \`function frame(ctx, state) { ... }\`
  // or a direct function body referencing \`ctx\` and \`state\` (or \`t\`, \`width\`, \`height\`, \`params\`).
  const trimmed = code.trim();
  const wrapped = /^function\\s+frame\\s*\\(/.test(trimmed)
    ? trimmed + '\\nreturn frame(ctx, state);'
    : 'const { t, duration, progress, width, height, params, random } = state;\\n' + trimmed;
  fn = new Function('ctx', 'state', wrapped);
  compiledCache.set(code, fn);
  return fn;
}

self.onmessage = async (event) => {
  const { id, code, width, height, t, duration, progress, params } = event.data;
  try {
    const drawFn = compileUserCode(code);
    if (!surface || surface.width !== width || surface.height !== height) {
      surface = new OffscreenCanvas(width, height);
      surfaceCtx = surface.getContext('2d');
    }
    const ctx = surfaceCtx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // Fixed scene seed so particle positions generated inside frame(t) stay coherent across t!
    const random = createSeededRandom(0x2545f491);
    const frameRandom = createSeededRandom((Math.round(t * 1000) ^ 0x9E3779B9) >>> 0);
    await drawFn(ctx, { t, duration, progress, width, height, params: params || {}, random, frameRandom });
    ctx.restore();

    const bitmap = surface.transferToImageBitmap();
    self.postMessage({ id, ok: true, bitmap }, [bitmap]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
};
`

interface PendingJob {
  resolve: (bitmap: ImageBitmap | undefined) => void
  timer: ReturnType<typeof setTimeout>
}

export class SandboxedCanvasSceneExecutor {
  private worker: Worker | null = null
  private workerUrl: string | null = null
  private seq = 0
  private pending = new Map<number, PendingJob>()
  private destroyed = false

  private ensureWorker(): Worker | null {
    if (this.destroyed || typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined')
      return null
    if (this.worker)
      return this.worker

    const blob = new Blob([WORKER_SANDBOX_SOURCE], { type: 'text/javascript' })
    this.workerUrl = URL.createObjectURL(blob)
    const worker = new Worker(this.workerUrl)
    worker.onmessage = (event: MessageEvent<{ id: number, ok: boolean, bitmap?: ImageBitmap, error?: string }>) => {
      const { id, ok, bitmap, error } = event.data
      const job = this.pending.get(id)
      if (!job) {
        bitmap?.close?.()
        return
      }
      clearTimeout(job.timer)
      this.pending.delete(id)
      if (!ok) {
        console.warn('[renderer] sandboxed canvas2d frame(t) error:', error)
        job.resolve(undefined)
        return
      }
      job.resolve(bitmap)
    }
    worker.onerror = (err) => {
      console.warn('[renderer] sandboxed canvas2d worker fault:', err.message)
      this.resetWorker()
    }
    this.worker = worker
    return worker
  }

  private resetWorker() {
    if (this.worker) {
      this.worker.terminate()
      this.worker = null
    }
    if (this.workerUrl) {
      URL.revokeObjectURL(this.workerUrl)
      this.workerUrl = null
    }
    for (const job of this.pending.values()) {
      clearTimeout(job.timer)
      job.resolve(undefined)
    }
    this.pending.clear()
  }

  async renderFrame(input: {
    code: string
    width: number
    height: number
    t: number
    duration: number
    progress: number
    params: Record<string, ISceneOverrideValue>
  }): Promise<ImageBitmap | undefined> {
    const worker = this.ensureWorker()
    if (!worker)
      return undefined

    const id = ++this.seq
    return await new Promise<ImageBitmap | undefined>((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id))
          return
        console.warn(`[renderer] canvas2d frame(t) exceeded ${SCENE_WORKER_TIMEOUT_MS}ms budget; terminating worker to prevent hang.`)
        this.resetWorker()
      }, SCENE_WORKER_TIMEOUT_MS)

      this.pending.set(id, { resolve, timer })
      worker.postMessage({ id, ...input })
    })
  }

  destroy() {
    this.destroyed = true
    this.resetWorker()
  }
}

export interface Canvas2DSceneEntry {
  kind: 'canvas2d'
  sceneKey: string
  sprite: Sprite
  texture: Texture
  canvas: HTMLCanvasElement
  width: number
  height: number
  lastRenderedSignature: string
}

export function createCanvas2DSceneEntry(
  definition: IProceduralSceneDefinition,
  stageWidth: number,
  stageHeight: number,
): Canvas2DSceneEntry | undefined {
  const check = validateProceduralSceneDefinition(definition)
  if (!check.valid) {
    console.warn(`[renderer] invalid canvas2d scene "${definition.id}":`, check.errors.join('; '))
    return undefined
  }

  const width = definition.width ?? Math.max(2, stageWidth || 1280)
  const height = definition.height ?? Math.max(2, stageHeight || 720)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const texture = Texture.from(canvas)
  const sprite = new Sprite(texture)

  return {
    kind: 'canvas2d',
    sceneKey: makeSceneStructuralKey(definition, width, height),
    sprite,
    texture,
    canvas,
    width,
    height,
    lastRenderedSignature: '',
  }
}

export async function updateCanvas2DSceneEntry(
  entry: Canvas2DSceneEntry,
  executor: SandboxedCanvasSceneExecutor,
  definition: IProceduralSceneDefinition,
  segment: ISceneFramesSegment,
  localTimeSec: number,
  durationSec: number,
): Promise<boolean> {
  const params = resolveSceneParams(definition, segment.overrides)
  const quantizedT = Math.round(localTimeSec * 1000) / 1000
  const sig = `${quantizedT}|${durationSec.toFixed(3)}|${JSON.stringify(params)}`
  if (entry.lastRenderedSignature === sig)
    return false

  const safeDur = Math.max(0.001, durationSec)
  const bitmap = await executor.renderFrame({
    code: definition.code,
    width: entry.width,
    height: entry.height,
    t: quantizedT,
    duration: safeDur,
    progress: Math.min(1, Math.max(0, quantizedT / safeDur)),
    params,
  })
  if (!bitmap)
    return false

  try {
    if (entry.texture.destroyed || !entry.texture.source)
      return false
    const ctx = entry.canvas.getContext('2d')
    if (!ctx)
      return false
    ctx.clearRect(0, 0, entry.width, entry.height)
    ctx.drawImage(bitmap, 0, 0, entry.width, entry.height)
    entry.lastRenderedSignature = sig
    const source = entry.texture.source
    if (source && typeof source === 'object' && 'update' in source && typeof source.update === 'function')
      source.update()
    return true
  }
  finally {
    bitmap.close?.()
  }
}

export type ProceduralSceneRuntimeEntry = ShaderSceneEntry | Canvas2DSceneEntry

export function makeSceneStructuralKey(
  definition: IProceduralSceneDefinition,
  width: number,
  height: number,
): string {
  return `${definition.runtime}:${definition.id}:${width}x${height}:${hashCode(definition.code)}`
}

function hashCode(str: string): string {
  let h = 0x811C9DC5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

function hexToRgbVec3(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}
