<script setup lang="ts">
import type { IBlendMode, IChromaKey, IFillMode, IKeyframeProperty, IMask, IPalette, ISceneOverrideValue, ISceneParamSchemaItem, ISvgStickerMotionPreset, ITextBasic, ITransform, SegmentUnion } from '@video-editor/shared'
import type { DeepReadonly } from 'vue'
import type { EffectPreset, EffectPresetPreview, ScenePreset, SegmentUpdater } from './types'
import { computed, onBeforeUnmount } from 'vue'
import NumberField from './NumberField.vue'
import ChromaKeySection from './sections/ChromaKeySection.vue'
import EffectSection from './sections/EffectSection.vue'
import MaskSection from './sections/MaskSection.vue'
import PaletteSection from './sections/PaletteSection.vue'
import TextSection from './sections/TextSection.vue'
import TransformSection from './sections/TransformSection.vue'

defineOptions({ name: 'PropertyInspector' })

const props = defineProps<{
  segment: DeepReadonly<SegmentUnion> | null
  videoBasicInfo?: { width: number, height: number, fps: number }
  /** Playhead position; enables the add-keyframe row when inside the segment. */
  currentTimeMs?: number
  /** Selectable presets for filter segments, supplied by the host. */
  filterPresets?: EffectPreset[]
  /** Selectable presets for effect segments, supplied by the host. */
  effectPresets?: EffectPreset[]
  /** Selectable procedural `frame(t)` scene presets + schemas for `type: 'scene'` frames segments. */
  scenePresets?: ScenePreset[]
  previewPreset?: EffectPresetPreview
}>()

const emit = defineEmits<{
  (e: 'update:segment', updater: SegmentUpdater): void
  /**
   * A continuous edit began — a slider drag, a colour pick, typing in a field.
   * Every step of it emits `update:segment`, so a host that turns each one into
   * a protocol edit would otherwise land dozens of undo steps for one gesture.
   * Wrap everything between these two events in a single history transaction.
   */
  (e: 'interactionStart'): void
  (e: 'interactionEnd'): void
}>()

const segment = computed(() => props.segment)

const hasTransform = computed(() => {
  const type = segment.value?.segmentType
  return type === 'frames' || type === 'text' || type === 'sticker'
})

const hasOpacity = computed(() => {
  const type = segment.value?.segmentType
  return type === 'frames' || type === 'text' || type === 'sticker'
})

const hasBlendMode = computed(() => {
  const type = segment.value?.segmentType
  return type === 'frames' || type === 'sticker'
})

const isSvgSticker = computed(() => segment.value?.segmentType === 'sticker'
  && (segment.value as { format?: string, svg?: string }).format === 'svg')

const hasPalette = computed(() => {
  const type = segment.value?.segmentType
  return type === 'frames' || type === 'sticker'
})

// Mask and chroma key live on frames and sticker segments only.
const hasMasking = computed(() => {
  const type = segment.value?.segmentType
  return type === 'frames' || type === 'sticker'
})

const isVideo = computed(() => segment.value?.segmentType === 'frames'
  && (segment.value as DeepReadonly<SegmentUnion> & { type?: string }).type === 'video')

const isScene = computed(() => segment.value?.segmentType === 'frames'
  && (segment.value as DeepReadonly<SegmentUnion> & { type?: string }).type === 'scene')

const sceneIdValue = computed(() => (segment.value as { sceneId?: string } | null)?.sceneId ?? '')
const sceneOverridesValue = computed(() => (segment.value as { overrides?: DeepReadonly<Record<string, ISceneOverrideValue>> } | null)?.overrides)
const activeScenePreset = computed(() => props.scenePresets?.find(item => item.id === sceneIdValue.value))
const activeSceneSchemaEntries = computed<Array<[string, ISceneParamSchemaItem]>>(() => {
  const schema = activeScenePreset.value?.paramsSchema
  return schema ? Object.entries(schema) : []
})

// Template-friendly accessors (object-type casts inside templates break dts emit).
const opacityValue = computed(() => (segment.value as { opacity?: number } | null)?.opacity ?? 1)
const volumeValue = computed(() => (segment.value as { volume?: number } | null)?.volume ?? 1)
const playRateValue = computed(() => (segment.value as { playRate?: number } | null)?.playRate ?? 1)
const reversedValue = computed(() => (segment.value as { reversed?: boolean } | null)?.reversed === true)
const fillModeValue = computed(() => (segment.value as { fillMode?: IFillMode } | null)?.fillMode ?? 'contain')
const blendModeValue = computed(() => (segment.value as { blendMode?: IBlendMode } | null)?.blendMode ?? 'normal')
const svgMotionPresetValue = computed(() => (segment.value as { svgMotion?: { preset?: ISvgStickerMotionPreset } } | null)?.svgMotion?.preset ?? 'none')
const svgMotionSpeedValue = computed(() => (segment.value as { svgMotion?: { speed?: number } } | null)?.svgMotion?.speed ?? 1)
const effectParamsValue = computed(() => (segment.value as { params?: DeepReadonly<Record<string, number | readonly number[]>> } | null)?.params)
const transformValue = computed(() => (segment.value as { transform?: DeepReadonly<ITransform> } | null)?.transform)
const paletteValue = computed(() => (segment.value as { palette?: DeepReadonly<IPalette> } | null)?.palette)
const maskValue = computed(() => (segment.value as { mask?: DeepReadonly<IMask> } | null)?.mask)
const chromaKeyValue = computed(() => (segment.value as { chromaKey?: DeepReadonly<IChromaKey> } | null)?.chromaKey)

function formatMs(value: number) {
  return `${(value / 1000).toFixed(2)}s`
}

/**
 * Rather than threading start/end handlers through every field in every
 * section, the inspector watches the events its own subtree bubbles: an
 * interaction opens on the first `input` and closes once the value is committed
 * (`change`) or focus leaves the control. Controls that emit a single discrete
 * edit still pass through here — they just produce a transaction of one edit.
 *
 * The `input` listener runs in the capture phase on purpose: a field's own
 * handler emits `update:segment` synchronously, so a bubbling listener would
 * open the interaction *after* the gesture's first edit had already escaped it.
 */
let interactionOpen = false

function openInteraction() {
  if (interactionOpen)
    return
  interactionOpen = true
  emit('interactionStart')
}

function closeInteraction() {
  if (!interactionOpen)
    return
  interactionOpen = false
  emit('interactionEnd')
}

onBeforeUnmount(closeInteraction)

/**
 * Lets the host close an open interaction before it runs something that must
 * not land inside it — undo/redo, or switching the selected segment.
 */
defineExpose({ endInteraction: closeInteraction })

function update(updater: SegmentUpdater) {
  emit('update:segment', updater)
}

function setOpacity(value: number | undefined) {
  update((draft) => {
    if (draft.segmentType === 'frames' || draft.segmentType === 'text' || draft.segmentType === 'sticker')
      draft.opacity = value === undefined ? undefined : Math.max(0, Math.min(1, value))
  })
}

function setBlendMode(event: Event) {
  const value = (event.target as HTMLSelectElement).value as IBlendMode
  update((draft) => {
    if (draft.segmentType === 'frames' || draft.segmentType === 'sticker')
      draft.blendMode = value === 'normal' ? undefined : value
  })
}

function setSvgMotionPreset(event: Event) {
  const preset = (event.target as HTMLSelectElement).value as ISvgStickerMotionPreset
  update((draft) => {
    if (draft.segmentType === 'sticker') {
      draft.svgMotion = preset === 'none'
        ? { preset: 'none' }
        : { preset, speed: draft.svgMotion?.speed ?? 1, amplitude: draft.svgMotion?.amplitude ?? 1 }
    }
  })
}

function setSvgMotionSpeed(value: number | undefined) {
  update((draft) => {
    if (draft.segmentType === 'sticker' && draft.svgMotion)
      draft.svgMotion.speed = value === undefined ? 1 : Math.max(0.05, Math.min(10, value))
  })
}

function setEffectParam(key: string, value: number | undefined) {
  update((draft) => {
    if (draft.segmentType !== 'filter' && draft.segmentType !== 'effect')
      return
    if (value === undefined || !Number.isFinite(value))
      return
    if (!draft.params)
      draft.params = {}
    draft.params[key] = value
  })
}

function setTransform(transform: ITransform) {
  update((draft) => {
    if (draft.segmentType === 'frames' || draft.segmentType === 'text' || draft.segmentType === 'sticker')
      draft.transform = transform
  })
}

function setVolume(value: number | undefined) {
  update((draft) => {
    if (draft.segmentType === 'audio' || (draft.segmentType === 'frames' && draft.type === 'video'))
      draft.volume = value === undefined ? undefined : Math.max(0, Math.min(1, value))
  })
}

function setPlayRate(value: number | undefined) {
  update((draft) => {
    if (draft.segmentType === 'audio' || (draft.segmentType === 'frames' && (draft.type === 'video' || draft.type === 'scene')))
      draft.playRate = value === undefined ? undefined : Math.max(0.1, Math.min(100, value))
  })
}

function setScenePresetId(event: Event) {
  const nextId = (event.target as HTMLSelectElement).value
  const preset = props.scenePresets?.find(item => item.id === nextId)
  update((draft) => {
    if (draft.segmentType === 'frames' && draft.type === 'scene') {
      draft.sceneId = nextId
      draft.url = `scene://builtin/${nextId}`
      const nextOverrides: Record<string, ISceneOverrideValue> = {}
      if (preset?.paramsSchema) {
        for (const [k, item] of Object.entries(preset.paramsSchema))
          nextOverrides[k] = item.default
      }
      draft.overrides = nextOverrides
    }
  })
}

function readSceneOverrideNumber(key: string, fallback: number): number {
  const raw = sceneOverridesValue.value?.[key]
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback
}

function readSceneOverrideString(key: string, fallback: string): string {
  const raw = sceneOverridesValue.value?.[key]
  return typeof raw === 'string' ? raw : fallback
}

function setSceneOverride(key: string, value: ISceneOverrideValue | undefined) {
  update((draft) => {
    if (draft.segmentType !== 'frames' || draft.type !== 'scene')
      return
    if (value === undefined)
      return
    if (!draft.overrides)
      draft.overrides = {}
    draft.overrides[key] = value
  })
}

function resetSceneOverrides() {
  const schema = activeScenePreset.value?.paramsSchema
  update((draft) => {
    if (draft.segmentType !== 'frames' || draft.type !== 'scene')
      return
    if (!schema) {
      delete draft.overrides
      return
    }
    const defaults: Record<string, ISceneOverrideValue> = {}
    for (const [k, item] of Object.entries(schema))
      defaults[k] = item.default
    draft.overrides = defaults
  })
}

function setReversed(event: Event) {
  const checked = (event.target as HTMLInputElement).checked
  update((draft) => {
    if (draft.segmentType === 'audio' || (draft.segmentType === 'frames' && draft.type === 'video'))
      draft.reversed = checked ? true : undefined
  })
}

function setFillMode(event: Event) {
  const value = (event.target as HTMLSelectElement).value as IFillMode
  update((draft) => {
    if (draft.segmentType === 'frames' || draft.segmentType === 'sticker')
      draft.fillMode = value
  })
}

function setFade(key: 'fadeInDuration' | 'fadeOutDuration', value: number | undefined) {
  update((draft) => {
    if (draft.segmentType === 'audio')
      draft[key] = value === undefined ? undefined : Math.max(0, value)
  })
}

function setIntensity(value: number | undefined) {
  update((draft) => {
    if (draft.segmentType === 'filter')
      draft.intensity = value === undefined ? undefined : Math.max(0, Math.min(1, value))
  })
}

/** Writes both the id field and the display name, which the renderer falls back to. */
function setEffectPreset(preset: EffectPreset) {
  update((draft) => {
    if (draft.segmentType === 'filter') {
      draft.filterId = preset.id
      draft.name = preset.label
    }
    else if (draft.segmentType === 'effect') {
      draft.effectId = preset.id
      draft.name = preset.label
    }
  })
}

function setPalette(palette: IPalette | undefined) {
  update((draft) => {
    if (draft.segmentType === 'frames' || draft.segmentType === 'sticker') {
      if (palette)
        draft.palette = palette
      else
        delete draft.palette
    }
  })
}

function setMask(mask: IMask | undefined) {
  update((draft) => {
    if (draft.segmentType === 'frames' || draft.segmentType === 'sticker') {
      if (mask)
        draft.mask = mask
      else
        delete draft.mask
    }
  })
}

function setChromaKey(chromaKey: IChromaKey | undefined) {
  update((draft) => {
    if (draft.segmentType === 'frames' || draft.segmentType === 'sticker') {
      if (chromaKey)
        draft.chromaKey = chromaKey
      else
        delete draft.chromaKey
    }
  })
}

const keyframeProps = computed<Array<{ property: IKeyframeProperty, label: string }>>(() => {
  const seg = segment.value
  if (!seg)
    return []
  const list: Array<{ property: IKeyframeProperty, label: string }> = []
  if (seg.segmentType === 'frames' || seg.segmentType === 'text') {
    list.push({ property: 'opacity', label: '不透明度' })
  }
  if (seg.segmentType === 'frames' || seg.segmentType === 'text' || seg.segmentType === 'sticker') {
    list.push(
      { property: 'position.x', label: 'X' },
      { property: 'position.y', label: 'Y' },
      { property: 'scale', label: '缩放' },
      { property: 'rotation', label: '旋转' },
    )
  }
  if (seg.segmentType === 'audio' || (seg.segmentType === 'frames' && (seg as { type?: string }).type === 'video'))
    list.push({ property: 'volume', label: '音量' })
  if (seg.segmentType === 'filter')
    list.push({ property: 'intensity', label: '强度' })
  return list
})

const playheadInSegment = computed(() => {
  const seg = segment.value
  if (!seg || props.currentTimeMs === undefined)
    return false
  return props.currentTimeMs >= seg.startTime && props.currentTimeMs <= seg.endTime
})

function readCurrentPropertyValue(seg: DeepReadonly<SegmentUnion>, property: IKeyframeProperty): number {
  const transform = (seg as { transform?: DeepReadonly<ITransform> }).transform
  switch (property) {
    case 'opacity': return (seg as { opacity?: number }).opacity ?? 1
    case 'volume': return (seg as { volume?: number }).volume ?? 1
    case 'intensity': return (seg as { intensity?: number }).intensity ?? 1
    case 'position.x': return transform?.position[0] ?? 0
    case 'position.y': return transform?.position[1] ?? 0
    case 'scale': return transform?.scale[0] ?? 1
    case 'rotation': return transform?.rotation[2] ?? 0
  }
}

function addKeyframeAtPlayhead(property: IKeyframeProperty) {
  const seg = segment.value
  if (!seg || props.currentTimeMs === undefined)
    return
  const value = readCurrentPropertyValue(seg, property)
  const timeMs = Math.max(0, Math.round(props.currentTimeMs - seg.startTime))
  update((draft) => {
    const tracks = draft.keyframes ?? (draft.keyframes = [])
    let track = tracks.find(item => item.property === property)
    if (!track) {
      track = { property, frames: [] }
      tracks.push(track)
    }
    const existing = track.frames.find(frame => frame.timeMs === timeMs)
    if (existing)
      existing.value = value
    else
      track.frames.push({ timeMs, value })
    track.frames.sort((a, b) => a.timeMs - b.timeMs)
  })
}

function clearKeyframes() {
  update((draft) => {
    delete draft.keyframes
  })
}

function changeTextLine(index: number, patch: Partial<ITextBasic>) {
  update((draft) => {
    if (draft.segmentType !== 'text')
      return
    const line = draft.texts[index]
    if (!line)
      return
    Object.assign(line, patch)
    for (const key of Object.keys(patch) as Array<keyof ITextBasic>) {
      if (patch[key] === undefined)
        delete line[key]
    }
  })
}

function addTextLine() {
  update((draft) => {
    if (draft.segmentType === 'text')
      draft.texts.push({ content: '新文本' })
  })
}

function removeTextLine(index: number) {
  update((draft) => {
    if (draft.segmentType === 'text' && draft.texts.length > 1)
      draft.texts.splice(index, 1)
  })
}
</script>

<template>
  <aside
    class="property-inspector"
    @input.capture="openInteraction"
    @change="closeInteraction"
    @focusout="closeInteraction"
  >
    <div v-if="!segment" class="property-inspector__empty">
      选择一个片段以编辑属性
    </div>

    <template v-else>
      <div class="property-inspector__header">
        <span class="property-inspector__type">{{ segment.segmentType }}</span>
        <span class="property-inspector__time">
          {{ formatMs(segment.startTime) }} → {{ formatMs(segment.endTime) }}
        </span>
      </div>

      <div class="property-inspector__section">
        <NumberField
          v-if="hasOpacity"
          label="不透明度"
          :model-value="opacityValue"
          :min="0" :max="1" :step="0.01" slider
          @update:model-value="setOpacity"
        />

        <template v-if="isVideo || segment.segmentType === 'audio'">
          <NumberField
            label="音量"
            :model-value="volumeValue"
            :min="0" :max="1" :step="0.01" slider
            @update:model-value="setVolume"
          />
          <NumberField
            label="倍速"
            :model-value="playRateValue"
            :min="0.1" :max="4" :step="0.1" slider
            @update:model-value="setPlayRate"
          />
          <label class="property-inspector__row">
            <span class="property-inspector__label">倒放</span>
            <input
              class="property-inspector__checkbox"
              type="checkbox"
              :checked="reversedValue"
              @change="setReversed"
            >
          </label>
        </template>

        <NumberField
          v-if="isScene"
          label="镜头倍速"
          :model-value="playRateValue"
          :min="0.2" :max="4" :step="0.1" slider
          @update:model-value="setPlayRate"
        />

        <label v-if="hasBlendMode" class="property-inspector__row">
          <span class="property-inspector__label">混合模式</span>
          <select
            class="property-inspector__select"
            :value="blendModeValue"
            @change="setBlendMode"
          >
            <option value="normal">正常 (Normal)</option>
            <option value="screen">滤色 (Screen)</option>
            <option value="add">相加 (Add)</option>
            <option value="multiply">正片叠底 (Multiply)</option>
            <option value="overlay">叠加 (Overlay)</option>
            <option value="soft-light">柔光 (Soft Light)</option>
            <option value="hard-light">强光 (Hard Light)</option>
            <option value="color-dodge">颜色减淡 (Color Dodge)</option>
            <option value="color-burn">颜色加深 (Color Burn)</option>
            <option value="darken">变暗 (Darken)</option>
            <option value="lighten">变亮 (Lighten)</option>
            <option value="difference">差值 (Difference)</option>
            <option value="exclusion">排除 (Exclusion)</option>
          </select>
        </label>

        <template v-if="isSvgSticker">
          <label class="property-inspector__row">
            <span class="property-inspector__label">贴纸律动</span>
            <select
              class="property-inspector__select"
              :value="svgMotionPresetValue"
              @change="setSvgMotionPreset"
            >
              <option value="none">静止</option>
              <option value="pulse">心跳脉冲</option>
              <option value="bounce">活力弹跳</option>
              <option value="float">悬浮摇曳</option>
              <option value="wiggle">灵动摆动</option>
              <option value="spin">持续旋转</option>
              <option value="pop-in">弹簧入场</option>
            </select>
          </label>
          <NumberField
            v-if="svgMotionPresetValue !== 'none'"
            label="律动速度"
            :model-value="svgMotionSpeedValue"
            :min="0.2" :max="4" :step="0.1" slider
            @update:model-value="setSvgMotionSpeed"
          />
        </template>

        <label v-if="segment.segmentType === 'frames' || segment.segmentType === 'sticker'" class="property-inspector__row">
          <span class="property-inspector__label">填充</span>
          <select
            class="property-inspector__select"
            :value="fillModeValue"
            @change="setFillMode"
          >
            <option value="contain">contain</option>
            <option value="cover">cover</option>
            <option value="stretch">stretch</option>
            <option value="none">none</option>
          </select>
        </label>

        <template v-if="segment.segmentType === 'audio'">
          <NumberField
            label="淡入 (ms)"
            :model-value="segment.fadeInDuration"
            :min="0" :max="10000" :step="50"
            @update:model-value="value => setFade('fadeInDuration', value)"
          />
          <NumberField
            label="淡出 (ms)"
            :model-value="segment.fadeOutDuration"
            :min="0" :max="10000" :step="50"
            @update:model-value="value => setFade('fadeOutDuration', value)"
          />
        </template>
      </div>

      <div v-if="isScene" class="property-inspector__section">
        <div class="property-inspector__row">
          <span class="property-inspector__label">frame(t)</span>
          <select
            v-if="scenePresets?.length"
            class="property-inspector__select property-inspector__select--grow"
            :value="sceneIdValue"
            @change="setScenePresetId"
          >
            <option
              v-if="sceneIdValue && !activeScenePreset"
              :value="sceneIdValue"
              disabled
            >
              {{ sceneIdValue }} (定义缺失，请切换镜头)
            </option>
            <option
              v-for="preset in scenePresets"
              :key="preset.id"
              :value="preset.id"
            >
              {{ preset.label }} ({{ preset.runtime === 'shader' ? 'Shader' : 'Canvas2D' }})
            </option>
          </select>
          <span v-else class="property-inspector__hint">{{ sceneIdValue }}</span>
          <button
            v-if="activeSceneSchemaEntries.length"
            type="button"
            class="property-inspector__kf-clear"
            title="重置无损参数覆盖 (overrides)"
            @click="resetSceneOverrides"
          >
            重置
          </button>
        </div>

        <template v-for="[paramKey, schemaItem] in activeSceneSchemaEntries" :key="paramKey">
          <NumberField
            v-if="schemaItem.type === 'number'"
            :label="schemaItem.label"
            :model-value="readSceneOverrideNumber(paramKey, Number(schemaItem.default) || 0)"
            :min="schemaItem.min ?? 0"
            :max="schemaItem.max ?? 100"
            :step="schemaItem.step ?? 0.1"
            slider
            @update:model-value="val => setSceneOverride(paramKey, val)"
          />
          <label v-else-if="schemaItem.type === 'color'" class="property-inspector__row">
            <span class="property-inspector__label">{{ schemaItem.label }}</span>
            <input
              type="color"
              class="property-inspector__color"
              :value="readSceneOverrideString(paramKey, String(schemaItem.default || '#38bdf8'))"
              @input="e => setSceneOverride(paramKey, (e.target as HTMLInputElement).value)"
            >
            <span class="property-inspector__hint">{{ readSceneOverrideString(paramKey, String(schemaItem.default || '#38bdf8')) }}</span>
          </label>
          <label v-else class="property-inspector__row">
            <span class="property-inspector__label">{{ schemaItem.label }}</span>
            <input
              type="text"
              class="property-inspector__text-input"
              :value="readSceneOverrideString(paramKey, String(schemaItem.default ?? ''))"
              @input="e => setSceneOverride(paramKey, (e.target as HTMLInputElement).value)"
            >
          </label>
        </template>
      </div>

      <EffectSection
        v-if="segment.segmentType === 'filter'"
        class="property-inspector__section"
        kind="filter"
        :preset-id="segment.filterId"
        :name="segment.name"
        :intensity="segment.intensity ?? 1"
        :params="effectParamsValue"
        :presets="filterPresets"
        :preview="previewPreset"
        @change-preset="setEffectPreset"
        @change-intensity="setIntensity"
        @change-param="setEffectParam"
      />

      <EffectSection
        v-else-if="segment.segmentType === 'effect'"
        class="property-inspector__section"
        kind="effect"
        :preset-id="segment.effectId"
        :name="segment.name"
        :params="effectParamsValue"
        :presets="effectPresets"
        :preview="previewPreset"
        @change-preset="setEffectPreset"
        @change-param="setEffectParam"
      />

      <TextSection
        v-if="segment.segmentType === 'text'"
        class="property-inspector__section"
        :texts="segment.texts"
        @change-line="changeTextLine"
        @add-line="addTextLine"
        @remove-line="removeTextLine"
      />

      <TransformSection
        v-if="hasTransform"
        class="property-inspector__section"
        :transform="transformValue"
        @change="setTransform"
      />

      <PaletteSection
        v-if="hasPalette"
        class="property-inspector__section"
        :palette="paletteValue"
        @change="setPalette"
      />

      <ChromaKeySection
        v-if="hasMasking"
        class="property-inspector__section"
        :chroma-key="chromaKeyValue"
        @change="setChromaKey"
      />

      <MaskSection
        v-if="hasMasking"
        class="property-inspector__section"
        :mask="maskValue"
        @change="setMask"
      />

      <div v-if="keyframeProps.length && props.currentTimeMs !== undefined" class="property-inspector__section">
        <div class="property-inspector__row property-inspector__keyframes-header">
          <span class="property-inspector__label">关键帧</span>
          <span v-if="!playheadInSegment" class="property-inspector__hint">播放头不在片段内</span>
          <button
            v-if="segment.keyframes?.length"
            class="property-inspector__kf-clear"
            type="button"
            @click="clearKeyframes"
          >
            清空
          </button>
        </div>
        <div class="property-inspector__kf-buttons">
          <button
            v-for="item in keyframeProps"
            :key="item.property"
            class="property-inspector__kf-button"
            type="button"
            :disabled="!playheadInSegment"
            :title="`在播放头处为 ${item.label} 打关键帧`"
            @click="addKeyframeAtPlayhead(item.property)"
          >
            ◆ {{ item.label }}
          </button>
        </div>
      </div>
    </template>
  </aside>
</template>

<style scoped>
.property-inspector {
  --at-apply: flex flex-col gap-3 p-3 rounded-8px w-full;
  background: var(--ve-surface-card, #fff);
  box-shadow: inset 0 0 0 1px var(--ve-overlay-5, rgba(0, 0, 0, 0.05));
}

.property-inspector .property-inspector__empty {
  --at-apply: py-6 text-center text-[12px];
  color: var(--ve-content-tertiary, rgba(0, 0, 0, 0.35));
}

.property-inspector .property-inspector__header {
  --at-apply: flex items-center justify-between gap-2;
}

.property-inspector .property-inspector__type {
  --at-apply: px-2 py-1 rounded-full text-[11px] font-semibold uppercase;
  background: rgba(34, 34, 38, 0.08);
  color: var(--ve-content-primary, rgba(0, 0, 0, 0.9));
}

.property-inspector .property-inspector__time {
  --at-apply: text-[11px];
  color: var(--ve-content-secondary, rgba(0, 0, 0, 0.55));
}

.property-inspector .property-inspector__section {
  --at-apply: flex flex-col gap-1.5 pt-2;
  border-top: 1px solid var(--ve-overlay-5, rgba(0, 0, 0, 0.05));
}

.property-inspector .property-inspector__row {
  --at-apply: flex items-center gap-2 text-[12px];
  color: var(--ve-content-primary, rgba(0, 0, 0, 0.9));
}

.property-inspector .property-inspector__label {
  --at-apply: w-16 shrink-0 whitespace-nowrap;
}

.property-inspector .property-inspector__select {
  --at-apply: px-1.5 py-1 rounded-4px text-[12px];
  border: 1px solid var(--ve-overlay-12, rgba(0, 0, 0, 0.12));
  background: var(--ve-surface-elevated, #fff);
}

.property-inspector .property-inspector__checkbox {
  --at-apply: cursor-pointer;
  accent-color: #2563eb;
}

.property-inspector .property-inspector__hint {
  --at-apply: text-[11px];
  color: var(--ve-content-tertiary, rgba(0, 0, 0, 0.35));
}

.property-inspector .property-inspector__kf-buttons {
  --at-apply: flex items-center gap-1.5 flex-wrap;
}

.property-inspector .property-inspector__kf-button {
  --at-apply: px-2 py-1 rounded-4px text-[11px] cursor-pointer;
  border: 1px solid var(--ve-overlay-12, rgba(0, 0, 0, 0.12));
  background: var(--ve-surface-elevated, #fff);
  color: var(--ve-content-primary, rgba(0, 0, 0, 0.9));
}

.property-inspector .property-inspector__kf-button:disabled {
  --at-apply: cursor-not-allowed;
  opacity: 0.4;
}

.property-inspector .property-inspector__kf-clear {
  --at-apply: ml-auto px-2 py-0.5 rounded-4px text-[11px] cursor-pointer;
  border: 1px solid var(--ve-overlay-12, rgba(0, 0, 0, 0.12));
  background: var(--ve-surface-elevated, #fff);
  color: var(--ve-content-secondary, rgba(0, 0, 0, 0.55));
}

.property-inspector .property-inspector__select--grow {
  flex: 1;
  min-width: 0;
}

.property-inspector .property-inspector__text-input {
  flex: 1;
  min-width: 0;
  padding: 4px 6px;
  border-radius: 4px;
  font-size: 12px;
  border: 1px solid var(--ve-overlay-12, rgba(0, 0, 0, 0.12));
  background: var(--ve-surface-elevated, #fff);
  color: var(--ve-content-primary, rgba(0, 0, 0, 0.9));
}

.property-inspector .property-inspector__color {
  width: 28px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--ve-overlay-12, rgba(0, 0, 0, 0.12));
  border-radius: 4px;
  background: transparent;
  cursor: pointer;
}
</style>
