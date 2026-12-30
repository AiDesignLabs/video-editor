export { resolveProtocolAssetUrls } from './asset-resolution'
export const RENDERER_API_VERSION = 2
export type { AssetResolutionContext, AssetUrlHandle, AssetUrlResolver } from './asset-resolution'
export { composeProtocol } from './compose'
export type {
  ComposeClipOptions,
  ComposePerformance,
  ComposeProtocolOptions,
  ComposeProtocolResult,
} from './compose'
export { createExportTask } from './export-task'

export type {
  ExportTask,
  ExportTaskOptions,
  ExportTaskResult,
  ExportTaskState,
  ExportTaskStatus,
} from './export-task'
export {
  compileFlowerTextToSvg,
  hasFlowerTextFeatures,
  renderFlowerTextToImageBitmap,
} from './flower-text'

export type { CompiledFlowerSvg } from './flower-text'
export {
  GIZMO_POSITION_MAX,
  GIZMO_POSITION_MIN,
  GIZMO_SCALE_MAX,
  GIZMO_SCALE_MIN,
  hitTestBoxes,
  isPointInBox,
  normalizeRotationDeg,
  positionFromCenter,
  scaleFromSize,
  snapRotationDeg,
  toBoxLocalPoint,
} from './gizmo-math'

export type { GizmoBox, VisualBox } from './gizmo-math'
export type { PlaybackStatistics } from './playback-statistics'
export {
  createCanvas2DSceneEntry,
  createShaderSceneEntry,
  getProceduralScene,
  listProceduralScenes,
  MAX_SCENE_CODE_LENGTH,
  registerProceduralScene,
  resolveSceneDefinition,
  resolveSceneParams,
  SandboxedCanvasSceneExecutor,
  SCENE_UNIFORM_GROUP,
  SCENE_WORKER_TIMEOUT_MS,
  unregisterProceduralScene,
  updateCanvas2DSceneEntry,
  updateShaderSceneEntry,
  validateProceduralSceneDefinition,
} from './procedural-scene'
export type {
  Canvas2DSceneEntry,
  ProceduralSceneRuntimeEntry,
  ProceduralSceneValidationResult,
  ShaderSceneEntry,
} from './procedural-scene'
export { createRenderer } from './renderer-core'
export type { Renderer, RendererOptions } from './renderer-core'
export {
  evaluateSvgStickerMotion,
  MAX_SAFE_SVG_BLUR_STD_DEVIATION,
  MAX_SAFE_SVG_DIMENSION,
  MAX_SAFE_SVG_LENGTH,
  MAX_SAFE_SVG_MORPHOLOGY_RADIUS,
  MAX_SAFE_SVG_NODES,
  rasterizeSafeSvgToBitmap,
  sanitizeCssColorValue,
  sanitizedSvgToDataUrl,
  sanitizeFontFamilyValue,
  sanitizeSvgMarkup,
} from './safe-svg'

export type { RenderedSvgBitmap, SafeSvgValidationResult, SvgMotionDelta } from './safe-svg'
export {
  applyFlowerTextPreset,
  buildProceduralSceneSegmentPayload,
  buildSvgStickerSegmentPayload,
  BUILT_IN_3D_LUT_FILTERS,
  BUILT_IN_FLOWER_TEXT_PRESETS,
  BUILT_IN_PROCEDURAL_SCENES,
  BUILT_IN_SVG_STICKER_PRESETS,
} from './seeds/ai-native-catalog'

export type { FlowerTextPreset, SvgStickerPreset } from './seeds/ai-native-catalog'
export { createPresetPreview } from './timeline'

export type { PresetPreview, PresetPreviewDefinition, PresetPreviewKind, PresetPreviewOptions, PresetPreviewRenderOptions } from './timeline'
export { definitionLabelKey, resolveDefinitionLabel } from './timeline'
export { buildEffectFilters, listEffectDefinitions, listFilterDefinitions, listVisualEffectDefinitions, registerEffect, unregisterEffect } from './timeline'
export type { EffectDefinition, EffectDefinitionKind, ShaderEffectContext, VisualEffectParam } from './timeline'
export { buildTransitionFilters, listTransitionDefinitions, registerTransition, unregisterTransition, updateTransitionFilters } from './timeline'
export type { TransitionDefinition, TransitionRenderContext } from './timeline'
export {
  createLutEffectDefinition,
  extractProtocolCustomShaders,
  generateProceduralCubeLut,
  LUT_3D_FRAGMENT,
  MAX_CUSTOM_SHADER_SOURCE_LENGTH,
  normalizeCustomShaderFragment,
  parseCubeLut,
  resolveProtocolEffectDefinition,
  resolveProtocolLutDefinition,
  resolveProtocolTransitionDefinition,
  validateCustomShaderDefinition,
  verifyWebGl2FragmentShaderSource,
} from './timeline'
export type { CustomShaderValidationResult, ParsedCubeLut } from './timeline'
