/**
 * NOTE: that without special explanation:
 * the time related value is in ms
 * the numerical value is normalized in range [0, 1] unless otherwise specified
 */

export interface IVideoProtocol {
  id: string
  version: `${number}.${number}.${number}`
  width: number
  height: number
  fps: number
  tracks: TrackUnion[]
  transitions?: ITransitionEdge[]
  shaders?: ICustomShaderDefinition[]
  extra?: ProtocolExtra | null
}

export type ITrack<T extends ITrackType> = {
  trackId: string
  trackType: T
  children: TrackTypeMapSegment[T][]
  /**
   * When true, the track's visual output is skipped (renderer draws nothing for
   * its segments). Purely a presentation flag: the segments stay in the protocol
   * and keep participating in timeline layout, duration and export.
   */
  hidden?: boolean
  /**
   * When true, the track's audio output is skipped (audio segments and the audio
   * of video segments stay silent). Purely a presentation flag: it never mutates
   * per-segment `volume`.
   */
  muted?: boolean
  extra?: TrackExtra<T> | null
} & (T extends 'frames' ? {
  isMain?: boolean
} : object)

export type ITrackType = keyof TrackTypeMapSegment

export interface TrackTypeMapSegment {
  frames: IFramesSegmentUnion
  text: TextSegment<'text'>
  sticker: StickerSegment<'sticker'>
  audio: AudioSegment<'audio'>
  effect: EffectSegment<'effect'>
  filter: FilterSegment<'filter'>
}
export type IFramesSegmentUnion = IVideoFramesSegment | IImageFramesSegment | I3DFramesSegment
export type ITextSegment = TextSegment<'text'>
export type IStickerSegment = StickerSegment<'sticker'>
export type IAudioSegment = AudioSegment<'audio'>
export type IEffectSegment = EffectSegment<'effect'>
export type IFilterSegment = FilterSegment<'filter'>

export type TrackTypeMapTrack = {
  [Key in ITrackType]: ITrack<Key>;
}

export type TrackUnion = TrackTypeMapTrack[ITrackType]
export type SegmentUnion = TrackTypeMapSegment[ITrackType]

// Allow consumers to attach typed custom data per segment type via module augmentation.
export interface SegmentExtraRegistry {}

export type SegmentExtra<T extends ITrackType> = T extends keyof SegmentExtraRegistry
  ? NonNullable<SegmentExtraRegistry[T]>
  : Record<string, never>

// Allow consumers to attach typed custom data per track type via module augmentation.
export interface TrackExtraRegistry {}

export type TrackExtra<T extends ITrackType> = T extends keyof TrackExtraRegistry
  ? NonNullable<TrackExtraRegistry[T]>
  : Record<string, never>

// Allow consumers to attach typed custom data to the root protocol via module augmentation.
export interface ProtocolExtraRegistry {}

export type ProtocolExtra = ProtocolExtraRegistry extends Record<string, never>
  ? Record<string, never>
  : NonNullable<ProtocolExtraRegistry>

interface IFramesSegment extends ISegment<'frames'> {
  type: 'image' | 'video' | '3D'
  url: string
  /** Stable library identity; `url` remains the last-known usable location. */
  assetId?: string
  transform?: ITransform
  opacity?: number // 0-1
  fillMode?: IFillMode
  animation?: IAnimation
  palette?: IPalette
  mask?: IMask
  chromaKey?: IChromaKey
  background?: `rgba(${number},${number},${number},${number})`
}

export interface IVideoFramesSegment extends IFramesSegment {
  type: 'video'
  fromTime?: number // from time in video where to start, default 0
  volume?: number // volume of the video, value between [0, 1], default 1
  playRate?: number // play rate of the video, value between [0.1, 100], default 1
  /**
   * Play the same source window [fromTime, fromTime + (endTime - startTime) * playRate]
   * backwards. `fromTime` still anchors the window start. Default false.
   */
  reversed?: boolean
}

export interface IImageFramesSegment extends IFramesSegment {
  type: 'image'
  format: 'img' | 'gif'
}

export interface I3DFramesSegment extends IFramesSegment {
  type: '3D'
}

interface TextSegment<T extends ITrackType> extends ISegment<T> {
  segmentType: T
  texts: ITextBasic[]
  transform?: ITransform
  opacity?: number // 0-1
  animation?: IAnimation
}

interface StickerSegment<T extends ITrackType> extends ISegment<T> {
  segmentType: T
  format: 'img' | 'gif'
  url: string
  /** Stable library identity; `url` remains the last-known usable location. */
  assetId?: string
  fillMode?: IFillMode
  animation?: IAnimation
  transform?: ITransform
  palette?: IPalette
  mask?: IMask
  chromaKey?: IChromaKey
}

interface AudioSegment<T extends ITrackType> extends ISegment<T> {
  segmentType: T
  url: string
  /** Stable library identity; `url` remains the last-known usable location. */
  assetId?: string
  fromTime?: number // from time in audio where to start, default 0
  volume?: number // volume of the audio, value between [0, 1], default 1
  fadeInDuration?: number // in ms, range [0, (endTime - startTime) / 2]
  fadeOutDuration?: number // in ms, range [0, (endTime - startTime) / 2]
  playRate?: number // play rate of the audio, value between [0.1, 100], default 1
  /**
   * Play the same source window [fromTime, fromTime + (endTime - startTime) * playRate]
   * backwards. `fromTime` still anchors the window start. Default false.
   */
  reversed?: boolean
}

interface EffectSegment<T extends ITrackType> extends ISegment<T> {
  segmentType: T
  effectId: string
  name: string
}

interface FilterSegment<T extends ITrackType> extends ISegment<T> {
  segmentType: T
  filterId: string
  name: string
  intensity?: number // 0-1
}

export interface ISegment<T extends ITrackType = ITrackType> {
  id: string
  startTime: number
  endTime: number
  segmentType: T
  url?: string
  /** Optional per-property animation curves; see docs/rfcs/0002-keyframe-curves.md. */
  keyframes?: IKeyframeTrack[]
  extra?: SegmentExtra<T> | null
}

export type IKeyframeProperty
  = 'opacity' | 'position.x' | 'position.y' | 'scale' | 'rotation'
    | 'volume' | 'intensity'

export type IKeyframeEasing
  = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut'
    | [number, number, number, number] // cubic-bezier control points

export interface IKeyframe {
  /** Timeline time relative to segment.startTime, in ms (not scaled by playRate). */
  timeMs: number
  value: number
  /** Easing toward the next keyframe. Defaults to 'linear'. */
  easing?: IKeyframeEasing
}

export interface IKeyframeTrack {
  property: IKeyframeProperty
  /** Sorted ascending by timeMs; at least one frame. */
  frames: IKeyframe[]
}

export interface ITransform {
  position: [number, number, number] // [x, y, z] value between [-1, 1], origin is the center of the canvas
  rotation: [number, number, number] // [x, y, z] value between [0, 360]
  scale: [number, number, number] // [x, y, z]
}

export type IFillMode = 'none' | 'contain' | 'cover' | 'stretch'

export interface IAnimation {
  id: string
  name: string
  duration: number // in ms
  type: 'in' | 'out' | 'combo'
  url?: string
}

export interface ITransition {
  id: string
  name: string
  duration: number // in ms
}

export interface ITransitionEdge extends ITransition {
  fromSegmentId: string
  toSegmentId: string
}

export type ICustomShaderKind = 'transition' | 'effect' | 'filter'

export type ICustomShaderUniformType = 'f32' | 'i32' | 'vec2<f32>' | 'vec3<f32>' | 'vec4<f32>'

export interface ICustomShaderUniform {
  type: ICustomShaderUniformType
  value: number | number[]
}

export interface ICustomShaderDefinition {
  id: string
  name: string
  kind: ICustomShaderKind
  /** GLSL ES 3.00 fragment shader source (`precision highp float; ... out vec4 finalColor;`). */
  fragment: string
  vertex?: string
  uniforms?: Record<string, ICustomShaderUniform>
  padding?: number
}

export interface IPalette {
  // colors
  temperature: number // 色温 [1000, 40000]，默认 6500
  hue: number // 色调 [-1, 1]，默认 0
  saturation: number // 饱和度 [-1, 1]，默认 0

  // lightness
  brightness: number // 亮度 [-1, 1]，默认 0
  contrast: number // 对比度 [-1, 1]，默认 0
  shine: number // 光泽度 [-1, 1]，默认 0
  highlight: number // 高光 [-1, 1]，默认 0
  shadow: number // 阴影 [-1, 1]，默认 0

  // effects
  sharpness: number // 锐度 [-1, 1]，默认 0
  vignette: number // 暗角 [0, 1]，默认 0
  fade: number // 褪色 [0, 1]，默认 0
  grain: number // 颗粒 [0, 1]，默认 0
}

/**
 * Shape mask applied to a visual segment. The mask lives in the segment's own
 * display box: `center` is normalized to [-1, 1] with the origin at the box
 * center (+x right, +y up), `size` is the box-relative full extent in [0, 1].
 */
export interface IMask {
  shape: 'rect' | 'ellipse'
  center: [number, number] // [x, y] in [-1, 1], default [0, 0]
  size: [number, number] // [width, height] in [0, 1], relative to the display box
  feather?: number // edge softness [0, 1], default 0
  rotation?: number // degrees [0, 360], default 0
  inverse?: boolean // keep the outside instead of the inside, default false
}

/** Chroma key (green/blue screen) removal for a visual segment. */
export interface IChromaKey {
  color: string // key color, `#rrggbb`
  similarity: number // chroma distance threshold [0, 1]
  smoothness?: number // soft edge width above the threshold [0, 1], default 0
  spillSuppress?: number // desaturation of leftover key spill [0, 1], default 0
}

export interface ITextBasic {
  content: string
  align?: 'left' | 'center' | 'right' | 'justify'
  dropShadow?: IDropShadow
  fontFamily?: string | string[]
  fontSize?: number
  fontWeight?: 'normal' | 'bold' | 'bolder' | 'lighter' | '100' | '200' | '300' | '400' | '500' | '600' | '700' | '800' | '900'
  fontStyle?: 'normal' | 'italic' | 'oblique'
  underline?: boolean
  fill?: string
  letterSpacing?: number
  leading?: number
  stroke?: IStroke
  background?: IBackground
}

export interface IDropShadow {
  color?: string
  opacity?: number // 0-1
  blur?: number // 0-100
  distance?: number
  angle?: number
}

export interface IBackground {
  color?: string
  opacity?: number // 0-1
}

export interface IStroke {
  color?: string
  width?: number
  opacity?: number // 0-1
}
