import type {
  IFramesSegmentUnion,
  ITransitionEdge,
  IVideoFramesSegment,
  IVideoProtocol,
} from '@video-editor/shared'
import { describe, expect, it } from 'vitest'
import { createEmptyEvaluatorState, evaluateTimelinePlan } from './evaluator'
import {
  collectIncomingTransitionByToSegmentId,
  collectTransitionByFromSegmentId,
} from './transition-resolver'
import { createVisualRenderItems } from './visual-plan'

function createVideoSegment(
  id: string,
  startTime: number,
  endTime: number,
  overrides: Partial<IVideoFramesSegment> = {},
): IVideoFramesSegment {
  return {
    id,
    segmentType: 'frames',
    type: 'video',
    url: `https://example.com/${id}.mp4`,
    startTime,
    endTime,
    ...overrides,
  }
}

function createProtocol(input: {
  frames: IFramesSegmentUnion[]
  transitions?: ITransitionEdge[]
}): IVideoProtocol {
  return {
    id: 'transition-resolver-test',
    version: '1.0.0',
    width: 1280,
    height: 720,
    fps: 30,
    tracks: [
      {
        trackId: 'frames-main',
        trackType: 'frames',
        isMain: true,
        children: input.frames,
      },
      {
        trackId: 'audio-track',
        trackType: 'audio',
        children: [],
      },
    ],
    transitions: input.transitions,
  }
}

describe('transition resolver', () => {
  it('prefers explicit adjacent transition edges', () => {
    const protocol = createProtocol({
      frames: [
        createVideoSegment('video-1', 0, 1000),
        createVideoSegment('video-2', 1000, 2000),
      ],
      transitions: [{
        id: 'edge',
        name: 'edge',
        duration: 300,
        fromSegmentId: 'video-1',
        toSegmentId: 'video-2',
      }],
    })

    const map = collectTransitionByFromSegmentId(protocol)
    expect(map.get('video-1')?.id).toBe('edge')
    expect(map.get('video-1')?.duration).toBe(300)
  })

  it('drops explicit edges when segments are not adjacent', () => {
    const protocol = createProtocol({
      frames: [
        createVideoSegment('video-1', 0, 1000),
        createVideoSegment('video-2', 1000, 2000),
        createVideoSegment('video-3', 2000, 3000),
      ],
      transitions: [{
        id: 'edge',
        name: 'edge',
        duration: 300,
        fromSegmentId: 'video-1',
        toSegmentId: 'video-3',
      }],
    })

    const map = collectTransitionByFromSegmentId(protocol)
    expect(map.get('video-1')).toBeUndefined()
  })

  it('returns empty map when there is no explicit transition edge', () => {
    const protocol = createProtocol({
      frames: [
        createVideoSegment('video-1', 0, 1000),
        createVideoSegment('video-2', 1000, 2000),
      ],
    })

    const map = collectTransitionByFromSegmentId(protocol)
    expect(map.size).toBe(0)
  })

  it('clamps transition duration to the shorter adjacent segment span', () => {
    const protocol = createProtocol({
      frames: [
        createVideoSegment('video-1', 0, 1000),
        createVideoSegment('video-2', 1000, 1250),
      ],
      transitions: [{
        id: 'wipe-left',
        name: 'Wipe Left',
        duration: 600,
        fromSegmentId: 'video-1',
        toSegmentId: 'video-2',
      }],
    })

    const outgoing = collectTransitionByFromSegmentId(protocol)
    const incoming = collectIncomingTransitionByToSegmentId(protocol, outgoing)
    expect(outgoing.get('video-1')?.duration).toBe(250)
    expect(incoming.get('video-2')?.duration).toBe(250)
  })

  it('keeps incoming video sourceTimeMs monotonic across transition end when fromTime is 0', () => {
    const protocol = createProtocol({
      frames: [
        createVideoSegment('video-1', 0, 2000),
        createVideoSegment('video-2', 2000, 4000, { fromTime: 0 }),
      ],
      transitions: [{
        id: 'wipe-left',
        name: 'Wipe Left',
        duration: 200,
        fromSegmentId: 'video-1',
        toSegmentId: 'video-2',
      }],
    })

    const sampleIncomingAt = (atMs: number) => {
      const plan = evaluateTimelinePlan(protocol, {
        atMs,
        windowStartMs: atMs,
        windowEndMs: atMs,
        fps: 30,
      }, createEmptyEvaluatorState()).plan
      const items = createVisualRenderItems(protocol, plan.visuals)
      return items.find(item => item.segment.id === 'video-2')?.sourceTimeMs
    }

    expect(sampleIncomingAt(1800)).toBeUndefined()
    expect(sampleIncomingAt(1900)).toBeCloseTo(100, 3)
    expect(sampleIncomingAt(1999)).toBeCloseTo(199, 3)
    expect(sampleIncomingAt(2000)).toBeCloseTo(200, 3)
    expect(sampleIncomingAt(2100)).toBeCloseTo(300, 3)
  })

  it('uses available pre-roll without post-transition shift when fromTime covers transition duration', () => {
    const protocol = createProtocol({
      frames: [
        createVideoSegment('video-1', 0, 2000),
        createVideoSegment('video-2', 2000, 4000, { fromTime: 500 }),
      ],
      transitions: [{
        id: 'crossfade',
        name: 'Crossfade',
        duration: 200,
        fromSegmentId: 'video-1',
        toSegmentId: 'video-2',
      }],
    })

    const sampleIncomingAt = (atMs: number) => {
      const plan = evaluateTimelinePlan(protocol, {
        atMs,
        windowStartMs: atMs,
        windowEndMs: atMs,
        fps: 30,
      }, createEmptyEvaluatorState()).plan
      const items = createVisualRenderItems(protocol, plan.visuals)
      return items.find(item => item.segment.id === 'video-2')?.sourceTimeMs
    }

    expect(sampleIncomingAt(1900)).toBeCloseTo(400, 3)
    expect(sampleIncomingAt(1999)).toBeCloseTo(499, 3)
    expect(sampleIncomingAt(2000)).toBeCloseTo(500, 3)
    expect(sampleIncomingAt(2100)).toBeCloseTo(600, 3)
  })
})
