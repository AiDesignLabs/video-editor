import type { ICustomShaderDefinition, IVideoProtocol } from '@video-editor/shared'
import { createValidator } from '@video-editor/protocol'
import { describe, expect, it, vi } from 'vitest'

import { readFilterUniforms } from './effect-registry'
import { createEmptyEvaluatorState, evaluateTimelinePlan } from './evaluator'
import {
  extractProtocolCustomShaders,
  resolveProtocolEffectDefinition,
  resolveProtocolTransitionDefinition,
  validateCustomShaderDefinition,
} from './protocol-shaders'
import { createSegmentFilterCache } from './segment-filter-cache'
import { getTransitionDefinition } from './transition-registry'
import { createVisualRenderItems } from './visual-plan'

vi.mock('pixi.js', async () => (await import('../../test/pixi-mock')).createPixiMock())

const CUSTOM_PORTAL_TRANSITION: ICustomShaderDefinition = {
  id: 'custom-portal-wipe',
  name: 'Portal Wipe',
  kind: 'transition',
  fragment: `
    in vec2 vTextureCoord;
    out vec4 finalColor;
    uniform sampler2D uTexture;
    uniform vec4 uInputClamp;
    uniform float uProgress;
    uniform float uRole;
    uniform float uEdgeSoftness;
    void main(void) {
      vec4 texel = texture(uTexture, vTextureCoord);
      if (uRole < 0.5) {
        finalColor = texel;
        return;
      }
      vec2 uv = vTextureCoord / max(uInputClamp.zw, vec2(0.0001));
      float d = distance(uv, vec2(0.5));
      float mask = 1.0 - smoothstep(uProgress - uEdgeSoftness, uProgress + uEdgeSoftness, d);
      finalColor = texel * mask;
    }
  `,
  uniforms: {
    uEdgeSoftness: { type: 'f32', value: 0.04 },
  },
}

const CUSTOM_DREAM_FILTER: ICustomShaderDefinition = {
  id: 'custom-dream-tint',
  name: 'Dream Tint',
  kind: 'filter',
  fragment: `
    precision highp float;
    in vec2 vTextureCoord;
    out vec4 finalColor;
    uniform sampler2D uTexture;
    uniform float uAmount;
    uniform float uTime;
    uniform vec3 uTint;
    void main(void) {
      vec4 texel = texture(uTexture, vTextureCoord);
      vec3 tinted = mix(texel.rgb, texel.rgb * uTint, uAmount * (0.8 + 0.2 * sin(uTime)));
      finalColor = vec4(tinted, texel.a);
    }
  `,
  uniforms: {
    uTint: { type: 'vec3<f32>', value: [0.85, 0.95, 1.1] },
  },
}

function makeProtocol(shaders: ICustomShaderDefinition[]): IVideoProtocol {
  return {
    id: 'custom-shader-protocol',
    version: '1.0.0',
    width: 1280,
    height: 720,
    fps: 30,
    shaders,
    transitions: [{
      id: 'custom-portal-wipe',
      name: 'Portal Wipe',
      duration: 400,
      fromSegmentId: 'seg-1',
      toSegmentId: 'seg-2',
    }],
    tracks: [
      {
        trackId: 'frames-main',
        trackType: 'frames',
        isMain: true,
        children: [
          {
            id: 'seg-1',
            segmentType: 'frames',
            type: 'video',
            url: 'https://example.com/1.mp4',
            startTime: 0,
            endTime: 2000,
          },
          {
            id: 'seg-2',
            segmentType: 'frames',
            type: 'video',
            url: 'https://example.com/2.mp4',
            startTime: 2000,
            endTime: 4000,
          },
        ],
      },
      {
        trackId: 'filter-track',
        trackType: 'filter',
        children: [
          {
            id: 'flt-1',
            segmentType: 'filter',
            filterId: 'custom-dream-tint',
            name: 'Dream Tint',
            intensity: 0.65,
            startTime: 0,
            endTime: 4000,
          },
        ],
      },
    ],
  }
}

describe('protocol custom GLSL shaders', () => {
  it('validates GLSL ES 3.00 shaders, auto-prepends precision, and rejects WebGL1 syntax', () => {
    const ok = validateCustomShaderDefinition(CUSTOM_PORTAL_TRANSITION)
    expect(ok.valid).toBe(true)
    expect(ok.normalizedFragment?.startsWith('precision highp float;')).toBe(true)

    const badWebGl1 = validateCustomShaderDefinition({
      id: 'legacy-frag',
      name: 'Legacy',
      kind: 'effect',
      fragment: 'varying vec2 vTextureCoord; void main() { gl_FragColor = texture2D(uTexture, vTextureCoord); }',
    })
    expect(badWebGl1.valid).toBe(false)
    expect(badWebGl1.errors.join(' ')).toContain('gl_FragColor')
    expect(badWebGl1.errors.join(' ')).toContain('texture2D')
    expect(badWebGl1.errors.join(' ')).toContain('varying')
  })

  it('passes @video-editor/protocol Ajv validation and drives shader transitions + filters', () => {
    const validator = createValidator()
    const protocol = validator.verify(makeProtocol([CUSTOM_PORTAL_TRANSITION, CUSTOM_DREAM_FILTER]))
    expect(extractProtocolCustomShaders(protocol)).toHaveLength(2)

    const plan = evaluateTimelinePlan(protocol, {
      atMs: 1800,
      windowStartMs: 1800,
      windowEndMs: 1800,
      fps: 30,
    }, createEmptyEvaluatorState()).plan
    const items = createVisualRenderItems(protocol, plan.visuals)
    expect(items).toHaveLength(2)
    // Shader-driven custom transitions keep intrinsic opacity = 1 on both sides.
    expect(items[0]?.opacity).toBe(1)
    expect(items[1]?.opacity).toBe(1)

    let currentProtocol = protocol
    const cache = createSegmentFilterCache({
      resolveDefinition: param => resolveProtocolEffectDefinition(currentProtocol, param),
      resolveTransition: transition => resolveProtocolTransitionDefinition(currentProtocol, transition)
        ?? getTransitionDefinition(transition.transitionId),
    })

    const filtersV1 = cache.resolve(
      'seg-2',
      items[1]?.effects,
      undefined,
      { timeMs: 1800, sourceTimeMs: 200 },
      items[1]?.transition,
    )
    expect(filtersV1).toHaveLength(2)
    const effectUniforms = readFilterUniforms(filtersV1[0]!)
    expect(effectUniforms?.uAmount).toBeCloseTo(0.65, 3)
    expect(effectUniforms?.uTime).toBeCloseTo(1.8, 3)
    expect(effectUniforms?.uTint).toEqual([0.85, 0.95, 1.1])

    // Editing the GLSL source under the same shader id must invalidate the structural key and rebuild.
    currentProtocol = makeProtocol([
      {
        ...CUSTOM_PORTAL_TRANSITION,
        fragment: CUSTOM_PORTAL_TRANSITION.fragment.replace('vec2(0.5)', 'vec2(0.25, 0.75)'),
      },
      CUSTOM_DREAM_FILTER,
    ])
    const filtersV2 = cache.resolve(
      'seg-2',
      items[1]?.effects,
      undefined,
      { timeMs: 1900, sourceTimeMs: 300 },
      items[1]?.transition,
    )
    expect(filtersV2[1]).not.toBe(filtersV1[1])
    cache.clear()
  })

  it('falls back safely to crossfade / pass-through when WebGL2 shader compilation fails', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fakeFailingGl = {
      FRAGMENT_SHADER: 0x8B30,
      COMPILE_STATUS: 0x8B81,
      createShader: () => ({}),
      shaderSource: () => {},
      compileShader: () => {},
      getShaderParameter: () => false,
      getShaderInfoLog: () => 'ERROR: 0:9: undeclared identifier foo',
      deleteShader: () => {},
    } as unknown as WebGL2RenderingContext

    const protocol = makeProtocol([CUSTOM_PORTAL_TRANSITION, CUSTOM_DREAM_FILTER])
    const fallbackTransition = resolveProtocolTransitionDefinition(
      protocol,
      { transitionId: 'custom-portal-wipe' },
      fakeFailingGl,
    )
    expect(fallbackTransition?.id).toBe('crossfade')

    const fallbackEffect = resolveProtocolEffectDefinition(
      protocol,
      { segmentType: 'filter', segmentId: 'flt-1', filterId: 'custom-dream-tint', name: 'Dream Tint', intensity: 0.5 },
      fakeFailingGl,
    )
    expect(fallbackEffect?.build?.({
      segmentType: 'filter',
      segmentId: 'flt-1',
      filterId: 'custom-dream-tint',
      name: 'Dream Tint',
      intensity: 0.5,
    })).toEqual([])
    warnSpy.mockRestore()
  })
})
