import { ref } from '@vue/reactivity'
import { describe, expect, it } from 'vitest'
import { createApp } from './2d'
import { composeProtocol } from './compose'
import { SandboxedCanvasSceneExecutor } from './procedural-scene'
import { createRenderer } from './renderer-core'
import {
  applyFlowerTextPreset,
  buildProceduralSceneSegmentPayload,
  buildSvgStickerSegmentPayload,
  BUILT_IN_3D_LUT_FILTERS,
  BUILT_IN_FLOWER_TEXT_PRESETS,
  BUILT_IN_PROCEDURAL_SCENES,
  BUILT_IN_SVG_STICKER_PRESETS,
} from './seeds/ai-native-catalog'
import { generateProceduralCubeLut } from './timeline/lut-filter'

describe('aI-Native browser WebGL2 & rasterization end-to-end', () => {
  it('renders Flower Text, dynamic SVG Stickers, 3D .cube LUTs, Heart SDF mask, and Screen blendMode on real WebGL2 canvas', async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 360
    const app = await createApp({ canvas, width: 640, height: 360, resizeTo: undefined })

    const stickerPayload = buildSvgStickerSegmentPayload(BUILT_IN_SVG_STICKER_PRESETS[0]!)
    const flowerText = applyFlowerTextPreset(BUILT_IN_FLOWER_TEXT_PRESETS[0]!, 'AI 花字验收 OK!')
    const customCube = generateProceduralCubeLut('Test Invert Red', 4, (r, g, b) => [1 - r, g, b])

    // Pure data-URL background image so test has zero external network flakiness
    const bgSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#1e40af"/></svg>`
    const bgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(bgSvg)}`

    const renderer = await createRenderer({
      app,
      manualRender: true,
      warmUpResources: false,
      protocol: {
        id: 'ai-native-e2e',
        version: '1.0.0',
        width: 640,
        height: 360,
        fps: 30,
        luts: [
          { id: 'custom-lut-e2e', name: 'Custom Invert Red', cube: customCube },
        ],
        tracks: [
          {
            trackId: 'filter-track',
            trackType: 'filter',
            children: [
              {
                id: 'lut-built-in',
                segmentType: 'filter',
                filterId: BUILT_IN_3D_LUT_FILTERS[0]!.id,
                name: BUILT_IN_3D_LUT_FILTERS[0]!.label,
                intensity: 0.85,
                startTime: 0,
                endTime: 1500,
              },
              {
                id: 'lut-protocol',
                segmentType: 'filter',
                filterId: 'custom-lut-e2e',
                name: 'Custom Invert Red',
                intensity: 1,
                startTime: 1500,
                endTime: 3000,
              },
            ],
          },
          {
            trackId: 'sticker-track',
            trackType: 'sticker',
            children: [
              {
                id: 'svg-sticker-1',
                segmentType: 'sticker',
                format: 'svg',
                url: stickerPayload.url,
                svg: `<svg viewBox="0 0 120 120" onload="window.__xss=true"><script>window.__xss=true</script><circle cx="60" cy="60" r="50" fill="#ff3366"/></svg>`,
                svgMotion: { preset: 'bounce', speed: 2, amplitude: 1 },
                blendMode: 'screen',
                startTime: 0,
                endTime: 3000,
              },
            ],
          },
          {
            trackId: 'text-track',
            trackType: 'text',
            children: [
              {
                id: 'flower-text-1',
                segmentType: 'text',
                startTime: 0,
                endTime: 3000,
                texts: [
                  {
                    ...flowerText,
                    highlights: [{ keyword: 'OK!', fill: '#00f5d4', scale: 1.25 }],
                  },
                ],
              },
            ],
          },
          {
            trackId: 'main-track',
            trackType: 'frames',
            isMain: true,
            children: [
              {
                id: 'bg-clip',
                segmentType: 'frames',
                type: 'image',
                format: 'svg',
                url: bgUrl,
                startTime: 0,
                endTime: 3000,
                mask: {
                  shape: 'heart',
                  center: [0, 0],
                  size: [0.85, 0.85],
                  feather: 0.08,
                  expansion: 0.05,
                },
              },
            ],
          },
        ],
      },
    })

    await renderer.renderAt(400)
    const boxesAt400 = renderer.getVisualBoxes()
    expect(boxesAt400.length).toBe(3)

    await renderer.renderAt(1800)
    const boxesAt1800 = renderer.getVisualBoxes()
    expect(boxesAt1800.length).toBe(3)

    // Sticker bounce motion must shift vertical center between t=400ms and t=1800ms
    const sticker400 = boxesAt400.find(b => b.segmentId === 'svg-sticker-1')!
    const sticker1800 = boxesAt1800.find(b => b.segmentId === 'svg-sticker-1')!
    expect(sticker400).toBeDefined()
    expect(sticker1800).toBeDefined()
    expect(sticker400.centerY).not.toBeCloseTo(sticker1800.centerY, 1)

    // Verify XSS payload inside inline sticker SVG never executed in real Chromium
    expect((window as unknown as { __xss?: boolean }).__xss).toBeUndefined()

    // Read pixels from WebGL2 framebuffer to prove non-empty rendering
    const gl = canvas.getContext('webgl2')
    if (gl) {
      const pixels = new Uint8Array(640 * 360 * 4)
      gl.readPixels(0, 0, 640, 360, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      let nonZeroAlphaPixels = 0
      for (let i = 3; i < pixels.length; i += 16) {
        if (pixels[i]! > 0)
          nonZeroAlphaPixels++
      }
      expect(nonZeroAlphaPixels).toBeGreaterThan(500)
    }

    renderer.destroy()
    app.destroy()
  })

  it('renders procedural frame(t) Canvas2D & GPU Shader scenes deterministically on scrubbing and applies overrides', async () => {
    const width = 320
    const height = 180
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const app = await createApp({
      canvas,
      width,
      height,
      resolution: 1,
      autoDensity: false,
      preserveDrawingBuffer: true,
      resizeTo: undefined,
    })

    const renderer = await createRenderer({
      app,
      manualRender: true,
      warmUpResources: false,
      protocol: {
        id: 'procedural-scene-determinism',
        version: '1.0.0',
        width,
        height,
        fps: 30,
        scenes: [
          {
            id: 'det-canvas-shot',
            name: 'Deterministic Canvas2D Shot',
            runtime: 'canvas2d',
            paramsSchema: {
              barColor: { type: 'color', label: 'Bar', default: '#00ff88' },
            },
            code: `function frame(ctx, state) {
              const { t, width, height, params, random } = state;
              ctx.fillStyle = '#101828';
              ctx.fillRect(0, 0, width, height);
              // Seeded particles whose positions are pure functions of t
              for (let i = 0; i < 25; i++) {
                const x = (random() * width + t * 90) % width;
                const y = random() * height;
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(Math.floor(x), Math.floor(y), 8, 8);
              }
              // Time-progressing color bar driven by non-destructive override
              ctx.fillStyle = String(params.barColor || '#00ff88');
              const splitX = Math.floor(width * Math.min(1, t / 1.5));
              ctx.fillRect(0, Math.floor(height * 0.35), splitX, Math.floor(height * 0.3));
            }`,
          },
          {
            id: 'det-shader-shot',
            name: 'Deterministic GPU Shader Shot',
            runtime: 'shader',
            uniforms: {
              uTint: { type: 'vec3<f32>', value: [0.1, 0.4, 0.9] },
            },
            paramsSchema: {
              uTint: { type: 'color', label: 'Tint', default: '#1a66e6' },
            },
            code: `precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;
uniform float uTime;
uniform vec3 uTint;
void main(void) {
  float pulse = 0.75 + 0.25 * cos(uTime * 2.0 + vTextureCoord.x);
  finalColor = vec4(uTint * pulse, 1.0);
}`,
          },
        ],
        tracks: [
          {
            trackId: 'frames-main',
            trackType: 'frames',
            isMain: true,
            children: [
              {
                id: 'scene-seg-canvas',
                segmentType: 'frames',
                type: 'scene',
                sceneId: 'det-canvas-shot',
                url: 'scene://custom/det-canvas-shot',
                startTime: 0,
                endTime: 1500,
                fillMode: 'stretch',
                overrides: { barColor: '#00ff44' },
              },
              {
                id: 'scene-seg-shader',
                segmentType: 'frames',
                type: 'scene',
                sceneId: 'det-shader-shot',
                url: 'scene://custom/det-shader-shot',
                startTime: 1500,
                endTime: 3000,
                fillMode: 'stretch',
                overrides: { uTint: '#ff1020' },
              },
            ],
          },
        ],
      },
    })

    const gl = canvas.getContext('webgl2')!
    expect(gl).toBeTruthy()
    const readSnapshot = () => {
      const buf = new Uint8Array(width * height * 4)
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, buf)
      return buf
    }

    // 1. Render Canvas2D scene at t = 300ms
    await renderer.renderAt(300)
    const snap300First = readSnapshot()

    // 2. Advance to t = 1200ms -> growing green bar must cover center pixel (160, 90)
    await renderer.renderAt(1200)
    const snap1200 = readSnapshot()
    const centerIdx = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4
    expect(snap1200[centerIdx + 1]).toBeGreaterThan(200) // bright green override #00ff44
    expect(Array.from(snap1200)).not.toEqual(Array.from(snap300First))

    // 3. Scrub BACKWARDS to t = 300ms -> pure frame(t) determinism: identical timestamp => identical pixels!
    await renderer.renderAt(300)
    const snap300Second = readSnapshot()
    expect(Array.from(snap300Second)).toEqual(Array.from(snap300First))

    // 4. Jump into GPU Shader scene at t = 2000ms -> hex override #ff1020 drives red channel high!
    await renderer.renderAt(2000)
    const snap2000 = readSnapshot()
    expect(snap2000[centerIdx]!).toBeGreaterThan(150) // red high
    expect(snap2000[centerIdx + 1]!).toBeLessThan(45) // green low

    renderer.destroy()

    // 5. Regression check: rapid concurrent reactive `overrides` edits while Worker frame(t) is in flight
    const liveProto = ref({
      id: 'live-override-race',
      version: '1.0.0' as const,
      width,
      height,
      fps: 30,
      scenes: [{
        id: 'race-shot',
        name: 'Race Shot',
        runtime: 'canvas2d' as const,
        code: `ctx.fillStyle = String(params.color || '#ff0000'); ctx.fillRect(0, 0, width, height);`,
      }],
      tracks: [{
        trackId: 'frames-main',
        trackType: 'frames' as const,
        isMain: true,
        children: [{
          id: 'race-seg',
          segmentType: 'frames' as const,
          type: 'scene' as const,
          sceneId: 'race-shot',
          url: 'scene://custom/race-shot',
          startTime: 0,
          endTime: 2000,
          fillMode: 'stretch' as const,
          overrides: { color: '#ff0000' },
        }],
      }],
    })
    const liveRenderer = await createRenderer({
      app,
      protocol: liveProto,
      warmUpResources: false,
    })
    // Fire multiple overlapping override mutations without awaiting intermediate renders
    for (const c of ['#ff0000', '#00ff00', '#0000ff', '#00ffff']) {
      liveProto.value.tracks[0]!.children[0]!.overrides = { color: c }
      void liveRenderer.renderAt(400)
    }
    await liveRenderer.renderAt(400)
    const finalSnap = readSnapshot()
    expect(finalSnap[centerIdx]!).toBeLessThan(30) // cyan (#00ffff): red == 0
    expect(finalSnap[centerIdx + 1]!).toBeGreaterThan(220) // green == 255
    expect(finalSnap[centerIdx + 2]!).toBeGreaterThan(220) // blue == 255
    liveRenderer.destroy()
    app.destroy()
  })

  it('enforces network lockdown and 320ms infinite-loop watchdog inside SandboxedCanvasSceneExecutor', async () => {
    const executor = new SandboxedCanvasSceneExecutor()

    // 1. Runtime network escape attempt inside Worker must be blocked
    const blockedBitmap = await executor.renderFrame({
      code: `const api = self['fet' + 'ch']; await api('https://example.com');`,
      width: 120,
      height: 80,
      t: 0.5,
      duration: 2,
      progress: 0.25,
      params: {},
    })
    expect(blockedBitmap).toBeUndefined()

    // 2. Infinite loop `while (true) {}` must be killed by the 320ms watchdog without hanging
    const startedAt = performance.now()
    const hungBitmap = await executor.renderFrame({
      code: `while (true) {}`,
      width: 120,
      height: 80,
      t: 0.5,
      duration: 2,
      progress: 0.25,
      params: {},
    })
    const elapsedMs = performance.now() - startedAt
    expect(hungBitmap).toBeUndefined()
    expect(elapsedMs).toBeLessThan(1500)

    // 3. Executor automatically recovers with a fresh Worker on the very next frame!
    const recoveredBitmap = await executor.renderFrame({
      code: `ctx.fillStyle = '#38bdf8'; ctx.fillRect(0, 0, width, height);`,
      width: 120,
      height: 80,
      t: 0.2,
      duration: 2,
      progress: 0.1,
      params: {},
    })
    expect(recoveredBitmap).toBeDefined()
    expect(recoveredBitmap?.width).toBe(120)
    expect(recoveredBitmap?.height).toBe(80)
    recoveredBitmap?.close()

    executor.destroy()
  })

  it('exports procedural frame(t) Canvas2D + GPU Shader shots end-to-end into MP4 bytes via composeProtocol', async () => {
    const kinetic = BUILT_IN_PROCEDURAL_SCENES.find(s => s.id === 'scene-kinetic-title')!
    const aurora = BUILT_IN_PROCEDURAL_SCENES.find(s => s.id === 'scene-aurora-nebula')!
    const kineticPayload = buildProceduralSceneSegmentPayload(kinetic)
    const auroraPayload = buildProceduralSceneSegmentPayload(aurora)

    const composed = await composeProtocol({
      id: 'compose-procedural-mp4',
      version: '1.0.0',
      width: 320,
      height: 180,
      fps: 12,
      tracks: [
        {
          trackId: 'frames-main',
          trackType: 'frames',
          isMain: true,
          children: [
            {
              id: 'shot-kinetic',
              segmentType: 'frames',
              ...kineticPayload,
              overrides: { ...kineticPayload.overrides, title: 'EXPORT MP4 OK' },
              startTime: 0,
              endTime: 500,
            },
            {
              id: 'shot-aurora',
              segmentType: 'frames',
              ...auroraPayload,
              startTime: 500,
              endTime: 1000,
            },
          ],
        },
      ],
    }, {
      width: 320,
      height: 180,
      fps: 12,
      audio: false,
    })

    const reader = composed.stream.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      if (value) {
        chunks.push(value)
        totalBytes += value.byteLength
      }
    }
    await composed.completion

    expect(composed.mimeType).toBe('video/mp4')
    expect(totalBytes).toBeGreaterThan(1024)

    // Verify ISO BMFF `ftyp` signature at bytes 4..7
    const header = new Uint8Array(16)
    let offset = 0
    for (const chunk of chunks) {
      const take = Math.min(chunk.byteLength, 16 - offset)
      header.set(chunk.subarray(0, take), offset)
      offset += take
      if (offset >= 16)
        break
    }
    const boxType = String.fromCharCode(header[4]!, header[5]!, header[6]!, header[7]!)
    expect(boxType).toBe('ftyp')
  })
})
