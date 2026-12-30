import type {
  ICustomShaderDefinition,
  ICustomShaderUniform,
  IVideoProtocol,
} from '@video-editor/shared'
import type { Filter } from 'pixi.js'
import type { EffectDefinition, EffectUniformDeclaration } from './effect-registry'
import type { SegmentTransitionInput } from './segment-filter-cache'
import type { TransitionDefinition, TransitionRole } from './transition-registry'
import type { VisualEffectParam } from './types'
import { readFilterUniforms } from './effect-registry'
import { getTransitionDefinition } from './transition-registry'

const SAFE_CROSSFADE_FALLBACK: TransitionDefinition = {
  id: 'crossfade',
  label: 'Crossfade',
  fragment: `precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform float uProgress;
uniform float uRole;
void main(void) {
  vec4 texel = texture(uTexture, vTextureCoord);
  finalColor = uRole < 0.5 ? texel * (1.0 - uProgress) : texel * uProgress;
}`,
}

export const MAX_CUSTOM_SHADER_SOURCE_LENGTH = 32768

const SHADER_ID_PATTERN = /^[\w-]{1,64}$/
const UNIFORM_NAME_PATTERN = /^[a-z_]\w{0,63}$/i
const UNIFORM_VECTOR_LENGTH: Record<string, number> = {
  'f32': 1,
  'i32': 1,
  'vec2<f32>': 2,
  'vec3<f32>': 3,
  'vec4<f32>': 4,
}

export interface CustomShaderValidationResult {
  valid: boolean
  errors: string[]
  normalizedFragment?: string
}

const glCompileVerdictCache = new WeakMap<WebGL2RenderingContext, Map<string, { ok: boolean, log?: string }>>()
const loggedShaderErrors = new Set<string>()

function hashString(input: string): string {
  let h = 0x811C9DC5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

export function normalizeCustomShaderFragment(fragment: string): string {
  const trimmed = fragment.replace(/^\uFEFF/, '').trim()
  if (!trimmed)
    return ''
  if (/^\s*precision\s+(?:highp|mediump|lowp)\s+float\s*;/m.test(trimmed))
    return trimmed
  return `precision highp float;\n${trimmed}`
}

export function validateCustomShaderDefinition(input: unknown): CustomShaderValidationResult {
  const errors: string[] = []
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return { valid: false, errors: ['Shader definition must be an object.'] }

  const candidate = input as Partial<ICustomShaderDefinition>
  if (typeof candidate.id !== 'string' || !SHADER_ID_PATTERN.test(candidate.id.trim()))
    errors.push('Shader "id" must be 1-64 characters of letters, digits, "_" or "-".')
  if (typeof candidate.name !== 'string' || !candidate.name.trim())
    errors.push('Shader "name" must be a non-empty string.')
  if (candidate.kind !== 'transition' && candidate.kind !== 'effect' && candidate.kind !== 'filter' && candidate.kind !== 'scene')
    errors.push('Shader "kind" must be "transition", "effect", "filter", or "scene".')

  if (typeof candidate.fragment !== 'string' || !candidate.fragment.trim()) {
    errors.push('Shader "fragment" must be a non-empty GLSL ES 3.00 string.')
    return { valid: false, errors }
  }
  if (candidate.fragment.length > MAX_CUSTOM_SHADER_SOURCE_LENGTH)
    errors.push(`Shader "fragment" exceeds maximum length of ${MAX_CUSTOM_SHADER_SOURCE_LENGTH} characters.`)

  const normalized = normalizeCustomShaderFragment(candidate.fragment)
  const stripped = stripGlslComments(normalized)

  if (/\bgl_FragColor\b/.test(stripped))
    errors.push('WebGL1 "gl_FragColor" is not supported in Pixi v8 GLSL ES 3.00; declare "out vec4 finalColor;" and assign to "finalColor".')
  if (/\btexture2D\s*\(/.test(stripped))
    errors.push('WebGL1 "texture2D(...)" is not supported in GLSL ES 3.00; use "texture(uTexture, uv)".')
  if (/\bvarying\s+/.test(stripped))
    errors.push('WebGL1 "varying" is not supported in GLSL ES 3.00; use "in vec2 vTextureCoord;".')
  if (!/\bvoid\s+main\s*\(/.test(stripped))
    errors.push('Shader "fragment" must define "void main(...)".')
  if (!/\bfinalColor\b/.test(stripped))
    errors.push('Shader "fragment" must declare and write to "out vec4 finalColor;".')
  if (/\bwhile\s*\(/.test(stripped) || /\bdo\s*\{/.test(stripped))
    errors.push('Unbounded "while" / "do-while" loops are forbidden in custom shaders to prevent GPU hangs.')
  if (!hasBalancedBraces(stripped))
    errors.push('Shader "fragment" has unbalanced "{" and "}" braces.')

  if (candidate.padding !== undefined) {
    if (typeof candidate.padding !== 'number' || !Number.isFinite(candidate.padding) || candidate.padding < 0 || candidate.padding > 512)
      errors.push('Shader "padding" must be a finite number between 0 and 512.')
  }

  if (candidate.uniforms !== undefined) {
    if (!candidate.uniforms || typeof candidate.uniforms !== 'object' || Array.isArray(candidate.uniforms)) {
      errors.push('Shader "uniforms" must be an object mapping uniform names to { type, value }.')
    }
    else {
      for (const [name, raw] of Object.entries(candidate.uniforms)) {
        if (!UNIFORM_NAME_PATTERN.test(name)) {
          errors.push(`Invalid uniform name "${name}".`)
          continue
        }
        const decl = raw as Partial<ICustomShaderUniform> | undefined
        const expectedLen = decl && typeof decl.type === 'string' ? UNIFORM_VECTOR_LENGTH[decl.type] : undefined
        if (!expectedLen) {
          errors.push(`Uniform "${name}" has unsupported type "${String(decl?.type)}"; expected f32, i32, vec2<f32>, vec3<f32>, or vec4<f32>.`)
          continue
        }
        if (expectedLen === 1) {
          if (typeof decl?.value !== 'number' || !Number.isFinite(decl.value))
            errors.push(`Uniform "${name}" of type ${decl?.type} requires a finite numeric value.`)
        }
        else if (!Array.isArray(decl?.value) || decl.value.length !== expectedLen || decl.value.some(v => typeof v !== 'number' || !Number.isFinite(v))) {
          errors.push(`Uniform "${name}" of type ${decl?.type} requires an array of ${expectedLen} finite numbers.`)
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    ...(errors.length === 0 ? { normalizedFragment: normalized } : {}),
  }
}

export function verifyWebGl2FragmentShaderSource(
  gl: WebGL2RenderingContext | null | undefined,
  fragment: string,
): { ok: boolean, log?: string } {
  if (!gl || typeof gl.createShader !== 'function')
    return { ok: true }

  let cache = glCompileVerdictCache.get(gl)
  if (!cache) {
    cache = new Map()
    glCompileVerdictCache.set(gl, cache)
  }
  const fullSource = /^\s*#version\b/.test(fragment) ? fragment : `#version 300 es\n${fragment}`
  const existing = cache.get(fullSource)
  if (existing)
    return existing

  const shader = gl.createShader(gl.FRAGMENT_SHADER)
  if (!shader)
    return { ok: true }

  try {
    gl.shaderSource(shader, fullSource)
    gl.compileShader(shader)
    const ok = Boolean(gl.getShaderParameter(shader, gl.COMPILE_STATUS))
    const log = ok ? undefined : (gl.getShaderInfoLog(shader) ?? 'Unknown GLSL compile error')
    const verdict = { ok, ...(log ? { log } : {}) }
    cache.set(fullSource, verdict)
    return verdict
  }
  finally {
    gl.deleteShader(shader)
  }
}

export function extractProtocolCustomShaders(protocol: IVideoProtocol | null | undefined): ICustomShaderDefinition[] {
  if (!protocol || typeof protocol !== 'object')
    return []

  const byId = new Map<string, ICustomShaderDefinition>()
  const extraRecord = protocol.extra && typeof protocol.extra === 'object'
    ? protocol.extra as Record<string, unknown>
    : undefined
  const extraShaders = Array.isArray(extraRecord?.customShaders)
    ? extraRecord.customShaders
    : []
  const topShaders = Array.isArray(protocol.shaders) ? protocol.shaders : []

  for (const raw of [...extraShaders, ...topShaders]) {
    const check = validateCustomShaderDefinition(raw)
    if (!check.valid || !check.normalizedFragment)
      continue
    const shader = raw as ICustomShaderDefinition
    byId.set(shader.id.trim(), {
      ...shader,
      id: shader.id.trim(),
      name: shader.name.trim(),
      fragment: check.normalizedFragment,
    })
  }
  return [...byId.values()]
}

function toUniformDeclarations(uniforms: Record<string, ICustomShaderUniform> | undefined): Record<string, EffectUniformDeclaration> {
  if (!uniforms)
    return {}
  const out: Record<string, EffectUniformDeclaration> = {}
  for (const [name, decl] of Object.entries(uniforms)) {
    out[name] = {
      type: decl.type,
      value: Array.isArray(decl.value) ? [...decl.value] : decl.value,
    }
  }
  return out
}

function shaderSignature(shader: ICustomShaderDefinition): string {
  return hashString(JSON.stringify({
    fragment: shader.fragment,
    vertex: shader.vertex ?? '',
    uniforms: shader.uniforms ?? null,
    padding: shader.padding ?? 0,
  }))
}

export function resolveProtocolTransitionDefinition(
  protocol: IVideoProtocol | null | undefined,
  transition: Pick<SegmentTransitionInput, 'transitionId' | 'transitionName'> | undefined,
  gl?: WebGL2RenderingContext | null,
): TransitionDefinition | undefined {
  if (!transition)
    return undefined
  const shaders = extractProtocolCustomShaders(protocol).filter(item => item.kind === 'transition')
  if (!shaders.length)
    return undefined

  const wantedId = transition.transitionId?.trim()
  const wantedName = transition.transitionName?.trim().toLowerCase()
  const matched = (wantedId ? shaders.find(item => item.id === wantedId) : undefined)
    ?? (wantedId ? shaders.find(item => item.id.toLowerCase() === wantedId.toLowerCase()) : undefined)
    ?? (wantedName ? shaders.find(item => item.id.toLowerCase() === wantedName || item.name.toLowerCase() === wantedName) : undefined)

  if (!matched)
    return undefined

  const compileCheck = verifyWebGl2FragmentShaderSource(gl, matched.fragment)
  if (!compileCheck.ok) {
    logShaderErrorOnce(`transition:${matched.id}:${compileCheck.log ?? ''}`, `[renderer] custom transition shader "${matched.id}" failed to compile; falling back to crossfade.\n${compileCheck.log ?? ''}`)
    return getTransitionDefinition('crossfade') ?? SAFE_CROSSFADE_FALLBACK
  }

  const sig = shaderSignature(matched)
  return {
    id: matched.id,
    label: matched.name,
    fragment: matched.fragment,
    ...(matched.vertex ? { vertex: matched.vertex } : {}),
    uniforms: toUniformDeclarations(matched.uniforms),
    ...(matched.padding ? { filterOptions: { padding: matched.padding } } : {}),
    structuralKey: (role: TransitionRole) => `custom-transition:${matched.id}:${sig}:${role}`,
    update: (filters, ctx) => {
      const bag = filters[0] ? readFilterUniforms(filters[0], 'uTransition') : undefined
      if (!bag)
        return
      bag.uProgress = Math.min(Math.max(Number.isFinite(ctx.progress) ? ctx.progress : 0, 0), 1)
      bag.uRole = ctx.role === 'to' ? 1 : 0
      applyCustomParamOverrides(bag, matched.uniforms, ctx.params)
    },
  }
}

export function resolveProtocolEffectDefinition(
  protocol: IVideoProtocol | null | undefined,
  param: VisualEffectParam,
  gl?: WebGL2RenderingContext | null,
): EffectDefinition | undefined {
  const wantedKind = param.segmentType === 'filter' ? 'filter' : 'effect'
  const wantedId = (param.segmentType === 'filter' ? param.filterId : param.effectId).trim()
  if (!wantedId)
    return undefined

  const shaders = extractProtocolCustomShaders(protocol)
  const matched = shaders.find(item => item.id === wantedId && item.kind === wantedKind)
    ?? shaders.find(item => item.id === wantedId)
  if (!matched)
    return undefined

  const compileCheck = verifyWebGl2FragmentShaderSource(gl, matched.fragment)
  if (!compileCheck.ok) {
    logShaderErrorOnce(`${wantedKind}:${matched.id}:${compileCheck.log ?? ''}`, `[renderer] custom ${wantedKind} shader "${matched.id}" failed to compile; skipping filter.\n${compileCheck.log ?? ''}`)
    return {
      id: matched.id,
      label: matched.name,
      kind: wantedKind,
      build: (): Filter[] => [],
      structuralKey: () => `custom-${wantedKind}-fallback:${matched.id}`,
    }
  }

  const sig = shaderSignature(matched)
  return {
    id: matched.id,
    label: matched.name,
    kind: wantedKind,
    fragment: matched.fragment,
    ...(matched.vertex ? { vertex: matched.vertex } : {}),
    uniforms: {
      uAmount: { value: 1, type: 'f32' },
      uTime: { value: 0, type: 'f32' },
      ...toUniformDeclarations(matched.uniforms),
    },
    ...(matched.padding ? { filterOptions: { padding: matched.padding } } : {}),
    structuralKey: () => `custom-${wantedKind}:${matched.id}:${sig}`,
    update: (filters, currentParam, ctx) => {
      const bag = filters[0] ? readFilterUniforms(filters[0]) : undefined
      if (!bag)
        return
      const intensity = currentParam.segmentType === 'filter' && typeof currentParam.intensity === 'number' && Number.isFinite(currentParam.intensity)
        ? Math.min(Math.max(currentParam.intensity, 0), 1)
        : 1
      bag.uAmount = intensity
      bag.uTime = ctx.timeMs / 1000
      applyCustomParamOverrides(bag, matched.uniforms, currentParam.params)
    },
  }
}

function applyCustomParamOverrides(
  bag: Record<string, number | number[] | Float32Array>,
  declared: Record<string, ICustomShaderUniform> | undefined,
  overrides: Record<string, number | number[]> | undefined,
) {
  if (!declared)
    return
  for (const [name, decl] of Object.entries(declared)) {
    const rawVal = overrides && Object.hasOwn(overrides, name)
      ? overrides[name]
      : decl.value
    const expectedLen = UNIFORM_VECTOR_LENGTH[decl.type]
    if (expectedLen === 1) {
      if (typeof rawVal === 'number' && Number.isFinite(rawVal))
        bag[name] = rawVal
    }
    else if (expectedLen && Array.isArray(rawVal) && rawVal.length === expectedLen && rawVal.every(v => typeof v === 'number' && Number.isFinite(v))) {
      const current = bag[name]
      if (Array.isArray(current) || current instanceof Float32Array) {
        for (let i = 0; i < expectedLen; i++)
          current[i] = rawVal[i]!
      }
      else {
        bag[name] = [...rawVal]
      }
    }
  }
}

function logShaderErrorOnce(key: string, message: string) {
  if (loggedShaderErrors.has(key))
    return
  loggedShaderErrors.add(key)
  console.warn(message)
}

function stripGlslComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
}

function hasBalancedBraces(source: string): boolean {
  let depth = 0
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    if (ch === '{')
      depth++
    else if (ch === '}')
      depth--
    if (depth < 0)
      return false
  }
  return depth === 0
}
