import { createValidator, createVideoProtocolManager } from '@video-editor/protocol'
import { describe, expect, it } from 'vitest'
import { compileFlowerTextToSvg, hasFlowerTextFeatures } from './flower-text'
import {
  listProceduralScenes,
  resolveSceneDefinition,
  resolveSceneParams,
  validateProceduralSceneDefinition,
} from './procedural-scene'
import {
  evaluateSvgStickerMotion,
  sanitizeCssColorValue,
  sanitizeFontFamilyValue,
  sanitizeSvgMarkup,
} from './safe-svg'
import {
  applyFlowerTextPreset,
  buildProceduralSceneSegmentPayload,
  buildSvgStickerSegmentPayload,
  BUILT_IN_3D_LUT_FILTERS,
  BUILT_IN_FLOWER_TEXT_PRESETS,
  BUILT_IN_PROCEDURAL_SCENES,
  BUILT_IN_SVG_STICKER_PRESETS,
} from './seeds/ai-native-catalog'
import { buildTextCss } from './text'
import {
  generateProceduralCubeLut,
  parseCubeLut,
  resolveProtocolLutDefinition,
} from './timeline/lut-filter'
import { computeMaskUniforms } from './timeline/mask-chroma'
import { validateCustomShaderDefinition } from './timeline/protocol-shaders'

describe('safe-svg security sanitizer', () => {
  it('accepts clean vector SVG and unwraps markdown code fences', () => {
    const fenced = '```svg\n<svg viewBox="0 0 200 100"><rect x="0" y="0" width="200" height="100" fill="#ff0055"/><text x="100" y="60">OK</text></svg>\n```'
    const result = sanitizeSvgMarkup(fenced)
    expect(result.valid).toBe(true)
    expect(result.width).toBe(200)
    expect(result.height).toBe(100)
    expect(result.sanitizedSvg).toContain('<rect')
    expect(result.sanitizedSvg).toContain('OK')
  })

  it('strips or rejects <script>, <foreignObject>, event handlers, and external URLs', () => {
    const malicious = `<svg viewBox="0 0 100 100" onload="alert(1)">
      <script>alert('xss')</script>
      <foreignObject width="100" height="100"><iframe src="https://evil.example"></iframe></foreignObject>
      <image href="https://evil.example/spy.png" width="50" height="50"/>
      <rect width="100" height="100" fill="url(https://evil.example/steal)" onclick="steal()"/>
      <circle cx="50" cy="50" r="25" fill="#00ff88"/>
    </svg>`
    const result = sanitizeSvgMarkup(malicious)
    if (result.valid) {
      expect(result.sanitizedSvg).not.toMatch(/<script/i)
      expect(result.sanitizedSvg).not.toMatch(/<foreignObject/i)
      expect(result.sanitizedSvg).not.toMatch(/<image/i)
      expect(result.sanitizedSvg).not.toMatch(/onload|onclick/i)
      expect(result.sanitizedSvg).not.toMatch(/evil\.example/i)
      expect(result.sanitizedSvg).toContain('<circle')
    }
    else {
      expect(result.errors.length).toBeGreaterThan(0)
    }
  })

  it('rejects XML DOCTYPE / ENTITY XXE payloads', () => {
    const xxe = `<!DOCTYPE svg [<!ENTITY xxe "boom">]><svg viewBox="0 0 10 10"><text>&xxe;</text></svg>`
    const result = sanitizeSvgMarkup(xxe)
    expect(result.valid).toBe(false)
    expect(result.errors[0]).toMatch(/DOCTYPE|ENTITY/i)
  })

  it('evaluates deterministic time-parameterized sticker motions for preview and compose', () => {
    const t0 = evaluateSvgStickerMotion({ preset: 'bounce', speed: 1, amplitude: 1 }, 0, 3000)
    const t500 = evaluateSvgStickerMotion({ preset: 'bounce', speed: 1, amplitude: 1 }, 500, 3000)
    expect(t500.offsetYNorm).toBeGreaterThan(t0.offsetYNorm)

    const popStart = evaluateSvgStickerMotion({ preset: 'pop-in', speed: 1, amplitude: 1 }, 10, 3000)
    const popSettled = evaluateSvgStickerMotion({ preset: 'pop-in', speed: 1, amplitude: 1 }, 1500, 3000)
    expect(popStart.scaleX).toBeLessThan(1)
    expect(popSettled.scaleX).toBe(1)
  })

  it('hardens CSS color and fontFamily string builders against injection', () => {
    expect(sanitizeCssColorValue('red; background: url(https://evil.com)', '#ffffff')).toBe('#ffffff')
    expect(sanitizeFontFamilyValue(`Inter"; background: url(https://evil.com);`)).not.toContain(';')
    const css = buildTextCss({
      content: 'Safe',
      fill: '#00ff00; position: fixed',
      fontFamily: 'PingFang SC; color: red',
    })
    expect(css).not.toContain('position: fixed')
    expect(css).toContain('color: #ffffff')
  })
})

describe('declarative flower text SVG compiler', () => {
  it('compiles multi-stroke, gradient, 3D extrusion, rounded badge, and keyword highlights cleanly', () => {
    const texts = [
      {
        content: '限时免费领取 VIP 福利 <script>',
        fontSize: 48,
        fillGradient: {
          type: 'linear' as const,
          angle: 90,
          stops: [
            { offset: 0, color: '#fff59d' },
            { offset: 1, color: '#ff6f00' },
          ],
        },
        strokes: [
          { color: '#111827', width: 8 },
          { color: '#ffffff', width: 3 },
        ],
        extrude: { offsetX: 4, offsetY: 5, color: '#000000' },
        highlights: [
          { keyword: 'VIP', fill: '#00f5d4', scale: 1.2 },
        ],
        background: {
          color: '#ef4444',
          cornerRadius: 20,
          paddingX: 24,
          paddingY: 12,
          borderColor: '#fde047',
          borderWidth: 3,
        },
      },
    ]
    expect(hasFlowerTextFeatures(texts)).toBe(true)
    const compiled = compileFlowerTextToSvg(texts)
    expect(compiled.width).toBeGreaterThan(100)
    expect(compiled.height).toBeGreaterThan(48)
    expect(compiled.svg).toContain('<linearGradient')
    expect(compiled.svg).toContain('<rect')
    expect(compiled.svg).toContain('&lt;script&gt;')
    expect(compiled.svg).not.toContain('<script>')
  })
})

describe('3D LUT (.cube) parser & protocol resolver', () => {
  it('parses a procedural 3D .cube LUT into a (N*N) x N RGBA Hald strip', () => {
    const cube = generateProceduralCubeLut('Identity 4', 4, (r, g, b) => [r, g, b])
    const parsed = parseCubeLut(cube)
    expect(parsed.title).toBe('Identity 4')
    expect(parsed.size).toBe(4)
    expect(parsed.stripWidth).toBe(16)
    expect(parsed.stripHeight).toBe(4)
    expect(parsed.rgba.byteLength).toBe(16 * 4 * 4)

    // Voxel (r=3, g=3, b=3) sits at x = 3*4 + 3 = 15, y = 3 -> white (255, 255, 255, 255)
    const whiteIdx = (3 * 16 + 15) * 4
    expect(parsed.rgba[whiteIdx]).toBe(255)
    expect(parsed.rgba[whiteIdx + 1]).toBe(255)
    expect(parsed.rgba[whiteIdx + 2]).toBe(255)
    expect(parsed.rgba[whiteIdx + 3]).toBe(255)
  })

  it('resolves custom protocol.luts definitions by filterId', () => {
    const cube = generateProceduralCubeLut('Warm 2', 2, (r, g, b) => [Math.min(1, r + 0.1), g, b * 0.9])
    const def = resolveProtocolLutDefinition({
      id: 'p1',
      version: '1.0.0',
      width: 1280,
      height: 720,
      fps: 30,
      tracks: [],
      luts: [{ id: 'custom-warm', name: 'Custom Warm', cube }],
    }, {
      segmentType: 'filter',
      segmentId: 'seg-1',
      filterId: 'custom-warm',
      name: 'Custom Warm',
      intensity: 0.75,
    })
    expect(def).toBeDefined()
    expect(def?.id).toBe('custom-warm')
  })
})

describe('extended masks, shader DoS guardrails, and built-in AI-Native seed catalog', () => {
  it('maps heart, star, roundCorner, and expansion in computeMaskUniforms', () => {
    const heart = computeMaskUniforms({ shape: 'heart', center: [0, 0], size: [0.6, 0.6], expansion: 0.1 })
    const star = computeMaskUniforms({ shape: 'star', center: [0, 0], size: [0.8, 0.8], roundCorner: 0.4 })
    expect(heart.uShape).toBe(2)
    expect(heart.uExpansion).toBeCloseTo(0.1)
    expect(star.uShape).toBe(3)
    expect(star.uRoundCorner).toBeCloseTo(0.4)
  })

  it('rejects unbounded while loops in custom GLSL shaders', () => {
    const bad = validateCustomShaderDefinition({
      id: 'hang-gpu',
      name: 'Hang',
      kind: 'effect',
      fragment: `in vec2 vTextureCoord; out vec4 finalColor; void main() { while(true) {} finalColor = vec4(1.0); }`,
    })
    expect(bad.valid).toBe(false)
    expect(bad.errors.some(e => e.includes('while'))).toBe(true)
  })

  it('exposes ready-to-use official 3D LUTs, Flower Text presets, and sanitized SVG stickers', () => {
    expect(BUILT_IN_3D_LUT_FILTERS.length).toBeGreaterThanOrEqual(8)
    expect(BUILT_IN_FLOWER_TEXT_PRESETS.length).toBeGreaterThanOrEqual(8)
    expect(BUILT_IN_SVG_STICKER_PRESETS.length).toBeGreaterThanOrEqual(8)

    const sampleFlower = applyFlowerTextPreset(BUILT_IN_FLOWER_TEXT_PRESETS[0]!, '测试花字')
    expect(sampleFlower.content).toBe('测试花字')

    const sampleSticker = buildSvgStickerSegmentPayload(BUILT_IN_SVG_STICKER_PRESETS[0]!)
    expect(sampleSticker.format).toBe('svg')
    expect(sampleSticker.url.startsWith('data:image/svg+xml')).toBe(true)
  })
})

describe('procedural frame(t) scene validation, overrides, and protocol rules', () => {
  it('registers 6 built-in procedural frame(t) shots (3 canvas2d + 3 shader) that all pass validation', () => {
    expect(BUILT_IN_PROCEDURAL_SCENES.length).toBeGreaterThanOrEqual(6)
    expect(listProceduralScenes().length).toBeGreaterThanOrEqual(6)

    for (const scene of BUILT_IN_PROCEDURAL_SCENES) {
      const check = validateProceduralSceneDefinition(scene)
      expect(check.valid, `${scene.id}: ${check.errors.join(', ')}`).toBe(true)
      const payload = buildProceduralSceneSegmentPayload(scene)
      expect(payload.type).toBe('scene')
      expect(payload.sceneId).toBe(scene.id)
      expect(payload.url).toBe(`scene://builtin/${scene.id}`)
    }
  })

  it('blocks network/storage/eval APIs in canvas2d scenes and while loops in shader scenes', () => {
    for (const forbidden of ['fetch("https://evil.test")', 'new WebSocket("wss://x")', 'eval("1")', 'localStorage.getItem("k")']) {
      const check = validateProceduralSceneDefinition({
        id: 'bad-c2d',
        name: 'Bad Canvas2D',
        runtime: 'canvas2d',
        code: `function frame(ctx, state) { ${forbidden}; }`,
      })
      expect(check.valid).toBe(false)
    }

    const badShader = validateProceduralSceneDefinition({
      id: 'bad-shader',
      name: 'Bad Shader',
      runtime: 'shader',
      code: 'in vec2 vTextureCoord; out vec4 finalColor; void main() { while(true) {} finalColor = vec4(1.0); }',
    })
    expect(badShader.valid).toBe(false)
  })

  it('merges non-destructive segment overrides over paramsSchema defaults and resolves protocol.scenes', () => {
    const hero = BUILT_IN_PROCEDURAL_SCENES.find(s => s.id === 'scene-kinetic-title')!
    const merged = resolveSceneParams(hero, { title: 'HELLO CREATLY', accentColor: '#ff0066' })
    expect(merged.title).toBe('HELLO CREATLY')
    expect(merged.accentColor).toBe('#ff0066')
    expect(merged.subtitle).toBe('Pure frame(t) Procedural Motion Shot')

    const resolvedFromShaderBridge = resolveSceneDefinition({
      id: 'p-scene',
      version: '1.0.0',
      width: 1280,
      height: 720,
      fps: 30,
      shaders: [{
        id: 'bridge-shot',
        name: 'Bridge Shot',
        kind: 'scene',
        fragment: 'in vec2 vTextureCoord; out vec4 finalColor; void main() { finalColor = vec4(vTextureCoord, 0.5, 1.0); }',
      }],
      tracks: [],
    }, 'bridge-shot')
    expect(resolvedFromShaderBridge?.runtime).toBe('shader')
  })

  it('validates type: "scene" frames segments in Ajv and preserves seamless fromTime on splitSegment', () => {
    const validator = createValidator()
    const validProtocol = validator.verify({
      id: 'scene-proto',
      version: '1.0.0',
      width: 1280,
      height: 720,
      fps: 30,
      scenes: [{
        id: 'custom-shot',
        name: 'Custom Shot',
        runtime: 'canvas2d',
        code: 'ctx.fillStyle = "#112233"; ctx.fillRect(0, 0, width, height);',
      }],
      tracks: [{
        trackId: 'frames-main',
        trackType: 'frames',
        isMain: true,
        children: [{
          id: 'shot-1',
          segmentType: 'frames',
          type: 'scene',
          sceneId: 'custom-shot',
          url: 'scene://custom/custom-shot',
          startTime: 0,
          endTime: 4000,
          playRate: 1.5,
          overrides: { title: 'Override OK', speed: 2, badges: [1, 2] },
        }],
      }],
    })
    expect(validProtocol.scenes?.[0]?.id).toBe('custom-shot')

    // Missing sceneId on type: 'scene' must fail schema verification
    const invalidSegment: Record<string, unknown> & { segmentType: 'frames' } = {
      id: 'missing-scene-id',
      segmentType: 'frames',
      type: 'scene',
      url: 'scene://custom/none',
      startTime: 0,
      endTime: 2000,
    }
    expect(() => validator.verifySegment(invalidSegment)).toThrow()

    // Splitting a type: 'scene' clip advances right.fromTime by (cut - start) * playRate
    const manager = createVideoProtocolManager(validProtocol)
    const split = manager.splitSegment('shot-1', 1000)
    expect(split.success).toBe(true)
    const rightSeg = manager.getSegment(split.rightId, 'frames')
    expect(rightSeg?.type).toBe('scene')
    if (rightSeg?.type === 'scene')
      expect(rightSeg.fromTime).toBeCloseTo(1500)

    // Persisting an Agent-authored scene via upsertScene survives exportProtocol() + reload!
    const upserted = manager.upsertScene({
      id: 'agent-persisted-shot',
      name: 'Agent Persisted Shot',
      runtime: 'canvas2d',
      paramsSchema: {
        title: { type: 'text', label: '主标题', default: 'PERSISTED OK' },
      },
      code: 'ctx.fillStyle = "#0ea5e9"; ctx.fillRect(0, 0, width, height);',
    })
    expect(upserted.success).toBe(true)

    const serialized = JSON.parse(JSON.stringify(manager.exportProtocol()))
    const reloadedManager = createVideoProtocolManager(serialized)
    const resolvedAfterReload = resolveSceneDefinition(reloadedManager.exportProtocol(), 'agent-persisted-shot')
    expect(resolvedAfterReload?.name).toBe('Agent Persisted Shot')
    expect(resolvedAfterReload?.paramsSchema?.title?.default).toBe('PERSISTED OK')

    expect(reloadedManager.removeScene('agent-persisted-shot').success).toBe(true)
    expect(resolveSceneDefinition(reloadedManager.exportProtocol(), 'agent-persisted-shot')).toBeUndefined()
  })
})
