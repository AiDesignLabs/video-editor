import type { IStroke, ITextBasic, ITextGradient, ITextHighlight } from '@video-editor/shared'
import type { RenderedTextBitmap } from './text-bitmap'
import { sanitizeCssColorValue, sanitizeFontFamilyValue } from './safe-svg'
import { resolveTextRasterScale } from './text-bitmap'

export function hasFlowerTextFeatures(texts: readonly ITextBasic[]): boolean {
  return texts.some(line => Boolean(
    line.fillGradient
    || (line.strokes && line.strokes.length > 0)
    || line.extrude
    || (line.highlights && line.highlights.length > 0)
    || (line.background && (
      typeof line.background.paddingX === 'number'
      || typeof line.background.paddingY === 'number'
      || typeof line.background.cornerRadius === 'number'
      || line.background.borderColor
    )),
  ))
}

interface TokenSpan {
  text: string
  highlight?: ITextHighlight
}

interface MeasuredFlowerLine {
  line: ITextBasic
  fontSize: number
  fontFamily: string
  fontWeight: string
  fontStyle: string
  letterSpacing: number
  lineHeight: number
  tokens: TokenSpan[]
  tokenWidths: number[]
  contentWidth: number
  padX: number
  padY: number
  boxWidth: number
  boxHeight: number
  maxStrokeOutset: number
}

export interface CompiledFlowerSvg {
  svg: string
  width: number
  height: number
}

const MAX_RASTER_DIM = 8192

/**
 * Compile multi-layer Flower Text (`ITextBasic[]`) into a pure, deterministic `<svg>` document.
 *
 * Security invariants:
 * - Zero `<foreignObject>`, zero raw HTML, zero inline scripts.
 * - All text content is XML-escaped inside `<text>` / `<tspan>`.
 * - All colors pass `sanitizeCssColorValue`; all font names pass `sanitizeFontFamilyValue`;
 *   all numeric coordinates and dimensions are finite clamped numbers.
 */
export function compileFlowerTextToSvg(
  texts: readonly ITextBasic[],
  measureTextWidth?: (text: string, fontCss: string, letterSpacing: number) => number,
): CompiledFlowerSvg {
  const activeLines = texts.filter(item => Boolean(item.content))
  if (!activeLines.length) {
    return {
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" viewBox="0 0 1 1"/>',
      width: 1,
      height: 1,
    }
  }

  const measurer = measureTextWidth ?? createCanvasTextMeasurer()
  const measuredLines: MeasuredFlowerLine[] = activeLines.map((line) => {
    const fontSize = clampNum(line.fontSize, 40, 8, 400)
    const fontFamily = line.fontFamily ? sanitizeFontFamilyValue(line.fontFamily) : 'sans-serif'
    const fontWeight = line.fontWeight ?? 'bold'
    const fontStyle = line.fontStyle ?? 'normal'
    const letterSpacing = clampNum(line.letterSpacing, 0, -20, 120)
    const lineHeight = clampNum(line.leading, Math.round(fontSize * 1.32), fontSize * 0.8, 600)
    const tokens = tokenizeHighlights(line.content, line.highlights)

    const tokenWidths = tokens.map((tok) => {
      const scale = clampNum(tok.highlight?.scale, 1, 0.5, 3)
      const scaledSize = fontSize * scale
      const fontCss = `${fontStyle} ${fontWeight} ${scaledSize}px ${fontFamily}`
      return measurer(tok.text, fontCss, letterSpacing)
    })
    const contentWidth = Math.max(1, tokenWidths.reduce((acc, w) => acc + w, 0))

    const strokes = collectLineStrokes(line)
    const maxStrokeWidth = strokes.reduce((max, s) => Math.max(max, clampNum(s.width, 0, 0, 80)), 0)
    const extrudeX = line.extrude ? Math.abs(clampNum(line.extrude.offsetX, 0, -64, 64)) : 0
    const extrudeY = line.extrude ? Math.abs(clampNum(line.extrude.offsetY, 0, -64, 64)) : 0
    const shadowReach = line.dropShadow
      ? Math.abs(clampNum(line.dropShadow.distance, 0, 0, 100)) + clampNum(line.dropShadow.blur, 0, 0, 100)
      : 0
    const maxStrokeOutset = Math.ceil(maxStrokeWidth + Math.max(extrudeX, extrudeY) + shadowReach + 6)

    const padX = line.background ? clampNum(line.background.paddingX, Math.round(fontSize * 0.36), 0, 200) : 0
    const padY = line.background ? clampNum(line.background.paddingY, Math.round(fontSize * 0.18), 0, 200) : 0
    const maxHighlightScale = tokens.reduce((m, t) => Math.max(m, clampNum(t.highlight?.scale, 1, 0.5, 3)), 1)
    const effectiveLineHeight = Math.ceil(lineHeight * maxHighlightScale)

    return {
      line,
      fontSize,
      fontFamily,
      fontWeight,
      fontStyle,
      letterSpacing,
      lineHeight: effectiveLineHeight,
      tokens,
      tokenWidths,
      contentWidth,
      padX,
      padY,
      boxWidth: contentWidth + padX * 2,
      boxHeight: effectiveLineHeight + padY * 2,
      maxStrokeOutset,
    }
  })

  const maxOutset = measuredLines.reduce((m, l) => Math.max(m, l.maxStrokeOutset), 8)
  const innerWidth = Math.max(...measuredLines.map(l => l.boxWidth))
  const lineGap = 8
  const innerHeight = measuredLines.reduce((sum, l, idx) => sum + l.boxHeight + (idx > 0 ? lineGap : 0), 0)

  const totalWidth = Math.max(1, Math.ceil(innerWidth + maxOutset * 2))
  const totalHeight = Math.max(1, Math.ceil(innerHeight + maxOutset * 2))

  const defs: string[] = []
  const body: string[] = []
  let defSeq = 0

  const registerGradient = (grad: ITextGradient): string => {
    const id = `ve_grad_${++defSeq}`
    const stopsXml = grad.stops
      .slice(0, 12)
      .map((s) => {
        const offsetPct = (clampNum(s.offset, 0, 0, 1) * 100).toFixed(1)
        const color = sanitizeCssColorValue(s.color, '#ffffff')
        return `<stop offset="${offsetPct}%" stop-color="${escapeXml(color)}"/>`
      })
      .join('')

    if (grad.type === 'radial') {
      defs.push(`<radialGradient id="${id}" cx="50%" cy="50%" r="50%">${stopsXml}</radialGradient>`)
    }
    else {
      const angleDeg = clampNum(grad.angle, 90, -360, 360)
      const rad = (angleDeg * Math.PI) / 180
      const x1 = (50 - Math.cos(rad) * 50).toFixed(1)
      const y1 = (50 - Math.sin(rad) * 50).toFixed(1)
      const x2 = (50 + Math.cos(rad) * 50).toFixed(1)
      const y2 = (50 + Math.sin(rad) * 50).toFixed(1)
      defs.push(`<linearGradient id="${id}" x1="${x1}%" y1="${y1}%" x2="${x2}%" y2="${y2}%">${stopsXml}</linearGradient>`)
    }
    return `url(#${id})`
  }

  let cursorY = maxOutset
  for (let i = 0; i < measuredLines.length; i++) {
    const item = measuredLines[i]!
    const { line } = item
    const align = line.align ?? 'center'
    let boxX = maxOutset
    if (align === 'center')
      boxX = maxOutset + (innerWidth - item.boxWidth) / 2
    else if (align === 'right')
      boxX = maxOutset + (innerWidth - item.boxWidth)

    const textStartX = boxX + item.padX
    // Baseline positioned at ~78% of lineHeight inside the padded box
    const baselineY = cursorY + item.padY + item.lineHeight * 0.78

    let groupFilterAttr = ''
    if (line.dropShadow?.color && (line.dropShadow.distance !== undefined || line.dropShadow.blur !== undefined)) {
      const filterId = `ve_sh_${++defSeq}`
      const dist = clampNum(line.dropShadow.distance, 4, -100, 100)
      const angle = (clampNum(line.dropShadow.angle, 45, -360, 360) * Math.PI) / 180
      const dx = (Math.cos(angle) * dist).toFixed(2)
      const dy = (Math.sin(angle) * dist).toFixed(2)
      const stdDev = (clampNum(line.dropShadow.blur, 0, 0, 64) / 2).toFixed(2)
      const floodColor = sanitizeCssColorValue(line.dropShadow.color, '#000000')
      const floodOpacity = clampNum(line.dropShadow.opacity, 0.85, 0, 1).toFixed(2)
      defs.push(
        `<filter id="${filterId}" x="-35%" y="-35%" width="170%" height="170%">`
        + `<feDropShadow dx="${dx}" dy="${dy}" stdDeviation="${stdDev}" flood-color="${escapeXml(floodColor)}" flood-opacity="${floodOpacity}"/>`
        + `</filter>`,
      )
      groupFilterAttr = ` filter="url(#${filterId})"`
    }

    const lineLayers: string[] = []

    // 1. Optional rounded bubble / badge background
    if (line.background?.color) {
      const bgFill = sanitizeCssColorValue(line.background.color, '#000000')
      const bgOpacity = clampNum(line.background.opacity, 1, 0, 1)
      const rx = clampNum(line.background.cornerRadius, 12, 0, 200)
      const borderWidth = clampNum(line.background.borderWidth, 0, 0, 32)
      const borderAttr = borderWidth > 0 && line.background.borderColor
        ? ` stroke="${escapeXml(sanitizeCssColorValue(line.background.borderColor, '#ffffff'))}" stroke-width="${borderWidth}"`
        : ''
      lineLayers.push(
        `<rect x="${boxX.toFixed(2)}" y="${cursorY.toFixed(2)}" width="${item.boxWidth.toFixed(2)}" height="${item.boxHeight.toFixed(2)}" rx="${rx}" ry="${rx}" fill="${escapeXml(bgFill)}" fill-opacity="${bgOpacity}"${borderAttr}/>`,
      )
    }

    const baseTextAttrs = `font-family="${escapeXml(item.fontFamily)}" font-size="${item.fontSize}" font-weight="${item.fontWeight}" font-style="${item.fontStyle}" letter-spacing="${item.letterSpacing}"`

    // Pre-register gradient fill for main text and any highlight tokens
    const mainFillPaint = line.fillGradient?.stops?.length
      ? registerGradient(line.fillGradient)
      : escapeXml(sanitizeCssColorValue(line.fill, '#ffffff'))

    const tokenHighlightPaints = item.tokens.map((tok) => {
      if (tok.highlight?.fillGradient?.stops?.length)
        return registerGradient(tok.highlight.fillGradient)
      if (tok.highlight?.fill)
        return escapeXml(sanitizeCssColorValue(tok.highlight.fill, '#ffeb3b'))
      return undefined
    })

    const buildTspans = (mode: 'plain' | 'fill' | 'highlight-stroke'): string => {
      return item.tokens
        .map((tok, idx) => {
          const scale = clampNum(tok.highlight?.scale, 1, 0.5, 3)
          const sizeAttr = scale !== 1 ? ` font-size="${(item.fontSize * scale).toFixed(1)}"` : ''
          if (mode === 'fill') {
            const hlPaint = tokenHighlightPaints[idx]
            const fillAttr = hlPaint ? ` fill="${hlPaint}"` : ''
            return `<tspan${sizeAttr}${fillAttr}>${escapeXml(tok.text)}</tspan>`
          }
          if (mode === 'highlight-stroke') {
            const hlStroke = tok.highlight?.stroke
            if (!hlStroke?.color || !hlStroke.width)
              return `<tspan${sizeAttr} stroke="none" fill="none">${escapeXml(tok.text)}</tspan>`
            const sColor = escapeXml(sanitizeCssColorValue(hlStroke.color, '#000000'))
            const sWidth = clampNum(hlStroke.width, 2, 0, 80) * 2
            const sOp = clampNum(hlStroke.opacity, 1, 0, 1)
            return `<tspan${sizeAttr} stroke="${sColor}" stroke-width="${sWidth}" stroke-opacity="${sOp}" stroke-linejoin="round" stroke-linecap="round" fill="none">${escapeXml(tok.text)}</tspan>`
          }
          return `<tspan${sizeAttr}>${escapeXml(tok.text)}</tspan>`
        })
        .join('')
    }

    const plainSpans = buildTspans('plain')

    // 2. Optional 3D extrusion layer behind all strokes
    if (line.extrude?.color) {
      const exColor = escapeXml(sanitizeCssColorValue(line.extrude.color, '#000000'))
      const exX = (textStartX + clampNum(line.extrude.offsetX, 4, -64, 64)).toFixed(2)
      const exY = (baselineY + clampNum(line.extrude.offsetY, 4, -64, 64)).toFixed(2)
      const outermostStroke = collectLineStrokes(line)[0]
      const exStrokeWidth = outermostStroke ? clampNum(outermostStroke.width, 0, 0, 80) * 2 : 0
      const exStrokeAttr = exStrokeWidth > 0
        ? ` stroke="${exColor}" stroke-width="${exStrokeWidth}" stroke-linejoin="round" stroke-linecap="round"`
        : ''
      lineLayers.push(
        `<text x="${exX}" y="${exY}" ${baseTextAttrs} fill="${exColor}"${exStrokeAttr}>${plainSpans}</text>`,
      )
    }

    // 3. Stacked outer strokes (outermost -> innermost). Doubling stroke-width on a
    // fill="none" back-layer produces a clean outer stroke of `width` px once the fill sits on top.
    const strokes = collectLineStrokes(line)
    for (const stroke of strokes) {
      const width = clampNum(stroke.width, 0, 0, 80)
      if (width <= 0 || !stroke.color)
        continue
      const sColor = escapeXml(sanitizeCssColorValue(stroke.color, '#000000'))
      const sOpacity = clampNum(stroke.opacity, 1, 0, 1)
      lineLayers.push(
        `<text x="${textStartX.toFixed(2)}" y="${baselineY.toFixed(2)}" ${baseTextAttrs} fill="none" stroke="${sColor}" stroke-width="${(width * 2).toFixed(2)}" stroke-opacity="${sOpacity}" stroke-linejoin="round" stroke-linecap="round">${plainSpans}</text>`,
      )
    }

    // 4. Optional per-keyword highlight stroke override
    if (item.tokens.some(t => Boolean(t.highlight?.stroke?.width))) {
      lineLayers.push(
        `<text x="${textStartX.toFixed(2)}" y="${baselineY.toFixed(2)}" ${baseTextAttrs} fill="none">${buildTspans('highlight-stroke')}</text>`,
      )
    }

    // 5. Crisp top fill layer (solid or multi-stop gradient + keyword fill overrides)
    const decoAttr = line.underline ? ' text-decoration="underline"' : ''
    lineLayers.push(
      `<text x="${textStartX.toFixed(2)}" y="${baselineY.toFixed(2)}" ${baseTextAttrs} fill="${mainFillPaint}"${decoAttr}>${buildTspans('fill')}</text>`,
    )

    body.push(`<g${groupFilterAttr}>${lineLayers.join('')}</g>`)
    cursorY += item.boxHeight + lineGap
  }

  const defsBlock = defs.length ? `<defs>${defs.join('')}</defs>` : ''
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${totalHeight}" viewBox="0 0 ${totalWidth} ${totalHeight}">${defsBlock}${body.join('')}</svg>`
  return { svg, width: totalWidth, height: totalHeight }
}

export async function renderFlowerTextToImageBitmap(
  texts: readonly ITextBasic[],
  scale: number = resolveTextRasterScale(),
): Promise<RenderedTextBitmap> {
  if (typeof document !== 'undefined' && document.fonts?.ready)
    await document.fonts.ready

  const compiled = compileFlowerTextToSvg(texts)
  const maxScale = MAX_RASTER_DIM / Math.max(compiled.width, compiled.height)
  const effectiveScale = Math.max(1, Math.min(scale, maxScale))
  const pxW = Math.max(1, Math.round(compiled.width * effectiveScale))
  const pxH = Math.max(1, Math.round(compiled.height * effectiveScale))

  // Scale root width/height while keeping viewBox intact so vectors rasterize crisply at high DPI.
  const scaledSvg = compiled.svg.replace(
    /^<svg([^>]*?)\swidth="\d+"\sheight="\d+"/,
    `<svg$1 width="${pxW}" height="${pxH}"`,
  )

  const img = new Image(pxW, pxH)
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(scaledSvg)}`
  await img.decode()

  const canvas = new OffscreenCanvas(pxW, pxH)
  const ctx = canvas.getContext('2d')
  if (!ctx)
    throw new Error('renderFlowerTextToImageBitmap: 2d context unavailable')
  ctx.drawImage(img, 0, 0, pxW, pxH)
  const bitmap = await createImageBitmap(canvas)
  return {
    bitmap,
    width: compiled.width,
    height: compiled.height,
    scale: effectiveScale,
  }
}

function collectLineStrokes(line: ITextBasic): IStroke[] {
  if (line.strokes && line.strokes.length > 0) {
    // Ensure wider strokes draw first (outermost to innermost) so inner strokes remain visible.
    return [...line.strokes].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))
  }
  if (line.stroke?.color && typeof line.stroke.width === 'number' && line.stroke.width > 0)
    return [line.stroke]
  return []
}

function tokenizeHighlights(content: string, highlights: readonly ITextHighlight[] | undefined): TokenSpan[] {
  if (!content)
    return []
  const validRules = (highlights ?? []).filter(h => typeof h.keyword === 'string' && h.keyword.length > 0)
  if (!validRules.length)
    return [{ text: content }]

  const spans: TokenSpan[] = []
  let index = 0
  while (index < content.length) {
    let bestMatch: { pos: number, rule: ITextHighlight } | undefined
    for (const rule of validRules) {
      const pos = content.indexOf(rule.keyword, index)
      if (pos === -1)
        continue
      if (!bestMatch || pos < bestMatch.pos || (pos === bestMatch.pos && rule.keyword.length > bestMatch.rule.keyword.length))
        bestMatch = { pos, rule }
    }
    if (!bestMatch) {
      spans.push({ text: content.slice(index) })
      break
    }
    if (bestMatch.pos > index)
      spans.push({ text: content.slice(index, bestMatch.pos) })
    spans.push({ text: bestMatch.rule.keyword, highlight: bestMatch.rule })
    index = bestMatch.pos + bestMatch.rule.keyword.length
  }
  return spans
}

function createCanvasTextMeasurer() {
  let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(16, 16)
    ctx = c.getContext('2d')
  }
  else if (typeof document !== 'undefined') {
    const c = document.createElement('canvas')
    ctx = c.getContext('2d')
  }

  return (text: string, fontCss: string, letterSpacing: number): number => {
    if (!text)
      return 0
    const charCount = Array.from(text).length
    const extraSpacing = Math.max(0, charCount - 1) * letterSpacing
    if (ctx) {
      ctx.font = fontCss
      return Math.ceil(ctx.measureText(text).width + extraSpacing)
    }
    // Deterministic fallback for headless Node unit tests without Canvas 2D
    const sizeMatch = /(\d+(?:\.\d+)?)px/.exec(fontCss)
    const size = sizeMatch ? Number(sizeMatch[1]) : 32
    let units = 0
    for (const ch of text)
      units += ch.charCodeAt(0) > 255 ? 1 : 0.6
    return Math.ceil(units * size + extraSpacing)
  }
}

function clampNum(val: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val))
    return fallback
  return Math.min(max, Math.max(min, val))
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}
