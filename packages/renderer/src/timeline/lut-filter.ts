import type { ILutDefinition, IVideoProtocol } from '@video-editor/shared'
import type { EffectDefinition } from './effect-registry'
import type { VisualEffectParam } from './types'
import { BufferImageSource, defaultFilterVert, Filter as PixiFilter } from 'pixi.js'
import { EFFECT_UNIFORM_GROUP, readFilterUniforms } from './effect-registry'

export const MIN_LUT_3D_SIZE = 2
export const MAX_LUT_3D_SIZE = 64

export interface ParsedCubeLut {
  title?: string
  size: number
  domainMin: [number, number, number]
  domainMax: [number, number, number]
  /**
   * 2D horizontal strip texture data of dimensions `(size * size) x size`, RGBA uint8.
   * Slice `b` (`0 .. size-1`) occupies `x in [b * size, (b + 1) * size - 1]`,
   * `r` runs along local `x` (`0 .. size-1`), and `g` runs along `y` (`0 .. size-1`).
   */
  stripWidth: number
  stripHeight: number
  rgba: Uint8Array
}

/**
 * Parse a standard Adobe / Resolve `.cube` 3D LUT text file into a 2D Hald strip
 * buffer ready for GPU trilinear sampling in WebGL2.
 */
export function parseCubeLut(cubeText: string): ParsedCubeLut {
  if (typeof cubeText !== 'string' || !cubeText.trim())
    throw new Error('[renderer] LUT .cube content must be a non-empty string.')

  let title: string | undefined
  let size = 0
  let domainMin: [number, number, number] = [0, 0, 0]
  let domainMax: [number, number, number] = [1, 1, 1]
  const triples: number[] = []

  const lines = cubeText.replace(/^\uFEFF/, '').split(/\r?\n/)
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx]!.trim()
    if (!rawLine || rawLine.startsWith('#'))
      continue

    if (/^TITLE\b/i.test(rawLine)) {
      const m = /^TITLE\s+"([^"]*)"/i.exec(rawLine)
      title = m ? m[1] : rawLine.slice(5).trim()
      continue
    }

    if (/^LUT_1D_SIZE\b/i.test(rawLine))
      throw new Error('[renderer] 1D .cube LUTs are not supported; expected LUT_3D_SIZE.')

    if (/^LUT_3D_SIZE\b/i.test(rawLine)) {
      const parts = rawLine.split(/\s+/)
      const parsedSize = Number(parts[1])
      if (!Number.isInteger(parsedSize) || parsedSize < MIN_LUT_3D_SIZE || parsedSize > MAX_LUT_3D_SIZE)
        throw new Error(`[renderer] LUT_3D_SIZE must be an integer between ${MIN_LUT_3D_SIZE} and ${MAX_LUT_3D_SIZE}.`)
      size = parsedSize
      continue
    }

    if (/^DOMAIN_MIN\b/i.test(rawLine)) {
      const parts = rawLine.split(/\s+/).slice(1).map(Number)
      if (parts.length === 3 && parts.every(Number.isFinite))
        domainMin = [parts[0]!, parts[1]!, parts[2]!]
      continue
    }

    if (/^DOMAIN_MAX\b/i.test(rawLine)) {
      const parts = rawLine.split(/\s+/).slice(1).map(Number)
      if (parts.length === 3 && parts.every(Number.isFinite))
        domainMax = [parts[0]!, parts[1]!, parts[2]!]
      continue
    }

    if (/^[A-Z_]/i.test(rawLine))
      continue

    const nums = rawLine.split(/\s+/).map(Number)
    if (nums.length >= 3 && Number.isFinite(nums[0]) && Number.isFinite(nums[1]) && Number.isFinite(nums[2])) {
      triples.push(nums[0]!, nums[1]!, nums[2]!)
    }
  }

  if (!size)
    throw new Error('[renderer] Missing LUT_3D_SIZE header in .cube file.')

  const expectedVoxels = size * size * size
  if (triples.length < expectedVoxels * 3) {
    throw new Error(`[renderer] Incomplete .cube table: expected ${expectedVoxels} RGB entries, found ${Math.floor(triples.length / 3)}.`)
  }

  const stripWidth = size * size
  const stripHeight = size
  const rgba = new Uint8Array(stripWidth * stripHeight * 4)

  // Adobe .cube ordering: R varies fastest, then G, then B slowest.
  let srcOffset = 0
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const rf = triples[srcOffset++]!
        const gf = triples[srcOffset++]!
        const bf = triples[srcOffset++]!
        const x = b * size + r
        const y = g
        const dstOffset = (y * stripWidth + x) * 4
        rgba[dstOffset] = floatToByte(rf)
        rgba[dstOffset + 1] = floatToByte(gf)
        rgba[dstOffset + 2] = floatToByte(bf)
        rgba[dstOffset + 3] = 255
      }
    }
  }

  return {
    ...(title ? { title } : {}),
    size,
    domainMin,
    domainMax,
    stripWidth,
    stripHeight,
    rgba,
  }
}

/**
 * Generate a `.cube` string procedurally from a grading function `(r, g, b) => [r', g', b']`.
 * Handy for AI-Native color grading presets and unit tests.
 */
export function generateProceduralCubeLut(
  title: string,
  size: number,
  transform: (r: number, g: number, b: number) => [number, number, number],
): string {
  const n = Math.max(MIN_LUT_3D_SIZE, Math.min(MAX_LUT_3D_SIZE, Math.round(size)))
  const lines: string[] = [`TITLE "${title.replace(/"/g, '')}"`, `LUT_3D_SIZE ${n}`]
  const denom = n - 1
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        const [ro, go, bo] = transform(r / denom, g / denom, b / denom)
        lines.push(`${clamp01(ro).toFixed(5)} ${clamp01(go).toFixed(5)} ${clamp01(bo).toFixed(5)}`)
      }
    }
  }
  return lines.join('\n')
}

/**
 * Trilinear 3D LUT fragment shader over a `(N*N) x N` 2D strip texture.
 *
 * Un-premultiplies input RGB before LUT lookup and re-premultiplies after mixing,
 * so semi-transparent stickers/titles or masked clips never suffer dark fringes.
 */
export const LUT_3D_FRAGMENT = `precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform sampler2D uLutTexture;
uniform float uAmount;
uniform float uLutSize;
uniform vec3 uDomainMin;
uniform vec3 uDomainMax;

vec3 sampleLut3D(vec3 color) {
  float size = max(uLutSize, 2.0);
  vec3 span = max(uDomainMax - uDomainMin, vec3(0.0001));
  vec3 norm = clamp((color - uDomainMin) / span, 0.0, 1.0);

  float maxIndex = size - 1.0;
  float slice = norm.b * maxIndex;
  float slice0 = floor(slice);
  float slice1 = min(slice0 + 1.0, maxIndex);
  float sliceMix = slice - slice0;

  float stripWidth = size * size;
  float uBase = (norm.r * maxIndex + 0.5) / stripWidth;
  float v = (norm.g * maxIndex + 0.5) / size;

  vec3 c0 = texture(uLutTexture, vec2(uBase + slice0 / size, v)).rgb;
  vec3 c1 = texture(uLutTexture, vec2(uBase + slice1 / size, v)).rgb;
  return mix(c0, c1, sliceMix);
}

void main(void) {
  vec4 texel = texture(uTexture, vTextureCoord);
  if (texel.a <= 0.0001) {
    finalColor = vec4(0.0);
    return;
  }
  vec3 straight = clamp(texel.rgb / texel.a, 0.0, 1.0);
  vec3 graded = sampleLut3D(straight);
  vec3 mixed = mix(straight, graded, clamp(uAmount, 0.0, 1.0));
  finalColor = vec4(mixed * texel.a, texel.a);
}
`

const parsedLutCache = new Map<string, { source: BufferImageSource, parsed: ParsedCubeLut }>()

function getOrCreateLutTextureSource(cacheKey: string, cubeText: string) {
  const existing = parsedLutCache.get(cacheKey)
  if (existing)
    return existing

  const parsed = parseCubeLut(cubeText)
  const source = new BufferImageSource({
    resource: parsed.rgba,
    width: parsed.stripWidth,
    height: parsed.stripHeight,
    format: 'rgba8unorm',
    scaleMode: 'linear',
    addressMode: 'clamp-to-edge',
    alphaMode: 'no-premultiply-alpha',
  })
  const entry = { source, parsed }
  parsedLutCache.set(cacheKey, entry)
  return entry
}

export function createLutEffectDefinition(input: {
  id: string
  label: string
  cube: string
  labelKey?: string
  labels?: Record<string, string>
}): EffectDefinition {
  const digest = hashLutSource(input.cube)
  const cacheKey = `${input.id}:${digest}`

  return {
    id: input.id,
    label: input.label,
    ...(input.labelKey ? { labelKey: input.labelKey } : {}),
    ...(input.labels ? { labels: input.labels } : {}),
    kind: 'filter',
    structuralKey: () => `lut3d:${cacheKey}`,
    build: (param) => {
      const { source, parsed } = getOrCreateLutTextureSource(cacheKey, input.cube)
      const intensity = param.segmentType === 'filter' ? clamp01(param.intensity) : 1
      const filter = PixiFilter.from({
        gl: {
          vertex: defaultFilterVert,
          fragment: LUT_3D_FRAGMENT,
        },
        resources: {
          uLutTexture: source,
          [EFFECT_UNIFORM_GROUP]: {
            uAmount: { value: intensity, type: 'f32' },
            uLutSize: { value: parsed.size, type: 'f32' },
            uDomainMin: { value: [...parsed.domainMin], type: 'vec3<f32>' },
            uDomainMax: { value: [...parsed.domainMax], type: 'vec3<f32>' },
          },
        },
      })
      return [filter]
    },
    update: (filters, param) => {
      const bag = filters[0] ? readFilterUniforms(filters[0]) : undefined
      if (!bag)
        return
      bag.uAmount = param.segmentType === 'filter' ? clamp01(param.intensity) : 1
    },
  }
}

export function resolveProtocolLutDefinition(
  protocol: IVideoProtocol | null | undefined,
  param: VisualEffectParam,
): EffectDefinition | undefined {
  if (param.segmentType !== 'filter' || !protocol?.luts?.length)
    return undefined
  const wantedId = param.filterId.trim()
  if (!wantedId)
    return undefined
  const matched: ILutDefinition | undefined = protocol.luts.find(item => item.id.trim() === wantedId)
    ?? protocol.luts.find(item => item.id.trim().toLowerCase() === wantedId.toLowerCase())
  if (!matched?.cube)
    return undefined

  try {
    return createLutEffectDefinition({
      id: matched.id.trim(),
      label: matched.name.trim() || matched.id.trim(),
      cube: matched.cube,
    })
  }
  catch (err) {
    console.warn(`[renderer] failed to parse protocol 3D LUT "${matched.id}":`, err)
    return undefined
  }
}

function hashLutSource(input: string): string {
  let h = 0x811C9DC5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

function floatToByte(v: number): number {
  return Math.round(clamp01(v) * 255)
}

function clamp01(v: number): number {
  if (!Number.isFinite(v))
    return 0
  return Math.min(1, Math.max(0, v))
}
