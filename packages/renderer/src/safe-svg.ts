import type { ISvgStickerMotion } from '@video-editor/shared'

export const MAX_SAFE_SVG_LENGTH = 131072
export const MAX_SAFE_SVG_NODES = 300
export const MAX_SAFE_SVG_DIMENSION = 2048
export const MAX_SAFE_SVG_BLUR_STD_DEVIATION = 32
export const MAX_SAFE_SVG_MORPHOLOGY_RADIUS = 16

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'defs',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'filter',
  'fegaussianblur',
  'feoffset',
  'femerge',
  'femergenode',
  'feflood',
  'fecomposite',
  'femorphology',
  'fecolormatrix',
  'feblend',
  'title',
  'desc',
])

const CANONICAL_TAG_CASE: Record<string, string> = {
  lineargradient: 'linearGradient',
  radialgradient: 'radialGradient',
  clippath: 'clipPath',
  fegaussianblur: 'feGaussianBlur',
  feoffset: 'feOffset',
  femerge: 'feMerge',
  femergenode: 'feMergeNode',
  feflood: 'feFlood',
  fecomposite: 'feComposite',
  femorphology: 'feMorphology',
  fecolormatrix: 'feColorMatrix',
  feblend: 'feBlend',
}

const CANONICAL_ATTR_CASE: Record<string, string> = {
  viewbox: 'viewBox',
  preserveaspectratio: 'preserveAspectRatio',
  gradientunits: 'gradientUnits',
  gradienttransform: 'gradientTransform',
  spreadmethod: 'spreadMethod',
  clippathunits: 'clipPathUnits',
  maskunits: 'maskUnits',
  maskcontentunits: 'maskContentUnits',
  filterunits: 'filterUnits',
  primitiveunits: 'primitiveUnits',
  stddeviation: 'stdDeviation',
  pathlength: 'pathLength',
  markerstart: 'markerStart',
  markermid: 'markerMid',
  markerend: 'markerEnd',
}

const FORBIDDEN_SUBTREES = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'audio',
  'video',
  'canvas',
  'style',
  'link',
  'meta',
  'image',
  'feimage',
  'use',
  'a',
  'animate',
  'animatetransform',
  'animatemotion',
  'set',
])

const ALLOWED_SVG_ATTRS = new Set([
  'id',
  'xmlns',
  'viewbox',
  'preserveaspectratio',
  'width',
  'height',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'fx',
  'fy',
  'fr',
  'dx',
  'dy',
  'd',
  'points',
  'pathlength',
  'transform',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'paint-order',
  'opacity',
  'color',
  'stop-color',
  'stop-opacity',
  'offset',
  'gradientunits',
  'gradienttransform',
  'spreadmethod',
  'clip-path',
  'clip-rule',
  'clippathunits',
  'mask',
  'maskunits',
  'maskcontentunits',
  'filter',
  'filterunits',
  'primitiveunits',
  'in',
  'in2',
  'result',
  'stddeviation',
  'operator',
  'k1',
  'k2',
  'k3',
  'k4',
  'radius',
  'flood-color',
  'flood-opacity',
  'type',
  'values',
  'mode',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'letter-spacing',
  'text-anchor',
  'dominant-baseline',
  'alignment-baseline',
  'vector-effect',
  'shape-rendering',
])

const ALLOWED_INLINE_STYLE_PROPS = new Set([
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  'opacity',
  'stop-color',
  'stop-opacity',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'letter-spacing',
  'paint-order',
  'mix-blend-mode',
])

export interface SafeSvgValidationResult {
  valid: boolean
  errors: string[]
  sanitizedSvg?: string
  width: number
  height: number
}

export interface RenderedSvgBitmap {
  bitmap: ImageBitmap
  width: number
  height: number
}

/**
 * Strip markdown code fences that LLM outputs sometimes wrap around `<svg>...</svg>`,
 * then validate and rebuild a clean, script-free, external-network-free SVG document.
 */
export function sanitizeSvgMarkup(rawInput: string): SafeSvgValidationResult {
  if (typeof rawInput !== 'string')
    return { valid: false, errors: ['SVG input must be a string.'], width: 256, height: 256 }

  const trimmed = stripCodeFence(rawInput.replace(/^\uFEFF/, '').trim())
  if (!trimmed)
    return { valid: false, errors: ['SVG input is empty.'], width: 256, height: 256 }

  if (trimmed.length > MAX_SAFE_SVG_LENGTH) {
    return {
      valid: false,
      errors: [`SVG exceeds maximum length of ${MAX_SAFE_SVG_LENGTH} characters.`],
      width: 256,
      height: 256,
    }
  }

  // Reject XML DOCTYPE / ENTITY declarations upfront to eliminate XXE / billion-laughs vectors.
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(trimmed)) {
    return {
      valid: false,
      errors: ['XML DOCTYPE and ENTITY declarations are forbidden in SVG assets.'],
      width: 256,
      height: 256,
    }
  }

  if (typeof DOMParser === 'undefined')
    return sanitizeSvgWithoutDom(trimmed)

  const parser = new DOMParser()
  const doc = parser.parseFromString(trimmed, 'image/svg+xml')
  const parseError = doc.querySelector('parsererror')
  if (parseError) {
    return {
      valid: false,
      errors: [`Invalid SVG XML: ${parseError.textContent?.slice(0, 140) ?? 'parse error'}`],
      width: 256,
      height: 256,
    }
  }

  const root = doc.documentElement
  if (!root || root.localName.toLowerCase() !== 'svg') {
    return {
      valid: false,
      errors: ['Root element must be <svg>.'],
      width: 256,
      height: 256,
    }
  }

  const errors: string[] = []
  let nodeCount = 0

  function serializeCleanElement(el: Element): string | null {
    const lowerTag = el.localName.toLowerCase()
    if (FORBIDDEN_SUBTREES.has(lowerTag)) {
      errors.push(`Forbidden SVG element <${el.localName}> removed.`)
      return null
    }
    if (!ALLOWED_SVG_TAGS.has(lowerTag)) {
      errors.push(`Unsupported SVG element <${el.localName}> removed.`)
      return null
    }

    nodeCount++
    if (nodeCount > MAX_SAFE_SVG_NODES) {
      if (nodeCount === MAX_SAFE_SVG_NODES + 1)
        errors.push(`SVG exceeds maximum node count of ${MAX_SAFE_SVG_NODES}.`)
      return null
    }

    const tagName = CANONICAL_TAG_CASE[lowerTag] ?? lowerTag
    const attrs: string[] = []
    if (lowerTag === 'svg')
      attrs.push('xmlns="http://www.w3.org/2000/svg"')

    for (let i = 0; i < el.attributes.length; i++) {
      const attr = el.attributes[i]!
      const lowerName = attr.name.toLowerCase()
      if (lowerName === 'xmlns' && lowerTag === 'svg')
        continue
      if (lowerName.startsWith('on') || lowerName.startsWith('xmlns:'))
        continue

      if (lowerName === 'style') {
        const cleanStyle = sanitizeInlineStyle(attr.value)
        if (cleanStyle)
          attrs.push(`style="${escapeXmlAttr(cleanStyle)}"`)
        continue
      }

      if (!ALLOWED_SVG_ATTRS.has(lowerName))
        continue

      const cleanValue = sanitizeSvgAttrValue(lowerTag, lowerName, attr.value)
      if (cleanValue === null) {
        errors.push(`Unsafe value rejected on attribute "${attr.name}".`)
        continue
      }

      const outAttrName = CANONICAL_ATTR_CASE[lowerName] ?? lowerName
      attrs.push(`${outAttrName}="${escapeXmlAttr(cleanValue)}"`)
    }

    const childrenParts: string[] = []
    for (let i = 0; i < el.childNodes.length; i++) {
      const child = el.childNodes[i]!
      if (child.nodeType === 1) {
        const serialized = serializeCleanElement(child as Element)
        if (serialized)
          childrenParts.push(serialized)
      }
      else if (child.nodeType === 3 && (lowerTag === 'text' || lowerTag === 'tspan' || lowerTag === 'title' || lowerTag === 'desc')) {
        const text = child.nodeValue ?? ''
        if (text)
          childrenParts.push(escapeXmlText(text))
      }
    }

    const attrSuffix = attrs.length ? ` ${attrs.join(' ')}` : ''
    if (!childrenParts.length)
      return `<${tagName}${attrSuffix}/>`
    return `<${tagName}${attrSuffix}>${childrenParts.join('')}</${tagName}>`
  }

  const dims = resolveSvgDimensions(root)
  // Normalize root width/height/viewBox so rasterization is deterministic and clamped.
  root.setAttribute('width', String(dims.width))
  root.setAttribute('height', String(dims.height))
  if (!root.getAttribute('viewBox') && !root.getAttribute('viewbox'))
    root.setAttribute('viewBox', `0 0 ${dims.width} ${dims.height}`)

  const sanitized = serializeCleanElement(root)
  if (!sanitized || nodeCount > MAX_SAFE_SVG_NODES) {
    return {
      valid: false,
      errors: errors.length ? errors : ['Failed to sanitize SVG document.'],
      width: dims.width,
      height: dims.height,
    }
  }

  return {
    valid: true,
    errors,
    sanitizedSvg: sanitized,
    width: dims.width,
    height: dims.height,
  }
}

/**
 * Fallback structural check for Node-only test environments without `DOMParser`.
 */
function sanitizeSvgWithoutDom(trimmed: string): SafeSvgValidationResult {
  const errors: string[] = []
  if (!/^<svg[\s>]/i.test(trimmed) || !/<\/svg>\s*$/i.test(trimmed))
    return { valid: false, errors: ['Root element must be <svg>.'], width: 256, height: 256 }
  if (/<(?:script|foreignObject|iframe|object|embed|image|feImage|use|style|link|a)\b/i.test(trimmed))
    errors.push('Forbidden SVG element detected.')
  if (/\bon[a-z]+\s*=/i.test(trimmed))
    errors.push('Event handler attributes are forbidden.')
  if (/(?:javascript|vbscript|data)\s*:/i.test(trimmed))
    errors.push('Unsafe URI scheme detected.')
  if (hasExternalCssUrlReference(trimmed))
    errors.push('External url(...) reference is forbidden.')

  if (errors.length)
    return { valid: false, errors, width: 256, height: 256 }

  const viewBoxMatch = /\bviewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(trimmed)
  const width = clampDimension(viewBoxMatch ? Number(viewBoxMatch[1]) : 256)
  const height = clampDimension(viewBoxMatch ? Number(viewBoxMatch[2]) : 256)
  return {
    valid: true,
    errors: [],
    sanitizedSvg: trimmed,
    width,
    height,
  }
}

function resolveSvgDimensions(root: Element): { width: number, height: number } {
  const rawViewBox = root.getAttribute('viewBox') ?? root.getAttribute('viewbox')
  if (rawViewBox) {
    const parts = rawViewBox.trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && Number.isFinite(parts[2]) && parts[2]! > 0 && Number.isFinite(parts[3]) && parts[3]! > 0) {
      return scaleDimensionsToCap(parts[2]!, parts[3]!)
    }
  }
  const attrW = parseNumericLength(root.getAttribute('width'))
  const attrH = parseNumericLength(root.getAttribute('height'))
  if (attrW && attrH)
    return scaleDimensionsToCap(attrW, attrH)
  return { width: 256, height: 256 }
}

function scaleDimensionsToCap(w: number, h: number): { width: number, height: number } {
  const maxSide = Math.max(w, h)
  if (maxSide <= MAX_SAFE_SVG_DIMENSION)
    return { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) }
  const ratio = MAX_SAFE_SVG_DIMENSION / maxSide
  return {
    width: Math.max(1, Math.round(w * ratio)),
    height: Math.max(1, Math.round(h * ratio)),
  }
}

function parseNumericLength(raw: string | null): number | undefined {
  if (!raw)
    return undefined
  const m = /^(\d+(?:\.\d+)?)(?:px)?$/i.exec(raw.trim())
  if (!m)
    return undefined
  const n = Number(m[1])
  return Number.isFinite(n) && n > 0 ? n : undefined
}

function clampDimension(n: number): number {
  if (!Number.isFinite(n) || n <= 0)
    return 256
  return Math.min(MAX_SAFE_SVG_DIMENSION, Math.max(1, Math.round(n)))
}

function sanitizeSvgAttrValue(tag: string, name: string, rawValue: string): string | null {
  const val = rawValue.trim()
  if (!val)
    return ''

  // Block any URI schemes or external url(...) references across all attributes.
  if (/(?:javascript|vbscript|data|file)\s*:/i.test(val))
    return null
  if (/https?:\/\/|\/\//i.test(val) && name !== 'xmlns')
    return null

  // url(...) is only allowed for local fragment IDs like `url(#grad_1)`.
  if (/url\s*\(/i.test(val)) {
    if (!/^url\(\s*#[-\w]+\s*\)$/i.test(val))
      return null
    return val
  }

  // Clamp expensive filter kernels to prevent GPU/CPU DoS.
  if (tag === 'fegaussianblur' && name === 'stddeviation')
    return clampNumericList(val, 0, MAX_SAFE_SVG_BLUR_STD_DEVIATION)
  if (tag === 'femorphology' && name === 'radius')
    return clampNumericList(val, 0, MAX_SAFE_SVG_MORPHOLOGY_RADIUS)

  if (name === 'font-family')
    return sanitizeFontFamilyValue(val)

  return val
}

function sanitizeInlineStyle(rawStyle: string): string {
  const cleanDecls: string[] = []
  for (const part of rawStyle.split(';')) {
    const colonIdx = part.indexOf(':')
    if (colonIdx <= 0)
      continue
    const prop = part.slice(0, colonIdx).trim().toLowerCase()
    const val = part.slice(colonIdx + 1).trim()
    if (!ALLOWED_INLINE_STYLE_PROPS.has(prop) || !val)
      continue
    if (/(?:javascript|vbscript|data|expression)\s*[:(]/i.test(val) || /@import/i.test(val))
      continue
    if (/url\s*\(/i.test(val) && !/^url\(\s*#[-\w]+\s*\)$/i.test(val))
      continue
    const safeVal = prop === 'font-family' ? sanitizeFontFamilyValue(val) : val
    cleanDecls.push(`${prop}: ${safeVal}`)
  }
  return cleanDecls.join('; ')
}

export function sanitizeFontFamilyValue(raw: string | string[]): string {
  const items = Array.isArray(raw) ? raw : raw.split(',')
  const cleaned = items
    .map(item => item.replace(/[^\w\u4E00-\u9FFF\s-]/g, '').trim())
    .filter(Boolean)
    .map(item => (/\s/.test(item) ? `'${item}'` : item))
  return cleaned.join(', ') || 'sans-serif'
}

export function sanitizeCssColorValue(raw: string | undefined, fallback = '#ffffff'): string {
  if (typeof raw !== 'string')
    return fallback
  const trimmed = raw.trim()
  if (/^#[0-9a-f]{3,8}$/i.test(trimmed))
    return trimmed
  if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*[\d.]+)?\s*\)$/i.test(trimmed))
    return trimmed
  return fallback
}

function clampNumericList(raw: string, min: number, max: number): string {
  const nums = raw
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number)
    .map(n => (Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min))
  return nums.length ? nums.join(' ') : String(min)
}

function hasExternalCssUrlReference(input: string): boolean {
  const lower = input.toLowerCase()
  let idx = 0
  while (true) {
    const pos = lower.indexOf('url(', idx)
    if (pos === -1)
      return false
    const close = lower.indexOf(')', pos + 4)
    if (close === -1)
      return true
    const inner = input.slice(pos + 4, close).trim().replace(/^['"]|['"]$/g, '').trim()
    if (inner && !/^#[-\w]+$/.test(inner))
      return true
    idx = close + 1
  }
}

function stripCodeFence(input: string): string {
  if (!input.startsWith('```') || !input.endsWith('```'))
    return input
  const firstNewline = input.indexOf('\n')
  const lastFence = input.lastIndexOf('```')
  if (firstNewline === -1 || lastFence <= firstNewline)
    return input
  const header = input.slice(3, firstNewline).trim().toLowerCase()
  if (header && header !== 'svg' && header !== 'xml' && header !== 'html')
    return input
  return input.slice(firstNewline + 1, lastFence).trim()
}

/**
 * Evaluate declarative sticker motion at a given segment-relative timestamp `relTimeMs`.
 * Pure math — works identically in real-time preview and offline frame-by-frame export (`compose.ts`).
 */
export interface SvgMotionDelta {
  offsetXNorm: number
  offsetYNorm: number
  scaleX: number
  scaleY: number
  rotationDeg: number
  opacityMultiplier: number
}

export function evaluateSvgStickerMotion(
  motion: ISvgStickerMotion | undefined,
  relTimeMs: number,
  durationMs: number,
): SvgMotionDelta {
  const neutral: SvgMotionDelta = {
    offsetXNorm: 0,
    offsetYNorm: 0,
    scaleX: 1,
    scaleY: 1,
    rotationDeg: 0,
    opacityMultiplier: 1,
  }
  if (!motion || motion.preset === 'none')
    return neutral

  const speed = clampNumber(motion.speed, 1, 0.05, 20)
  const amp = clampNumber(motion.amplitude, 1, 0, 2)
  const tSec = Math.max(0, relTimeMs) / 1000
  const phase = tSec * speed * Math.PI * 2

  switch (motion.preset) {
    case 'pulse': {
      const s = 1 + Math.sin(phase) * 0.12 * amp
      return { ...neutral, scaleX: s, scaleY: s }
    }
    case 'float': {
      return {
        ...neutral,
        offsetYNorm: Math.sin(phase) * 0.04 * amp,
        rotationDeg: Math.cos(phase * 0.5) * 3 * amp,
      }
    }
    case 'spin': {
      return {
        ...neutral,
        rotationDeg: (tSec * speed * 180 * amp) % 360,
      }
    }
    case 'wiggle': {
      return {
        ...neutral,
        rotationDeg: Math.sin(phase * 1.5) * 12 * amp,
      }
    }
    case 'bounce': {
      const bounce = Math.abs(Math.sin(phase * 0.5))
      const squash = 1 + (1 - bounce) * 0.08 * amp
      return {
        ...neutral,
        offsetYNorm: bounce * 0.07 * amp,
        scaleX: squash,
        scaleY: 2 - squash,
      }
    }
    case 'pop-in': {
      const introMs = Math.min(420 / speed, Math.max(120, durationMs * 0.45))
      if (relTimeMs >= introMs)
        return neutral
      const p = Math.max(0, Math.min(1, relTimeMs / introMs))
      // Damped spring overshoot curve: 0 -> ~1.14 -> 1.0
      const spring = 1 - Math.exp(-6 * p) * Math.cos(9 * p)
      const s = Math.max(0.01, 1 + (spring - 1) * amp)
      return {
        ...neutral,
        scaleX: p < 0.02 ? 0.05 : s,
        scaleY: p < 0.02 ? 0.05 : s,
        opacityMultiplier: Math.min(1, p * 3.5),
      }
    }
    default:
      return neutral
  }
}

export function sanitizedSvgToDataUrl(sanitizedSvg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sanitizedSvg)}`
}

export async function rasterizeSafeSvgToBitmap(
  rawSvg: string,
  scale = 2,
): Promise<RenderedSvgBitmap> {
  const checked = sanitizeSvgMarkup(rawSvg)
  if (!checked.valid || !checked.sanitizedSvg)
    throw new Error(`[renderer] unsafe or invalid SVG rejected: ${checked.errors.join('; ')}`)

  const maxScale = MAX_SAFE_SVG_DIMENSION / Math.max(checked.width, checked.height)
  const effectiveScale = Math.max(1, Math.min(scale, maxScale))
  const pixelW = Math.max(1, Math.round(checked.width * effectiveScale))
  const pixelH = Math.max(1, Math.round(checked.height * effectiveScale))

  const img = new Image(pixelW, pixelH)
  img.src = sanitizedSvgToDataUrl(checked.sanitizedSvg)
  await img.decode()

  const canvas = new OffscreenCanvas(pixelW, pixelH)
  const ctx = canvas.getContext('2d')
  if (!ctx)
    throw new Error('rasterizeSafeSvgToBitmap: 2d context unavailable')
  ctx.drawImage(img, 0, 0, pixelW, pixelH)
  const bitmap = await createImageBitmap(canvas)
  return {
    bitmap,
    width: checked.width,
    height: checked.height,
  }
}

function clampNumber(val: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val))
    return fallback
  return Math.min(max, Math.max(min, val))
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}
