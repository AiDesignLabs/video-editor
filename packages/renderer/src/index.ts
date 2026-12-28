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

export { createRenderer } from './renderer-core'
export type { Renderer, RendererOptions } from './renderer-core'
export { createPresetPreview } from './timeline'
export type { PresetPreview, PresetPreviewDefinition, PresetPreviewKind, PresetPreviewOptions, PresetPreviewRenderOptions } from './timeline'
export { definitionLabelKey, resolveDefinitionLabel } from './timeline'

export { buildEffectFilters, listEffectDefinitions, listFilterDefinitions, listVisualEffectDefinitions, registerEffect, unregisterEffect } from './timeline'
export type { EffectDefinition, EffectDefinitionKind, ShaderEffectContext, VisualEffectParam } from './timeline'

export { buildTransitionFilters, listTransitionDefinitions, registerTransition, unregisterTransition, updateTransitionFilters } from './timeline'
export type { TransitionDefinition, TransitionRenderContext } from './timeline'

export {
  extractProtocolCustomShaders,
  MAX_CUSTOM_SHADER_SOURCE_LENGTH,
  normalizeCustomShaderFragment,
  resolveProtocolEffectDefinition,
  resolveProtocolTransitionDefinition,
  validateCustomShaderDefinition,
  verifyWebGl2FragmentShaderSource,
} from './timeline'
export type { CustomShaderValidationResult } from './timeline'
