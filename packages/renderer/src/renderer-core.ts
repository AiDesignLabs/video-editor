import type { MediaInputHandle } from '@video-editor/media'
import type { CachedResourceFile } from '@video-editor/protocol'
import type { IAudioSegment, IKeyframeProperty, ISceneFramesSegment, ITextSegment, IVideoFramesSegment, IVideoProtocol, SegmentUnion } from '@video-editor/shared'
import type { ComputedRef, Ref, ShallowRef } from '@vue/reactivity'
import type { Application, ApplicationOptions, Filter as PixiFilter } from 'pixi.js'
import type { AssetUrlHandle, AssetUrlResolver } from './asset-resolution'
import type { VisualBox } from './gizmo-math'
import type { PlaybackStatistics } from './playback-statistics'
import type { ProceduralSceneRuntimeEntry } from './procedural-scene'
import type { ResolvedTransitionEdge, ShaderEffectContext, TimelinePlan, VisualRenderItem } from './timeline'
import type { MaybeRef, PixiDisplayObject } from './types'
import { openMediaInput } from '@video-editor/media'
import { createResourceManager, createValidator, getResourceKey } from '@video-editor/protocol'
import { isSceneFramesSegment, normalizePlayRate, sourceSpanMs } from '@video-editor/shared'
import {
  computed,
  effectScope,
  isRef,
  ref,
  shallowRef,
  unref,
  watch,
} from '@vue/reactivity'
import { Container, ImageSource, Sprite, Texture } from 'pixi.js'
import { createApp as create2dApp } from './2d'
import { resolveProtocolAssetUrls } from './asset-resolution'
import { AudioManager } from './audio-manager'
import {
  applyDisplayProps,
  clamp,
  cloneProtocol,
  collectResourceUrls,
  computeDuration,
  isPlaceholderDisplay,
  placeholder,
  reverseAudioBufferInPlace,
} from './helpers'
import { createPlaybackStatistics } from './playback-statistics'
import {
  createCanvas2DSceneEntry,
  createShaderSceneEntry,
  makeSceneStructuralKey,
  resolveSceneDefinition,
  SandboxedCanvasSceneExecutor,
  updateCanvas2DSceneEntry,
  updateShaderSceneEntry,
} from './procedural-scene'
import { evaluateSvgStickerMotion, rasterizeSafeSvgToBitmap } from './safe-svg'
import { buildTextRuns, compileFlowerTextToSvg, hasFlowerTextFeatures, renderStyledTextsBitmap } from './text'
import { measureTextRuns } from './text-bitmap'
import {
  collectIncomingTransitionByToSegmentId,
  createEmptyEvaluatorState,
  createPreviewAudioTicker,
  createPreviewRunner,
  createSegmentFilterCache,
  createTimelineTransport,
  createVisualRenderItems,
  evaluateTimelinePlan,
  getTransitionDefinition,
  mapIncomingTransitionPreviewSourceTimeMs,
  resolveEffectDefinition,
  resolveProtocolEffectDefinition,
  resolveProtocolLutDefinition,
  resolveProtocolTransitionDefinition,
} from './timeline'
import './seeds/ai-native-catalog'

const VIDEO_PRELOAD_LOOKAHEAD_MS = 1500
const VIDEO_PRELOAD_LIMIT = 2

class MediaResourceHttpError extends Error {
  constructor(public readonly url: string, public readonly status: number, statusText: string) {
    super(`[renderer] failed to load media resource (${status} ${statusText}): ${url}`)
    this.name = 'MediaResourceHttpError'
  }
}

async function fetchMediaBlob(url: string): Promise<Blob> {
  const response = await fetch(url)
  if (!response.ok)
    throw new MediaResourceHttpError(url, response.status, response.statusText)
  return await response.blob()
}

function isMediaResourceHttpError(err: unknown): err is MediaResourceHttpError {
  return err instanceof MediaResourceHttpError
}

function isInputDisposedError(err: unknown) {
  return err instanceof Error && err.name === 'InputDisposedError'
}

export interface RendererOptions {
  protocol: MaybeRef<IVideoProtocol>
  app?: Application
  appOptions?: Partial<ApplicationOptions>
  resourceDir?: string
  autoPlay?: boolean
  freezeOnPause?: boolean
  manualRender?: boolean
  videoSourceMode?: 'auto' | 'element'
  warmUpResources?: boolean
  /** Read remote media through HTTP ranges; the host owns background caching. */
  streamRemoteMedia?: boolean
  /** Called after a streaming video frame has been drawn, without waiting for the full file. */
  onVideoFrameRendered?: (url: string) => void
  onMediaError?: (error: Error) => void
  /** Ordered source timestamps used by offline export to keep video decoding sequential. */
  videoFrameSchedule?: ReadonlyMap<string, readonly number[]>
  /** Resolve a stable asset id to its current URL before media is loaded. */
  resolveAssetUrl?: AssetUrlResolver
}

export interface Renderer {
  playbackStats: ComputedRef<PlaybackStatistics>
  app: Application
  layer: Container
  currentTime: Ref<number>
  duration: ComputedRef<number>
  isPlaying: Ref<boolean>
  play: () => void
  pause: () => void
  setPlaybackRate: (rate: number) => void
  tick: (deltaMs?: number) => void
  seek: (time: number) => void
  renderAt: (time: number) => Promise<void>
  /** Re-read stable asset mappings without changing the protocol. */
  refreshAssets: () => Promise<void>
  /** Geometry of every visual rendered in the last frame, in logical stage px. */
  getVisualBoxes: () => VisualBox[]
  destroy: () => void
}

const TRANSFORM_KEYFRAME_PROPERTIES: IKeyframeProperty[] = ['position.x', 'position.y', 'scale', 'rotation']

function hasTransformKeyframes(segment: SegmentUnion) {
  return Boolean(segment.keyframes?.some(
    track => TRANSFORM_KEYFRAME_PROPERTIES.includes(track.property) && track.frames.length > 0,
  ))
}

interface AudioManagerApi {
  prepareStreamingAudio: (atTimelineMs: number) => Promise<void>
  setProtocol: (protocol: IVideoProtocol) => void
  applyTimelinePlan: (plan: TimelinePlan, isPlaying: boolean) => void
  resetTimelineState: (options?: { stop?: boolean }) => void
  destroy: () => void
}

/**
 * Create a renderer that reacts to protocol updates and drives playback state.
 * - Pass a reactive `protocol` (Ref/readonly/normal object)
 * - Call `play/pause/seek/tick` to drive the timeline
 * - Rendering updates when `protocol` or `currentTime` changes
 */
export async function createRenderer(opts: RendererOptions): Promise<Renderer> {
  const validator = createValidator()
  const protocolInput: Ref<IVideoProtocol> | ShallowRef<IVideoProtocol>
    = isRef(opts.protocol) ? opts.protocol : shallowRef(opts.protocol)
  let activeAssetHandles: AssetUrlHandle[] = []
  const initialHandles: AssetUrlHandle[] = []
  let initialVisualProtocol: IVideoProtocol
  let initialAudioProtocol: IVideoProtocol
  try {
    [initialVisualProtocol, initialAudioProtocol] = await Promise.all([
      resolveProtocolAssetUrls(unref(protocolInput), opts.resolveAssetUrl, { media: 'visual' }, handle => initialHandles.push(handle)),
      resolveProtocolAssetUrls(unref(protocolInput), opts.resolveAssetUrl, { media: 'audio' }, handle => initialHandles.push(handle)),
    ])
  }
  catch (error) {
    initialHandles.forEach(handle => handle.release())
    throw error
  }
  activeAssetHandles = initialHandles
  const validatedProtocol: ShallowRef<IVideoProtocol> = shallowRef(validator.verify(initialVisualProtocol))
  const validatedAudioProtocol: ShallowRef<IVideoProtocol> = shallowRef(validator.verify(initialAudioProtocol))

  const app = opts.app ?? await create2dApp(opts.appOptions)
  // All renders go through queueRender. Keep Pixi's application ticker from
  // rendering while the queue replaces children or rebuilds filter effects.
  app.ticker.stop()
  const layer = new Container()
  app.stage.addChild(layer)

  const resourceManager = createResourceManager({ dir: opts.resourceDir })
  const resourceFiles = new Map<string, CachedResourceFile>()
  const resourceWarmUp = new Set<string>()
  const displayCache = new Map<string, PixiDisplayObject>()
  const textDisplayIds = new Set<string>()
  let lastTextStageKey = ''
  const displayLoading = new Map<string, Promise<PixiDisplayObject | undefined>>()
  const decoderUnsupportedKeys = new Set<string>()
  const decoderErrorLoggedKeys = new Set<string>()
  const videoSourceMode = opts.videoSourceMode ?? 'auto'
  let playbackRate = 1
  const statistics = createPlaybackStatistics()
  const playbackStats = shallowRef<PlaybackStatistics>({ fps: 0, presentedFrames: 0, droppedFrames: 0 })
  let lastStatisticsAt = 0
  let lastRequestedFrame = -1
  let videoFrameRevision = 0
  const offlineComposition = opts.videoFrameSchedule !== undefined
  type VideoEntry = (
    | {
      kind: 'decoder'
      handle: MediaInputHandle
      canvas: HTMLCanvasElement
      texture: Texture
      sprite: Sprite
      meta?: { width: number, height: number, durationMs?: number }
    }
    | {
      kind: 'element'
      video: HTMLVideoElement
      canvas: HTMLCanvasElement
      texture: Texture
      sprite: Sprite
      meta?: { width: number, height: number, durationMs?: number }
    }
    | {
      kind: 'frozen'
      canvas: HTMLCanvasElement
      texture: Texture
      sprite: Sprite
      meta?: { width: number, height: number, durationMs?: number }
    }
  )
  const videoEntries = new Map<string, VideoEntry>()
  const videoObjectUrls = new Map<HTMLVideoElement, string>()
  const videoDisplayPreloading = new Set<string>()
  const sceneEntries = new Map<string, ProceduralSceneRuntimeEntry>()
  const canvasSceneExecutor = new SandboxedCanvasSceneExecutor()

  const currentTime = ref(0)
  const isPlaying = ref(false)
  const duration = computed(() => computeDuration(validatedProtocol.value))
  const mediaElementObjectUrls = new Map<string, string>()
  const mediaElementObjectUrlLoading = new Map<string, Promise<string | undefined>>()
  const streamingMediaInputs = new Map<string, MediaInputHandle>()
  let streamingAudioPrepared = !opts.streamRemoteMedia
  const audioManager: AudioManagerApi = new AudioManager(validatedAudioProtocol.value, {
    streamRemoteMedia: opts.streamRemoteMedia,
    resolveMediaElementUrl,
    loadAudioBuffer,
  }) as unknown as AudioManagerApi
  const transport = createTimelineTransport({
    initialTimelineMs: currentTime.value,
    initialRate: 1,
    playing: false,
  })
  const previewRunner = createPreviewRunner({
    transport,
  })
  const previewAudioTicker = createPreviewAudioTicker({
    transport,
    runner: previewRunner,
    getProtocol: () => validatedAudioProtocol.value,
    onPlan: (plan) => {
      applyAudioPlan(plan)
    },
  })

  let rafId: number | undefined
  let lastTickAt = 0
  let renderGeneration = 0
  let lastPlaceholderDisplays: PixiDisplayObject[] = []
  // Snapshot of the on-stage geometry of the last rendered frame; consumed by
  // canvas interaction overlays through `getVisualBoxes()`.
  let lastVisualBoxes: VisualBox[] = []

  interface RenderTask {
    app: Application
    layer: Container
    protocol: IVideoProtocol
    at: number
    getDisplay: (segment: SegmentUnion) => Promise<PixiDisplayObject | undefined>
  }

  function resetSchedulerState() {
    if (offlineComposition)
      return
    previewRunner.reset()
    audioManager.resetTimelineState({ stop: true })
  }

  function applyAudioPlan(plan: TimelinePlan) {
    audioManager.applyTimelinePlan(playbackRate === 1
      ? plan
      : {
          ...plan,
          audioEvents: plan.audioEvents.map(event => ({ ...event, rate: event.rate === undefined ? undefined : event.rate * playbackRate })),
        }, isPlaying.value)
  }

  function syncAudioWithScheduler(protocol: IVideoProtocol, at: number) {
    if (offlineComposition || isPlaying.value)
      return

    const plan = previewRunner.evaluate(protocol, at)
    applyAudioPlan(plan)
  }

  async function renderScene(task: RenderTask) {
    const previousVideoFrameRevision = videoFrameRevision
    const generation = renderGeneration
    const { protocol, at, layer } = task
    const renderTimelineMs = normalizeRenderTime(protocol, at)
    const stageWidth = task.app.renderer.width
    const stageHeight = task.app.renderer.height

    // Text bitmaps are rasterized for a specific stage size/resolution; rebuild on change.
    const textStageKey = `${stageWidth}x${stageHeight}@${task.app.renderer.resolution || 1}`
    if (textStageKey !== lastTextStageKey) {
      lastTextStageKey = textStageKey
      for (const id of textDisplayIds) {
        const display = displayCache.get(id)
        if (display) {
          display.destroy()
          displayCache.delete(id)
        }
      }
      textDisplayIds.clear()
    }

    syncAudioWithScheduler(protocol, at)
    preloadUpcomingVideoDisplays(protocol, renderTimelineMs)

    const visualPlan = evaluateTimelinePlan(protocol, {
      atMs: renderTimelineMs,
      windowStartMs: renderTimelineMs,
      windowEndMs: renderTimelineMs,
      fps: Math.max(protocol.fps || 30, 1),
    }, createEmptyEvaluatorState()).plan.visuals
    const visualItems = createVisualRenderItems(protocol, visualPlan)
    const activeFilterSegmentIds = new Set<string>()

    const renders: (PixiDisplayObject | undefined)[] = []
    const boxes: VisualBox[] = []
    for (const visual of visualItems) {
      const { segment } = visual
      if (generation !== renderGeneration)
        return
      const display = await task.getDisplay(segment)
      if (generation !== renderGeneration)
        return
      if (!display)
        continue
      if ((display as { destroyed?: boolean }).destroyed)
        continue
      activeFilterSegmentIds.add(segment.id)
      applyVisualEffects(display, segment, visual.effects, {
        timeMs: renderTimelineMs,
        sourceTimeMs: visual.sourceTimeMs,
      }, visual.transition)

      let displayOpacity = visual.opacity
      let displayTransform = visual.transform
      if (segment.segmentType === 'sticker' && segment.svgMotion && segment.svgMotion.preset !== 'none') {
        const motionDelta = evaluateSvgStickerMotion(
          segment.svgMotion,
          Math.max(0, renderTimelineMs - segment.startTime),
          Math.max(1, segment.endTime - segment.startTime),
        )
        displayOpacity = clamp(displayOpacity * motionDelta.opacityMultiplier, 0, 1)
        const base = displayTransform ?? segment.transform ?? { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
        displayTransform = {
          position: [
            base.position[0] + motionDelta.offsetXNorm,
            base.position[1] + motionDelta.offsetYNorm,
            base.position[2],
          ],
          rotation: [
            base.rotation[0],
            base.rotation[1],
            base.rotation[2] + motionDelta.rotationDeg,
          ],
          scale: [
            base.scale[0] * motionDelta.scaleX,
            base.scale[1] * motionDelta.scaleY,
            base.scale[2],
          ],
        }
      }

      const { layout, baseWidth, baseHeight } = applyDisplayProps(display, segment, stageWidth, stageHeight, {
        opacity: displayOpacity,
        transform: displayTransform,
      })
      boxes.push({
        segmentId: segment.id,
        segmentType: segment.segmentType,
        zOrder: boxes.length,
        centerX: layout.centerX,
        centerY: layout.centerY,
        width: layout.width,
        height: layout.height,
        rotationRad: layout.rotationRad,
        baseWidth,
        baseHeight,
        hasTransformKeyframes: hasTransformKeyframes(segment),
      })
      if (isVideoSegment(segment))
        await updateVideoFrame(segment, visual.sourceTimeMs)
      else if (isSceneFramesSegment(segment))
        await updateProceduralSceneFrame(segment, visual.sourceTimeMs)
      if (generation !== renderGeneration)
        return
      renders.push(display)
    }

    if (generation !== renderGeneration)
      return
    evictInactiveSegmentFilters(activeFilterSegmentIds)
    layer.removeChildren()
    // Placeholders are not cached; destroy last frame's before rendering new ones.
    for (const display of lastPlaceholderDisplays)
      display.destroy()
    const cleaned = renders.filter(Boolean) as PixiDisplayObject[]
    lastPlaceholderDisplays = cleaned.filter(display => isPlaceholderDisplay(display))
    if (cleaned.length)
      layer.addChild(...cleaned)
    if (generation !== renderGeneration)
      return
    lastVisualBoxes = boxes
    task.app.render()
    if (isPlaying.value && (!visualItems.some(item => isVideoSegment(item.segment)) || videoFrameRevision !== previousVideoFrameRevision))
      statistics.record(Math.floor(renderTimelineMs * Math.max(protocol.fps || 30, 1) / 1000), performance.now())
  }

  // Filters are reused across frames per segment: only a structural change
  // (different effect chain / newly active palette fields) rebuilds them,
  // animated params are pushed into the live filters each frame.
  const resolveWebGl2Context = (): WebGL2RenderingContext | null => {
    const candidate = (app.renderer as { gl?: unknown }).gl
    return candidate && typeof (candidate as WebGL2RenderingContext).createShader === 'function'
      ? candidate as WebGL2RenderingContext
      : null
  }
  const segmentFilterCache = createSegmentFilterCache({
    resolveDefinition: param => resolveProtocolLutDefinition(validatedProtocol.value, param)
      ?? resolveProtocolEffectDefinition(validatedProtocol.value, param, resolveWebGl2Context())
      ?? resolveEffectDefinition(param),
    resolveTransition: transition => resolveProtocolTransitionDefinition(validatedProtocol.value, transition, resolveWebGl2Context())
      ?? getTransitionDefinition(transition.transitionId)
      ?? getTransitionDefinition(transition.transitionName),
  })

  function evictInactiveSegmentFilters(activeIds: Set<string>) {
    segmentFilterCache.evictInactive(activeIds)
  }

  function clearSegmentFilterCache() {
    segmentFilterCache.clear()
  }

  function applyVisualEffects(
    display: PixiDisplayObject,
    segment: SegmentUnion,
    effects: TimelinePlan['visuals'][number]['effects'],
    ctx: ShaderEffectContext,
    transition: VisualRenderItem['transition'],
  ) {
    const palette = 'palette' in segment ? segment.palette : undefined
    // Mask/chroma key exist on frames and sticker segments only.
    const appearance = 'mask' in segment || 'chromaKey' in segment
      ? { mask: segment.mask, chromaKey: segment.chromaKey }
      : undefined
    const downstreamFilters = segmentFilterCache.resolve(segment.id, effects, palette, ctx, transition, appearance)
    const sceneEntry = sceneEntries.get(segment.id)
    const filters = sceneEntry?.kind === 'shader'
      ? [sceneEntry.generatorFilter, ...downstreamFilters]
      : downstreamFilters

    ;(display as PixiDisplayObject & { filters?: PixiFilter[] | null }).filters
      = filters.length ? filters : null
  }

  const queueRender = createRenderQueue(() => renderScene({
    app,
    layer,
    protocol: validatedProtocol.value,
    at: currentTime.value,
    getDisplay: getDisplayForSegment,
  }))

  let assetResolutionRevision = 0
  let rendererDestroyed = false
  const applyProtocol = (nextProtocol: IVideoProtocol, nextAudioProtocol: IVideoProtocol, revision: number, nextHandles: AssetUrlHandle[]) => {
    if (rendererDestroyed || revision !== assetResolutionRevision) {
      nextHandles.forEach(handle => handle.release())
      return
    }
    activeAssetHandles.forEach(handle => handle.release())
    activeAssetHandles = nextHandles
    validatedProtocol.value = nextProtocol
    validatedAudioProtocol.value = nextAudioProtocol
    audioManager.setProtocol(validatedAudioProtocol.value)
    resetSchedulerState()
    if (isPlaying.value)
      previewAudioTicker.tick()
    renderGeneration += 1
    clearDisplays()
    if (opts.warmUpResources !== false) {
      warmUpResources(validatedProtocol.value)
    }
    void prepareMediaElementSources(validatedAudioProtocol.value)
      .catch(err => console.error('[renderer] failed to prepare audio sources', err))
    cleanupCache(validatedProtocol.value)
    cleanupMediaElementObjectUrls(validatedProtocol.value)
    clampCurrentTime()
    if (!opts.manualRender)
      queueRender()
  }

  const syncProtocol = (protocol: IVideoProtocol): void | Promise<void> => {
    const revision = ++assetResolutionRevision
    if (!opts.resolveAssetUrl) {
      applyProtocol(
        validator.verify(cloneProtocol(protocol)),
        validator.verify(cloneProtocol(protocol)),
        revision,
        [],
      )
      return
    }
    const nextHandles: AssetUrlHandle[] = []
    return Promise.all([
      resolveProtocolAssetUrls(protocol, opts.resolveAssetUrl, { media: 'visual' }, handle => nextHandles.push(handle)),
      resolveProtocolAssetUrls(protocol, opts.resolveAssetUrl, { media: 'audio' }, handle => nextHandles.push(handle)),
    ]).then(([visual, audio]) => applyProtocol(
      validator.verify(visual),
      validator.verify(audio),
      revision,
      nextHandles,
    )).catch((error) => {
      nextHandles.forEach(handle => handle.release())
      throw error
    })
  }

  const refreshAssets = async () => {
    await syncProtocol(unref(protocolInput))
    await prepareMediaElementSources(validatedAudioProtocol.value)
  }

  const scope = effectScope()
  scope.run(() => {
    // Sync external protocol mutations into a verified snapshot the renderer can rely on.
    watch(
      () => unref(protocolInput),
      (protocol) => {
        try {
          const pending = syncProtocol(protocol)
          if (pending)
            void pending.catch(err => console.error('[renderer] failed to resolve protocol assets', err))
        }
        catch (err) {
          console.error('[renderer] invalid protocol update', err)
        }
      },
      { deep: true, immediate: true },
    )

    if (!opts.manualRender) {
      // React to time changes.
      watch(currentTime, () => {
        clampCurrentTime()
        const frame = Math.floor(currentTime.value * Math.max(validatedProtocol.value.fps || 30, 1) / 1000)
        if (isPlaying.value && frame === lastRequestedFrame)
          return
        lastRequestedFrame = frame
        queueRender()
      })
    }

    // Keep duration/currentTime in sync with protocol updates.
    watch(duration, () => clampCurrentTime())
  })

  function clampCurrentTime() {
    const nextDuration = duration.value
    if (nextDuration <= 0)
      currentTime.value = 0
    else if (currentTime.value > nextDuration)
      currentTime.value = nextDuration
    else if (currentTime.value < 0)
      currentTime.value = 0
  }

  function warmUpResources(protocol: IVideoProtocol) {
    for (const url of collectResourceUrls(protocol)) {
      if (resourceWarmUp.has(url))
        continue

      resourceWarmUp.add(url)
      if (inferUrlMediaType(url) === 'video')
        continue
      if (!shouldUseResourceManager(url))
        continue
      resourceManager.add(url).catch(() => {
        // noop – render will fall back to Texture.from(url)
      })
    }
  }

  async function prepareMediaElementSources(protocol: IVideoProtocol) {
    const localSources: Promise<string | undefined>[] = []
    for (const track of protocol.tracks) {
      for (const segment of track.children) {
        if (segment.segmentType !== 'audio' && !isVideoSegment(segment))
          continue
        if ((segment.volume ?? 1) <= 0)
          continue
        if (segment.url.startsWith('local-asset://') || (opts.streamRemoteMedia && /^https?:\/\//i.test(segment.url)))
          localSources.push(ensureMediaElementObjectUrl(segment.url))
      }
    }
    await Promise.all(localSources)
  }

  function cleanupCache(protocol: IVideoProtocol) {
    const activeUrls = new Set([...collectResourceUrls(protocol), ...collectResourceUrls(validatedAudioProtocol.value)])
    for (const [url, file] of resourceFiles) {
      if (!activeUrls.has(url)) {
        file.release?.()
        resourceFiles.delete(url)
      }
    }
    for (const [url, handle] of streamingMediaInputs) {
      if (!activeUrls.has(url)) {
        handle.dispose()
        streamingMediaInputs.delete(url)
      }
    }
    const ids = new Set<string>()
    for (const track of protocol.tracks) {
      for (const child of track.children)
        ids.add(child.id)
    }
    for (const [id, display] of displayCache) {
      if (ids.has(id))
        continue
      display.destroy()
      displayCache.delete(id)
    }
    for (const [id, entry] of videoEntries) {
      if (ids.has(id))
        continue
      destroyVideoEntry(entry)
      videoEntries.delete(id)
    }
    for (const [id, entry] of sceneEntries) {
      if (ids.has(id))
        continue
      destroySceneEntry(entry)
      sceneEntries.delete(id)
    }
  }

  function cleanupMediaElementObjectUrls(protocol: IVideoProtocol) {
    const activeKeys = new Set<string>()
    for (const track of protocol.tracks) {
      for (const segment of track.children) {
        if (segment.segmentType !== 'audio' && !isVideoSegment(segment))
          continue
        const key = getResourceKey(segment.url)
        if (key)
          activeKeys.add(key)
      }
    }

    for (const [key, objectUrl] of mediaElementObjectUrls) {
      if (activeKeys.has(key))
        continue
      URL.revokeObjectURL(objectUrl)
      mediaElementObjectUrls.delete(key)
    }
  }

  function clearDisplays() {
    layer.removeChildren()
    clearSegmentFilterCache()
    for (const display of displayCache.values()) {
      display.destroy()
    }
    displayCache.clear()
    displayLoading.clear()
    for (const entry of videoEntries.values())
      destroyVideoEntry(entry)
    videoEntries.clear()
    for (const entry of sceneEntries.values())
      destroySceneEntry(entry)
    sceneEntries.clear()
  }

  function play() {
    if (isPlaying.value)
      return
    isPlaying.value = true
    const now = performance.now()
    statistics.reset(now)
    playbackStats.value = statistics.sample(now)
    lastStatisticsAt = now
    lastRequestedFrame = -1
    transport.seek(currentTime.value, now)
    transport.play(now)
    previewAudioTicker.start()
    lastTickAt = now
    rafId = requestAnimationFrame(loop)
  }

  function pause() {
    isPlaying.value = false
    playbackStats.value = { ...statistics.sample(performance.now()), fps: 0 }
    const now = performance.now()
    transport.pause(now)
    previewAudioTicker.stop()
    resetSchedulerState()
    if (rafId !== undefined)
      cancelAnimationFrame(rafId)
    rafId = undefined
    if (opts.freezeOnPause !== false)
      freezeVideoEntries()
  }

  function loop() {
    tick()
    if (isPlaying.value)
      rafId = requestAnimationFrame(loop)
  }

  function setPlaybackRate(rate: number) {
    if (!Number.isFinite(rate) || rate <= 0)
      throw new Error('Playback rate must be a positive number.')
    playbackRate = rate
    const now = performance.now()
    transport.seek(currentTime.value, now)
    transport.setRate(rate, now)
    lastTickAt = now
    if (isPlaying.value)
      previewAudioTicker.tick()
  }

  function tick(deltaMs?: number) {
    if (!isPlaying.value && deltaMs === undefined)
      return

    const now = performance.now()
    if (now - lastStatisticsAt >= 250) {
      playbackStats.value = statistics.sample(now)
      lastStatisticsAt = now
    }
    const delta = deltaMs ?? (lastTickAt ? (now - lastTickAt) * playbackRate : 0)
    lastTickAt = now

    if (delta === 0)
      return

    currentTime.value = clamp(
      currentTime.value + delta,
      0,
      duration.value || Number.POSITIVE_INFINITY,
    )

    if (duration.value > 0 && currentTime.value >= duration.value)
      pause()

    // render happens via watch on currentTime
  }

  function seek(time: number) {
    statistics.seek()
    lastRequestedFrame = -1
    currentTime.value = clamp(time, 0, duration.value || Number.POSITIVE_INFINITY)
    transport.seek(currentTime.value, performance.now())
    resetSchedulerState()
    if (isPlaying.value)
      previewAudioTicker.tick()
  }

  async function renderAt(time: number) {
    currentTime.value = clamp(time, 0, duration.value || Number.POSITIVE_INFINITY)
    transport.seek(currentTime.value, performance.now())
    resetSchedulerState()
    if (isPlaying.value)
      previewAudioTicker.tick()
    await queueRender()
  }

  async function getDisplayForSegment(segment: SegmentUnion) {
    const cached = displayCache.get(segment.id)
    if (cached)
      return cached

    const loading = displayLoading.get(segment.id)
    if (loading)
      return loading

    const generation = renderGeneration
    const promise = loadDisplay(segment)
    displayLoading.set(segment.id, promise)

    try {
      const display = await promise
      if (rendererDestroyed || generation !== renderGeneration) {
        discardStaleDisplay(segment.id, display)
        return undefined
      }
      // Placeholders mark a failed load: show them this frame but do not cache,
      // so the next render retries the real resource.
      if (display && !isPlaceholderDisplay(display))
        displayCache.set(segment.id, display)
      return display
    }
    finally {
      if (displayLoading.get(segment.id) === promise)
        displayLoading.delete(segment.id)
    }
  }

  function preloadUpcomingVideoDisplays(protocol: IVideoProtocol, atMs: number) {
    const availableSlots = VIDEO_PRELOAD_LIMIT - videoDisplayPreloading.size
    if (availableSlots <= 0)
      return

    const windowEndMs = atMs + VIDEO_PRELOAD_LOOKAHEAD_MS
    const incomingByToId = collectIncomingTransitionByToSegmentId(protocol)
    const candidates: Array<{ segment: IVideoFramesSegment, incoming?: ResolvedTransitionEdge }> = []

    for (const track of protocol.tracks) {
      for (const segment of track.children) {
        if (!isVideoSegment(segment))
          continue
        if (segment.startTime <= atMs || segment.startTime > windowEndMs)
          continue
        if (displayCache.has(segment.id) || displayLoading.has(segment.id) || videoDisplayPreloading.has(segment.id))
          continue
        candidates.push({ segment, incoming: incomingByToId.get(segment.id) })
      }
    }

    candidates.sort((left, right) => left.segment.startTime - right.segment.startTime)
    for (const { segment, incoming } of candidates.slice(0, availableSlots))
      void preloadVideoDisplay(segment, renderGeneration, incoming)
  }

  async function preloadVideoDisplay(
    segment: IVideoFramesSegment,
    generation: number,
    incoming?: ResolvedTransitionEdge,
  ) {
    videoDisplayPreloading.add(segment.id)
    try {
      const display = await loadDisplay(segment)
      if (generation !== renderGeneration) {
        discardStaleDisplay(segment.id, display)
        return
      }
      if (display && !displayCache.has(segment.id))
        displayCache.set(segment.id, display)
      const initialSourceMs = incoming
        ? mapIncomingTransitionPreviewSourceTimeMs(segment, incoming.duration, 0)
        : Math.max(segment.fromTime ?? 0, 0)
      await updateVideoFrame(segment, initialSourceMs)
    }
    catch (err) {
      console.error('[renderer] failed to preload upcoming video segment', segment.url, err)
    }
    finally {
      videoDisplayPreloading.delete(segment.id)
    }
  }

  function discardStaleDisplay(segmentId: string, display: PixiDisplayObject | undefined) {
    const entry = videoEntries.get(segmentId)
    if (entry && entry.sprite === display) {
      destroyVideoEntry(entry)
      videoEntries.delete(segmentId)
    }
    const sceneEntry = sceneEntries.get(segmentId)
    if (sceneEntry && sceneEntry.sprite === display) {
      destroySceneEntry(sceneEntry)
      sceneEntries.delete(segmentId)
    }
    if (displayCache.get(segmentId) === display)
      displayCache.delete(segmentId)
    if (display && !(display as { destroyed?: boolean }).destroyed)
      display.destroy()
  }

  function destroySceneEntry(entry: ProceduralSceneRuntimeEntry) {
    entry.sprite.filters = null
    if (entry.kind === 'shader')
      entry.generatorFilter.destroy()
    entry.texture.destroy(true)
  }

  async function updateProceduralSceneFrame(segment: ISceneFramesSegment, sourceTimeMs: number) {
    const entry = sceneEntries.get(segment.id)
    if (!entry)
      return
    const definition = resolveSceneDefinition(validatedProtocol.value, segment.sceneId)
    if (!definition)
      return

    const rate = normalizePlayRate(segment.playRate)
    const fromTimeSec = Math.max(0, segment.fromTime ?? 0) / 1000
    const localTimeSec = fromTimeSec + (Math.max(0, sourceTimeMs) / 1000) * rate
    const durationSec = Math.max(0.001, ((segment.endTime - segment.startTime) / 1000) * rate)

    if (entry.kind === 'shader') {
      updateShaderSceneEntry(entry, definition, segment, localTimeSec, durationSec)
      videoFrameRevision++
      return
    }

    const updated = await updateCanvas2DSceneEntry(entry, canvasSceneExecutor, definition, segment, localTimeSec, durationSec)
    if (updated)
      videoFrameRevision++
  }

  async function loadDisplay(segment: SegmentUnion): Promise<PixiDisplayObject | undefined> {
    if (isSceneFramesSegment(segment)) {
      const definition = resolveSceneDefinition(validatedProtocol.value, segment.sceneId)
      if (!definition)
        return placeholder(segment.segmentType, segment.sceneId)

      const stageW = Math.max(2, validatedProtocol.value.width || app.renderer.width || 1280)
      const stageH = Math.max(2, validatedProtocol.value.height || app.renderer.height || 720)
      const wantedKey = makeSceneStructuralKey(definition, definition.width ?? stageW, definition.height ?? stageH)
      const existing = sceneEntries.get(segment.id)
      if (existing && existing.sceneKey === wantedKey)
        return existing.sprite
      if (existing) {
        destroySceneEntry(existing)
        sceneEntries.delete(segment.id)
      }

      const entry = definition.runtime === 'shader'
        ? createShaderSceneEntry(definition, stageW, stageH, resolveWebGl2Context())
        : createCanvas2DSceneEntry(definition, stageW, stageH)
      if (!entry)
        return placeholder(segment.segmentType, segment.sceneId)

      sceneEntries.set(segment.id, entry)
      return entry.sprite
    }

    // prioritize static resources via protocol resource manager
    if (segment.segmentType === 'frames' || segment.segmentType === 'sticker') {
      if (segment.segmentType === 'sticker' && typeof segment.svg === 'string' && segment.svg.trim()) {
        try {
          const rendered = await rasterizeSafeSvgToBitmap(segment.svg, Math.min(4, Math.max(2, app.renderer.resolution || 2)))
          const scale = rendered.bitmap.width / Math.max(1, rendered.width)
          const texture = new Texture({
            source: new ImageSource({ resource: rendered.bitmap, resolution: scale }),
          })
          return new Sprite(texture)
        }
        catch (err) {
          console.warn('[renderer] rejected unsafe or invalid inline sticker SVG', err)
          return placeholder(segment.segmentType, segment.url)
        }
      }

      if (!segment.url)
        return placeholder(segment.segmentType)

      if ('format' in segment && segment.format === 'svg' && segment.url.startsWith('data:image/svg+xml')) {
        try {
          const decodedSvg = decodeSvgDataUrl(segment.url)
          if (decodedSvg) {
            const rendered = await rasterizeSafeSvgToBitmap(decodedSvg, Math.min(4, Math.max(2, app.renderer.resolution || 2)))
            const scale = rendered.bitmap.width / Math.max(1, rendered.width)
            const texture = new Texture({
              source: new ImageSource({ resource: rendered.bitmap, resolution: scale }),
            })
            return new Sprite(texture)
          }
        }
        catch (err) {
          console.warn('[renderer] rejected unsafe SVG data URL', err)
          return placeholder(segment.segmentType, segment.url)
        }
      }

      if ('type' in segment && segment.type === 'video') {
        if (isRenderableVideoUrl(segment.url)) {
          const sprite = await loadVideoSprite(segment)
          if (sprite)
            return sprite
          return placeholder(segment.segmentType, segment.url)
        }
      }

      const texture = await loadTexture(segment.url)
      if (texture)
        return new Sprite(texture)
      return placeholder(segment.segmentType, segment.url)
    }

    if (segment.segmentType === 'text')
      return await buildTextDisplay(segment)

    if (segment.segmentType === 'effect' || segment.segmentType === 'filter')
      return undefined

    // audio segments do not render visuals
    return undefined
  }

  function decodeSvgDataUrl(dataUrl: string): string | undefined {
    const commaIdx = dataUrl.indexOf(',')
    if (commaIdx === -1)
      return undefined
    const header = dataUrl.slice(0, commaIdx).toLowerCase()
    const payload = dataUrl.slice(commaIdx + 1)
    try {
      if (header.includes(';base64'))
        return atob(payload)
      return decodeURIComponent(payload)
    }
    catch {
      return undefined
    }
  }

  function computeTextRasterScale(segment: ITextSegment, measured: { width: number, height: number }) {
    const stageWidth = Math.max(1, app.renderer.width)
    const stageHeight = Math.max(1, app.renderer.height)
    // Contain-fit magnification applied by the layout (undefined fillMode => contain).
    let magnification = Math.min(
      stageWidth / Math.max(1, measured.width),
      stageHeight / Math.max(1, measured.height),
    )
    const transformScale = segment.transform?.scale
    if (transformScale)
      magnification *= Math.max(Math.abs(transformScale[0] ?? 1), Math.abs(transformScale[1] ?? 1), 0.01)
    const resolution = app.renderer.resolution || 1
    const raw = magnification * resolution
    // Quantize to 0.5 steps to bound cache cardinality across resizes.
    return Math.min(8, Math.max(1, Math.round(raw * 2) / 2))
  }

  async function buildTextDisplay(segment: ITextSegment): Promise<PixiDisplayObject | undefined> {
    const runs = buildTextRuns(segment.texts)
    if (!runs.length)
      return undefined

    textDisplayIds.add(segment.id)
    const measured = hasFlowerTextFeatures(segment.texts)
      ? compileFlowerTextToSvg(segment.texts)
      : measureTextRuns(runs)
    const rendered = await renderStyledTextsBitmap(segment.texts, computeTextRasterScale(segment, measured))
    // resolution maps the oversampled bitmap back to its CSS-pixel layout size.
    const texture = new Texture({
      source: new ImageSource({ resource: rendered.bitmap, resolution: rendered.scale }),
    })
    return new Sprite(texture)
  }

  async function loadTexture(url: string) {
    const isDataUrl = url.startsWith('data:')
    const isHttp = /^https?:\/\//.test(url)

    if (!isDataUrl && !isHttp) {
      try {
        await resourceManager.add(url)
        const res = await resourceManager.get(url)
        if (res instanceof HTMLImageElement)
          return Texture.from(res)
      }
      catch {
        // fall through to direct image load
      }
    }

    // load image directly to avoid invalid path issues with http/data URLs
    return await loadImageTexture(url)
  }

  async function loadVideoSprite(segment: SegmentUnion & { type: 'video', url: string, reversed?: boolean }): Promise<Sprite | undefined> {
    // Protocol changes can dispose inputs while their asynchronous loads are pending.
    const generation = renderGeneration
    const isStale = () => rendererDestroyed || generation !== renderGeneration
    const acceptEntry = (entry: VideoEntry | undefined) => {
      if (!entry)
        return undefined
      if (isStale()) {
        destroyVideoEntry(entry)
        entry.sprite.destroy()
        entry.texture.destroy(true)
        return undefined
      }
      videoEntries.set(segment.id, entry)
      return entry.sprite
    }
    const existing = videoEntries.get(segment.id)
    if (existing)
      return existing.sprite

    const urlKey = getResourceKey(segment.url)
    const allowDecoder = videoSourceMode !== 'element' || segment.reversed === true
    // Reversed playback needs random frame access, which the <video> element
    // cannot provide. Such segments are decoder-only; without a decoder they
    // stay unrendered rather than playing forwards by accident.
    if (segment.reversed === true) {
      if (!allowDecoder || (urlKey && decoderUnsupportedKeys.has(urlKey))) {
        console.warn('[renderer] reversed video requires the decoder path', segment.url)
        return undefined
      }
      const reversedEntry = await loadVideoSpriteViaDecoder(segment.url).catch((err) => {
        if (!isStale())
          console.error('[renderer] failed to load reversed video via decoder', segment.url, err)
        return undefined
      })
      return acceptEntry(reversedEntry)
    }

    void ensureMediaElementObjectUrl(segment.url)
    if (urlKey && decoderUnsupportedKeys.has(urlKey)) {
      const spriteFromElement = await loadVideoSpriteViaElement(segment.url).catch((err) => {
        if (!isStale())
          console.error('[renderer] failed to load video via <video>', segment.url, err)
        return undefined
      })
      return acceptEntry(spriteFromElement)
    }

    if (allowDecoder) {
      let decoderLoadError: unknown
      const spriteFromDecoder = await loadVideoSpriteViaDecoder(
        segment.url,
        undefined,
        opts.videoFrameSchedule?.get(segment.id),
      ).catch((err) => {
        if (isStale())
          return undefined
        decoderLoadError = err
        if (!urlKey || !decoderErrorLoggedKeys.has(urlKey)) {
          if (urlKey)
            decoderErrorLoggedKeys.add(urlKey)
          console.error('[renderer] failed to load video via decoder', segment.url, err)
        }
        return undefined
      })
      if (spriteFromDecoder)
        return acceptEntry(spriteFromDecoder)
      if (isStale())
        return undefined
      if (isMediaResourceHttpError(decoderLoadError))
        return undefined
      if (opts.streamRemoteMedia) {
        opts.onMediaError?.(decoderLoadError instanceof Error ? decoderLoadError : new Error('Streaming video decoding is unavailable.'))
        return undefined
      }
    }

    const spriteFromElement = await loadVideoSpriteViaElement(segment.url).catch((err) => {
      if (!isStale())
        console.error('[renderer] failed to load video via <video>', segment.url, err)
      return undefined
    })
    return acceptEntry(spriteFromElement)
  }

  async function updateVideoFrame(
    segment: IVideoFramesSegment,
    sourceTimeMs: number,
  ) {
    const entry = videoEntries.get(segment.id)
    if (!entry)
      return

    try {
      let relativeMs = Math.max(0, sourceTimeMs)
      if (entry.meta?.durationMs && entry.meta.durationMs > 0)
        relativeMs = Math.min(relativeMs, Math.max(0, entry.meta.durationMs - 16))
      if (entry.kind === 'frozen') {
        const urlKey = getResourceKey(segment.url)
        if (!urlKey)
          return
        const revived = await loadVideoEntry(segment.url, urlKey, { sprite: entry.sprite, oldTexture: entry.texture }, segment.reversed === true)
        if (!revived)
          return
        videoEntries.set(segment.id, revived)
        return await updateVideoFrame(segment, sourceTimeMs)
      }
      if (entry.kind === 'decoder') {
        try {
          const ctx = entry.canvas.getContext('2d')
          if (ctx) {
            const drawn = await entry.handle.drawFrame(ctx, relativeMs, { sequential: isPlaying.value && segment.reversed !== true && !offlineComposition })
            if (drawn) {
              videoFrameRevision++
              refreshCanvasTexture(entry.texture)
              if (streamingAudioPrepared)
                opts.onVideoFrameRendered?.(segment.url)
            }
          }
          return
        }
        catch (err) {
          if (videoEntries.get(segment.id) !== entry)
            return
          if (isInputDisposedError(err)) {
            entry.handle.dispose()
            videoEntries.set(segment.id, {
              kind: 'frozen',
              canvas: entry.canvas,
              texture: entry.texture,
              sprite: entry.sprite,
              meta: entry.meta,
            })
            return
          }
          if (opts.streamRemoteMedia) {
            opts.onMediaError?.(err instanceof Error ? err : new Error('Streaming video decoding failed.'))
            return
          }
          const urlKey = getResourceKey(segment.url)
          // Reversed segments cannot fall back to the <video> element.
          if (urlKey && segment.reversed !== true) {
            decoderUnsupportedKeys.add(urlKey)
            entry.handle.dispose()
            const replacement = await loadVideoSpriteViaElement(segment.url, { sprite: entry.sprite, oldTexture: entry.texture }).catch((elementErr) => {
              console.error('[renderer] failed to fallback to <video> after decoder error', segment.url, elementErr)
              return undefined
            })
            if (replacement) {
              videoEntries.set(segment.id, replacement)
              return await updateVideoFrame(segment, sourceTimeMs)
            }
          }
          if (urlKey && !decoderErrorLoggedKeys.has(urlKey)) {
            decoderErrorLoggedKeys.add(urlKey)
            console.error('[renderer] decoder frame failed', segment.url, err)
          }
          return
        }
      }

      const relativeSec = relativeMs / 1000
      if (!Number.isFinite(relativeSec))
        return
      if (entry.kind !== 'element')
        return
      // The element path always plays forwards; never drive it for a reversed segment.
      if (segment.reversed === true)
        return
      await updateVideoElementFrame(entry, {
        targetSec: relativeSec,
        playbackRate: (segment.playRate ?? 1) * playbackRate,
      })
    }
    catch (err) {
      console.error('[renderer] update video frame failed', err)
    }
  }

  async function loadVideoEntry(
    url: string,
    urlKey: string,
    reuse: { sprite: Sprite, oldTexture?: Texture },
    decoderOnly = false,
  ) {
    const allowDecoder = videoSourceMode !== 'element' || decoderOnly
    if (decoderUnsupportedKeys.has(urlKey))
      return decoderOnly ? undefined : await loadVideoSpriteViaElement(url, reuse).catch(() => undefined)

    if (allowDecoder) {
      let decoderLoadError: unknown
      const fromDecoder = await loadVideoSpriteViaDecoder(url, reuse).catch((err) => {
        decoderLoadError = err
        return undefined
      })
      if (fromDecoder)
        return fromDecoder
      if (isMediaResourceHttpError(decoderLoadError))
        throw decoderLoadError
    }

    if (decoderOnly)
      return undefined
    return await loadVideoSpriteViaElement(url, reuse).catch(() => undefined)
  }

  function isVideoSegment(segment: SegmentUnion): segment is IVideoFramesSegment {
    return segment.segmentType === 'frames'
      && segment.type === 'video'
      && typeof segment.url === 'string'
      && isRenderableVideoUrl(segment.url)
  }

  function normalizeRenderTime(protocol: IVideoProtocol, at: number) {
    const total = computeDuration(protocol)
    if (total <= 0)
      return 0
    if (at < total)
      return at
    // Keep the last visible frame when playback reaches the end.
    const frameWindow = Math.max(1000 / Math.max(protocol.fps || 30, 1), 1)
    return Math.max(total - frameWindow, 0)
  }

  async function getOpfsFile(url: string) {
    const existing = resourceFiles.get(url)
    if (existing)
      return existing
    const file = await resourceManager.getFile(url)
    if (file) {
      if (rendererDestroyed) {
        file.release?.()
        return undefined
      }
      resourceFiles.get(url)?.release?.()
      resourceFiles.set(url, file)
    }
    return file
  }

  async function loadAudioBuffer(segment: IAudioSegment | IVideoFramesSegment): Promise<AudioBuffer | undefined> {
    if (!segment.url)
      return undefined
    let file: CachedResourceFile | undefined
    if (shouldUseResourceManager(segment.url)) {
      if (!opts.streamRemoteMedia)
        await resourceManager.add(segment.url).catch(() => {})
      file = await getOpfsFile(segment.url)
    }
    const originFile = file ? await file.getOriginFile() : undefined
    const source = originFile ?? (opts.streamRemoteMedia ? segment.url : await fetchMediaBlob(segment.url))
    const handle = opts.streamRemoteMedia ? openStreamingMediaInput(source) : openMediaInput(source)
    try {
      if (!(await handle.canDecodeAudio())) {
        if (opts.streamRemoteMedia && (await handle.meta({ includeFrameRate: false, includeDuration: false })).hasAudio)
          throw new Error('Streaming preview requires a supported WebCodecs audio decoder.')
        return undefined
      }
      const fromTimeMs = Math.max(0, segment.fromTime ?? 0)
      const spanMs = sourceSpanMs(segment)
      if (spanMs <= 0)
        return undefined
      const buffer = await handle.decodeAudioSlice(fromTimeMs, fromTimeMs + spanMs)
      if (buffer && segment.reversed === true)
        reverseAudioBufferInPlace(buffer)
      return buffer
    }
    catch (error) {
      if (opts.streamRemoteMedia) {
        console.error('[renderer] streaming audio failed', error)
        opts.onMediaError?.(error instanceof Error ? error : new Error('Streaming audio failed.'))
      }
      return undefined
    }
    finally {
      handle.dispose()
    }
  }

  function resolveMediaElementUrl(segment: { url: string, segmentType?: string, type?: string }) {
    const key = getResourceKey(segment.url)
    if (!key)
      return undefined

    void ensureMediaElementObjectUrl(segment.url)
    return mediaElementObjectUrls.get(key)
  }

  async function ensureMediaElementObjectUrl(url: string): Promise<string | undefined> {
    // Hosts using Asset Service own remote caching. Keep local protocol resources resolvable.
    if (!shouldUseResourceManager(url))
      return undefined

    const key = getResourceKey(url)
    if (!key)
      return undefined

    const existing = mediaElementObjectUrls.get(key)
    if (existing)
      return existing

    const loading = mediaElementObjectUrlLoading.get(key)
    if (loading)
      return await loading

    const job = (async () => {
      if (!opts.streamRemoteMedia || url.startsWith('local-asset://'))
        await resourceManager.add(url).catch(() => {})
      const file = await getOpfsFile(url)
      if (!file)
        return undefined

      const originFile = await file.getOriginFile()
      if (!originFile)
        return undefined

      const objectUrl = URL.createObjectURL(originFile)
      mediaElementObjectUrls.set(key, objectUrl)
      if (isPlaying.value && !rendererDestroyed) {
        // The first play attempt may have used the synthetic local-asset URL.
        // Re-evaluate from a clean state so AudioManager swaps in the blob URL.
        previewRunner.reset()
        previewAudioTicker.tick()
      }
      return objectUrl
    })()

    mediaElementObjectUrlLoading.set(key, job)
    try {
      return await job
    }
    finally {
      mediaElementObjectUrlLoading.delete(key)
    }
  }

  function shouldUseResourceManager(url: string) {
    if (!url)
      return false
    if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('scene:'))
      return false
    return true
  }

  function freezeVideoEntries() {
    for (const [id, entry] of videoEntries) {
      if (entry.kind === 'decoder') {
        entry.handle.dispose()
        videoEntries.set(id, {
          kind: 'frozen',
          canvas: entry.canvas,
          texture: entry.texture,
          sprite: entry.sprite,
          meta: entry.meta,
        })
        continue
      }

      if (entry.kind === 'element')
        entry.video.pause()
    }
  }

  function destroyVideoEntry(entry: VideoEntry) {
    if (entry.kind === 'decoder') {
      entry.handle.dispose()
      return
    }

    if (entry.kind === 'frozen')
      return

    entry.video.pause()
    const objectUrl = videoObjectUrls.get(entry.video)
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl)
      videoObjectUrls.delete(entry.video)
    }
    entry.video.removeAttribute('src')
    entry.video.load()
  }

  function waitForMediaEvent(target: HTMLMediaElement, type: string, timeoutMs = 1000) {
    return new Promise<void>((resolve, reject) => {
      let cleanup = () => {}
      const timer = window.setTimeout(() => {
        cleanup()
        reject(new Error(`Timed out waiting for media event: ${type}`))
      }, timeoutMs)

      const onOk = () => {
        cleanup()
        resolve()
      }
      const onErr = () => {
        cleanup()
        const mediaError = target.error ? `${target.error.code}` : 'unknown'
        reject(new Error(`Media error (${mediaError}) while waiting for ${type}`))
      }
      cleanup = () => {
        window.clearTimeout(timer)
        target.removeEventListener(type, onOk)
        target.removeEventListener('error', onErr)
      }

      target.addEventListener(type, onOk, { once: true })
      target.addEventListener('error', onErr, { once: true })
    })
  }

  async function loadVideoSpriteViaDecoder(
    url: string,
    reuse?: { sprite: Sprite, oldTexture?: Texture },
    frameSequence?: readonly number[],
  ): Promise<VideoEntry | undefined> {
    const generation = renderGeneration
    const isStale = () => rendererDestroyed || generation !== renderGeneration
    let file: CachedResourceFile | undefined
    if (shouldUseResourceManager(url)) {
      if (!opts.streamRemoteMedia)
        await resourceManager.add(url).catch(() => {})
      file = await getOpfsFile(url)
    }

    const originFile = file ? await file.getOriginFile() : undefined
    const source = originFile ?? (opts.streamRemoteMedia ? url : await fetchMediaBlob(url))
    if (isStale())
      return undefined
    const handle = opts.streamRemoteMedia ? openStreamingMediaInput(source) : openMediaInput(source)
    try {
      const canDecode = await handle.canDecodeVideo()
      if (isStale()) {
        handle.dispose()
        return undefined
      }
      if (!canDecode) {
        handle.dispose()
        if (opts.streamRemoteMedia)
          throw new Error('Streaming preview requires a supported WebCodecs video decoder.')
        const urlKey = getResourceKey(url)
        if (urlKey)
          decoderUnsupportedKeys.add(urlKey)
        return undefined
      }
      if (frameSequence?.length)
        handle.prepareVideoFrameSequence(frameSequence)

      const { width, height, durationMs } = await handle.meta({ includeFrameRate: false, includeDuration: false })
      if (isStale()) {
        handle.dispose()
        return undefined
      }
      const canvas = document.createElement('canvas')
      canvas.width = width || 1
      canvas.height = height || 1
      const texture = Texture.from(canvas)
      const sprite = reuse?.sprite ?? new Sprite(texture)
      if (reuse?.sprite) {
        reuse.sprite.texture = texture
        reuse.oldTexture?.destroy(true)
      }

      return { kind: 'decoder', handle, canvas, texture, sprite, meta: { width, height, durationMs } }
    }
    catch (err) {
      handle.dispose()
      throw err
    }
  }

  function openStreamingMediaInput(source: string | Blob): MediaInputHandle {
    if (typeof source !== 'string')
      return openMediaInput(source)
    let handle = streamingMediaInputs.get(source)
    if (!handle) {
      handle = openMediaInput(source)
      streamingMediaInputs.set(source, handle)
    }
    // Audio windows and video frames share the same range cache. The renderer owns disposal.
    return { ...handle, dispose() {} }
  }

  function inferUrlMediaType(url: string): 'video' | 'image' | 'audio' | 'unknown' {
    const raw = url.split('#')[0]!.split('?')[0]!
    const ext = raw.split('/').pop()?.split('.').pop()?.toLowerCase() ?? ''
    if (['mp4', 'm4v', 'mov', 'webm'].includes(ext))
      return 'video'
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif'].includes(ext))
      return 'image'
    if (['mp3', 'wav', 'aac', 'm4a', 'ogg', 'flac'].includes(ext))
      return 'audio'
    return 'unknown'
  }

  function isRenderableVideoUrl(url: string) {
    const kind = inferUrlMediaType(url)
    if (kind === 'image' || kind === 'audio')
      return false
    // Treat unknown as video to support blob URLs or extension-less endpoints.
    return true
  }

  async function loadVideoSpriteViaElement(url: string, reuse?: { sprite: Sprite, oldTexture?: Texture }): Promise<VideoEntry | undefined> {
    const video = document.createElement('video')
    video.crossOrigin = 'anonymous'
    video.muted = true
    video.playsInline = true
    video.preload = 'metadata'
    video.src = url
    video.load()

    try {
      await waitForMediaEvent(video, 'loadedmetadata', 15000)
    }
    catch (err) {
      video.pause()
      const objectUrl = videoObjectUrls.get(video)
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl)
        videoObjectUrls.delete(video)
      }
      video.removeAttribute('src')
      video.load()
      throw err
    }

    const width = video.videoWidth || 1
    const height = video.videoHeight || 1

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const texture = Texture.from(canvas)
    const sprite = reuse?.sprite ?? new Sprite(texture)
    if (reuse?.sprite) {
      reuse.sprite.texture = texture
      reuse.oldTexture?.destroy(true)
    }

    return { kind: 'element', video, canvas, texture, sprite, meta: { width, height } }
  }

  async function updateVideoElementFrame(entry: Extract<VideoEntry, { kind: 'element' }>, frameOptions: { targetSec: number, playbackRate: number }) {
    const { video, canvas, texture } = entry

    video.playbackRate = Number.isFinite(frameOptions.playbackRate) && frameOptions.playbackRate > 0 ? frameOptions.playbackRate : 1
    video.muted = true
    video.volume = 0

    if (isPlaying.value)
      video.play().catch(() => {})
    else
      video.pause()

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null
    const targetSec = duration ? Math.min(frameOptions.targetSec, Math.max(duration - 0.03, 0)) : frameOptions.targetSec

    const current = video.currentTime
    const drift = Math.abs(current - targetSec)
    const driftThreshold = isPlaying.value ? 0.25 : 0.03
    if (Number.isFinite(current) && drift > driftThreshold) {
      try {
        video.currentTime = targetSec
      }
      catch {
        // ignore seek errors for not-yet-ready media
      }
      await waitForMediaEvent(video, 'seeked', 250).catch(() => {})
    }

    if (video.readyState < 2) {
      // Avoid blocking the render queue for too long.
      await waitForMediaEvent(video, 'canplay', 250).catch(() => {})
      if (video.readyState < 2)
        return
    }

    const ctx = canvas.getContext('2d')
    if (!ctx)
      return
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    videoFrameRevision++
    refreshCanvasTexture(texture)
    if (streamingAudioPrepared)
      opts.onVideoFrameRendered?.(video.currentSrc || video.src)
  }

  function loadImageTexture(url: string): Promise<Texture | undefined> {
    return new Promise((resolve) => {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => resolve(Texture.from(img))
      img.onerror = () => {
        console.error('[renderer] failed to load image', url)
        resolve(undefined)
      }
      img.src = url
    })
  }

  function refreshCanvasTexture(texture: Texture) {
    const source = texture.source
    if ('update' in source && typeof source.update === 'function') {
      source.update()
      return
    }

    if (typeof texture.update === 'function')
      texture.update()
  }

  function destroy() {
    resourceFiles.forEach(file => file.release?.())
    resourceFiles.clear()
    rendererDestroyed = true
    assetResolutionRevision += 1
    pause()
    renderGeneration += 1
    scope.stop()
    activeAssetHandles.forEach(handle => handle.release())
    activeAssetHandles = []
    lastVisualBoxes = []
    clearDisplays()
    layer.destroy({ children: true })
    displayCache.clear()
    displayLoading.clear()
    resourceWarmUp.clear()
    for (const objectUrl of mediaElementObjectUrls.values())
      URL.revokeObjectURL(objectUrl)
    mediaElementObjectUrls.clear()
    mediaElementObjectUrlLoading.clear()
    if (!opts.app)
      app.destroy()

    audioManager.destroy()
    canvasSceneExecutor.destroy()
    streamingMediaInputs.forEach(handle => handle.dispose())
    streamingMediaInputs.clear()
  }

  // A local asset cannot be passed directly to HTMLAudioElement. Resolve its
  // OPFS-backed blob URL before createRenderer returns, so the first play call
  // stays inside the user's click and is not rejected as delayed autoplay.
  await prepareMediaElementSources(validatedAudioProtocol.value)
  if (opts.streamRemoteMedia) {
    await audioManager.prepareStreamingAudio(currentTime.value)
    streamingAudioPrepared = true
  }

  if (opts.autoPlay)
    play()

  return {
    playbackStats: computed(() => playbackStats.value),
    app,
    layer,
    currentTime,
    duration,
    isPlaying,
    play,
    pause,
    setPlaybackRate,
    tick,
    seek,
    renderAt,
    refreshAssets,
    getVisualBoxes: () => lastVisualBoxes.slice(),
    destroy,
  }
}

function createRenderQueue(job: () => Promise<void> | void) {
  let queued = false
  let running = false
  let pending: Promise<void> | null = null
  let resolvePending: (() => void) | null = null

  const run = async () => {
    if (!pending) {
      pending = new Promise((resolve) => {
        resolvePending = resolve
      })
    }
    const done = pending
    if (running) {
      queued = true
      return done
    }
    running = true
    try {
      do {
        queued = false
        await job()
      } while (queued)
    }
    finally {
      running = false
      resolvePending?.()
      pending = null
      resolvePending = null
    }
    return done
  }

  return run
}
