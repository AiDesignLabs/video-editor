import type {
  IAudioSegment,
  ITransitionEdge,
  IVideoFramesSegment,
  IVideoProtocol,
  SegmentUnion,
} from '@video-editor/shared'
import {
  isVideoFramesSegment,
  mapSourceTimeMs as mapSharedSourceTimeMs,
  normalizePlayRate,
  sourceSpanMs,
} from '@video-editor/shared'

export interface ResolvedTransitionEdge {
  id: string
  name: string
  duration: number
  fromSegmentId: string
  toSegmentId: string
  params?: Record<string, number | number[]>
}

interface AdjacentFramePair {
  toId: string
  maxDuration: number
}

export function collectTransitionByFromSegmentId(protocol: IVideoProtocol): Map<string, ResolvedTransitionEdge> {
  const transitionByFromSegmentId = new Map<string, ResolvedTransitionEdge>()
  const adjacentToByFrom = collectAdjacentFramePairs(protocol)

  for (const transition of protocol.transitions ?? []) {
    if (!isValidTransitionEdge(transition))
      continue
    const adjacent = adjacentToByFrom.get(transition.fromSegmentId)
    if (!adjacent || adjacent.toId !== transition.toSegmentId)
      continue
    const duration = Math.min(transition.duration, adjacent.maxDuration)
    if (duration <= 0)
      continue
    transitionByFromSegmentId.set(transition.fromSegmentId, {
      id: transition.id,
      name: transition.name,
      duration,
      fromSegmentId: transition.fromSegmentId,
      toSegmentId: transition.toSegmentId,
      ...(transition.params ? { params: transition.params } : {}),
    })
  }

  return transitionByFromSegmentId
}

export function collectIncomingTransitionByToSegmentId(
  protocol: IVideoProtocol,
  outgoing?: ReadonlyMap<string, ResolvedTransitionEdge>,
): Map<string, ResolvedTransitionEdge> {
  const resolvedOutgoing = outgoing ?? collectTransitionByFromSegmentId(protocol)
  const incomingByToSegmentId = new Map<string, ResolvedTransitionEdge>()
  for (const edge of resolvedOutgoing.values())
    incomingByToSegmentId.set(edge.toSegmentId, edge)
  return incomingByToSegmentId
}

/**
 * When an incoming video clip lacks enough `fromTime` pre-roll to cover the
 * preceding transition window, the transition preview consumes `[0, deficitMs]`
 * from its head. Shifting post-transition playback by `deficitMs` prevents a
 * visible jump back to `0ms` when the transition ends at `segment.startTime`.
 */
export function computeIncomingTransitionSourceDeficitMs(
  segment: SegmentUnion,
  incoming: ResolvedTransitionEdge | undefined,
): number {
  if (!isVideoFramesSegment(segment) || !incoming || segment.reversed === true)
    return 0
  const rate = normalizePlayRate(segment.playRate)
  const fromTimeMs = Math.max(0, segment.fromTime ?? 0)
  const transitionSourceSpanMs = Math.max(0, incoming.duration) * rate
  return Math.max(0, transitionSourceSpanMs - fromTimeMs)
}

export function mapTransitionContinuousSourceTimeMs(
  segment: IAudioSegment | IVideoFramesSegment,
  atTimelineMs: number,
  incoming: ResolvedTransitionEdge | undefined,
): number {
  return mapSharedSourceTimeMs(segment, atTimelineMs) + computeIncomingTransitionSourceDeficitMs(segment, incoming)
}

export function mapIncomingTransitionPreviewSourceTimeMs(
  segment: SegmentUnion,
  transitionDurationMs: number,
  progress = 0,
): number {
  const clampedDurationMs = Number.isFinite(transitionDurationMs) ? Math.max(0, transitionDurationMs) : 0
  const clampedProgress = Number.isFinite(progress) ? Math.min(Math.max(progress, 0), 1) : 0
  if (!isVideoFramesSegment(segment))
    return Math.max(0, clampedDurationMs * clampedProgress)

  const rate = normalizePlayRate(segment.playRate)
  const fromTimeMs = Math.max(0, segment.fromTime ?? 0)
  const transitionSourceSpanMs = clampedDurationMs * rate
  if (segment.reversed === true)
    return Math.max(fromTimeMs, fromTimeMs + sourceSpanMs(segment) + transitionSourceSpanMs * (1 - clampedProgress))

  const previewStartMs = Math.max(0, fromTimeMs - transitionSourceSpanMs)
  return previewStartMs + transitionSourceSpanMs * clampedProgress
}

function isValidTransition(transition: ITransitionEdge | null | undefined): transition is ITransitionEdge {
  if (!transition || typeof transition !== 'object')
    return false
  if (typeof transition.id !== 'string' || typeof transition.name !== 'string')
    return false
  return Number.isFinite(transition.duration) && transition.duration > 0
}

function isValidTransitionEdge(edge: ITransitionEdge | null | undefined): edge is ITransitionEdge {
  if (!edge || typeof edge !== 'object')
    return false
  if (typeof edge.fromSegmentId !== 'string' || typeof edge.toSegmentId !== 'string')
    return false
  return isValidTransition(edge)
}

function collectAdjacentFramePairs(protocol: IVideoProtocol): Map<string, AdjacentFramePair> {
  const adjacentToByFrom = new Map<string, AdjacentFramePair>()
  for (const track of protocol.tracks) {
    if (track.trackType !== 'frames')
      continue
    const children = track.children
    for (let i = 0; i < children.length - 1; i++) {
      const fromSegment = children[i]
      const toSegment = children[i + 1]
      if (!fromSegment || !toSegment)
        continue
      const fromDuration = Math.max(0, fromSegment.endTime - fromSegment.startTime)
      const toDuration = Math.max(0, toSegment.endTime - toSegment.startTime)
      adjacentToByFrom.set(fromSegment.id, {
        toId: toSegment.id,
        maxDuration: Math.min(fromDuration, toDuration),
      })
    }
  }
  return adjacentToByFrom
}
