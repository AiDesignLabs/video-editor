<script setup lang="ts">
import type { FlowerTextPreset, SvgStickerPreset } from '@video-editor/renderer'
import type { IProceduralSceneDefinition, IProceduralSceneRuntime, ISceneOverrideValue, ISvgStickerMotionPreset, ITextBasic } from '@video-editor/shared'
import {
  applyFlowerTextPreset,
  buildProceduralSceneSegmentPayload,
  buildSvgStickerSegmentPayload,
  BUILT_IN_3D_LUT_FILTERS,
  BUILT_IN_FLOWER_TEXT_PRESETS,
  BUILT_IN_PROCEDURAL_SCENES,
  BUILT_IN_SVG_STICKER_PRESETS,
  compileFlowerTextToSvg,
  sanitizedSvgToDataUrl,
  sanitizeSvgMarkup,
  validateProceduralSceneDefinition,
} from '@video-editor/renderer'
import { computed, ref } from 'vue'

defineOptions({ name: 'AiCreativePanel' })

const emit = defineEmits<{
  (e: 'addFlowerText', text: ITextBasic, label: string): void
  (e: 'addSvgSticker', payload: { url: string, svg: string, motionPreset: ISvgStickerMotionPreset, label: string, scale: number }): void
  (e: 'addLutFilter', payload: { filterId: string, name: string }): void
  (e: 'addProceduralScene', payload: {
    sceneId: string
    url: string
    label: string
    overrides: Record<string, ISceneOverrideValue>
    customDefinition?: IProceduralSceneDefinition
  }): void
}>()

type StudioCategory = 'scenes' | 'flower' | 'stickers' | 'luts' | 'agent-scene' | 'agent-svg'
const activeCategory = ref<StudioCategory>('scenes')
const customTextInput = ref('')

// Pre-render flower text previews via our pure-SVG compiler into data URLs (zero XSS, no DOM injection)
const flowerCards = computed(() => BUILT_IN_FLOWER_TEXT_PRESETS.map((preset) => {
  const sample = applyFlowerTextPreset(preset, customTextInput.value)
  const compiled = compileFlowerTextToSvg([sample])
  return {
    preset,
    sample,
    previewUrl: sanitizedSvgToDataUrl(compiled.svg),
  }
}))

const stickerCards = computed(() => BUILT_IN_SVG_STICKER_PRESETS.map(preset => ({
  preset,
  previewUrl: sanitizedSvgToDataUrl(preset.svg),
})))

// Agent frame(t) Procedural Shot Sandbox (deterministic pure function of t)
const DEFAULT_CANVAS2D_SCENE_CODE = `function frame(ctx, state) {
  const { t, progress, width, height, params, random } = state;
  const title = String(params.title || 'CREATLY × AI FRAME(T)');
  const accent = String(params.accentColor || '#38bdf8');

  ctx.fillStyle = '#070b14';
  ctx.fillRect(0, 0, width, height);

  // Deterministic orbit rings driven purely by timestamp t
  for (let i = 0; i < 36; i++) {
    const baseAngle = random() * Math.PI * 2;
    const orbitR = (0.14 + random() * 0.32) * Math.min(width, height);
    const speed = 0.4 + random() * 0.9;
    const angle = baseAngle + t * speed;
    const x = width * 0.5 + Math.cos(angle) * orbitR * 1.45;
    const y = height * 0.5 + Math.sin(angle) * orbitR * 0.72;

    ctx.fillStyle = i % 2 === 0 ? accent : '#a855f7';
    ctx.globalAlpha = 0.35 + 0.55 * random();
    ctx.beginPath();
    ctx.arc(x, y, 2.5 + random() * 5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  const scale = 0.88 + 0.12 * Math.min(1, t / 0.45);
  ctx.save();
  ctx.translate(width * 0.5, height * 0.48);
  ctx.scale(scale, scale);
  ctx.font = '900 ' + Math.round(width * 0.052) + 'px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(title, 0, 0);
  ctx.restore();

  ctx.fillStyle = accent;
  ctx.fillRect(width * 0.3, height * 0.8, width * 0.4 * progress, 4);
}`

const DEFAULT_SHADER_SCENE_CODE = `precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;

uniform float uTime;
uniform vec2 uResolution;

void main(void) {
  vec2 uv = vTextureCoord - 0.5;
  uv.x *= uResolution.x / max(uResolution.y, 1.0);
  float d = length(uv);
  float rings = 0.5 + 0.5 * cos(d * 24.0 - uTime * 4.5);
  vec3 c1 = vec3(0.07, 0.11, 0.24);
  vec3 c2 = vec3(0.22, 0.74, 0.97);
  vec3 col = mix(c1, c2, rings * exp(-d * 1.4));
  finalColor = vec4(col, 1.0);
}`

const customSceneRuntime = ref<IProceduralSceneRuntime>('canvas2d')
const customSceneName = ref('Agent 直出 frame(t) 镜头')
const customSceneCode = ref(DEFAULT_CANVAS2D_SCENE_CODE)

function switchSceneRuntime(runtime: IProceduralSceneRuntime) {
  customSceneRuntime.value = runtime
  customSceneCode.value = runtime === 'canvas2d' ? DEFAULT_CANVAS2D_SCENE_CODE : DEFAULT_SHADER_SCENE_CODE
}

const sceneValidation = computed(() => validateProceduralSceneDefinition({
  id: 'agent-custom-scene',
  name: customSceneName.value || 'Agent Scene',
  runtime: customSceneRuntime.value,
  code: customSceneCode.value,
}))

function pickBuiltInScene(scene: IProceduralSceneDefinition) {
  const payload = buildProceduralSceneSegmentPayload(scene)
  emit('addProceduralScene', {
    sceneId: payload.sceneId,
    url: payload.url,
    label: scene.name,
    overrides: payload.overrides,
  })
}

function insertAgentScene() {
  if (!sceneValidation.value.valid)
    return
  const id = `agent-scene-${Date.now().toString(36)}`
  const label = customSceneName.value.trim() || 'Agent frame(t) 镜头'
  const definition: IProceduralSceneDefinition = {
    id,
    name: label,
    runtime: customSceneRuntime.value,
    code: customSceneCode.value,
    ...(customSceneRuntime.value === 'canvas2d'
      ? {
          paramsSchema: {
            title: { type: 'text', label: '主标题', default: 'CREATLY × AI FRAME(T)' },
            accentColor: { type: 'color', label: '主题高亮色', default: '#38bdf8' },
          },
        }
      : {}),
  }
  const payload = buildProceduralSceneSegmentPayload(definition)
  emit('addProceduralScene', {
    sceneId: definition.id,
    url: payload.url,
    label,
    overrides: payload.overrides,
    customDefinition: definition,
  })
}

// Agent / Nano Banana SVG Code Sandbox
const customSvgCode = ref(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 120" width="280" height="120">
  <defs>
    <linearGradient id="aiGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#6366f1"/>
      <stop offset="100%" stop-color="#ec4899"/>
    </linearGradient>
  </defs>
  <rect x="8" y="10" width="264" height="100" rx="26" fill="url(#aiGrad)" stroke="#ffffff" stroke-width="5"/>
  <text x="140" y="72" font-family="sans-serif" font-size="34" font-weight="900" text-anchor="middle" fill="#ffffff">AI SVG 贴纸 ✨</text>
</svg>`)
const customMotion = ref<ISvgStickerMotionPreset>('pulse')
const svgValidation = computed(() => sanitizeSvgMarkup(customSvgCode.value))
const customPreviewUrl = computed(() => (
  svgValidation.value.valid && svgValidation.value.sanitizedSvg
    ? sanitizedSvgToDataUrl(svgValidation.value.sanitizedSvg)
    : null
))

function pickFlower(preset: FlowerTextPreset) {
  const text = applyFlowerTextPreset(preset, customTextInput.value)
  emit('addFlowerText', text, preset.name)
}

function pickSticker(preset: SvgStickerPreset) {
  const payload = buildSvgStickerSegmentPayload(preset)
  emit('addSvgSticker', {
    url: payload.url,
    svg: payload.svg,
    motionPreset: payload.svgMotion.preset,
    label: preset.name,
    scale: payload.scale,
  })
}

function insertAgentSvg() {
  const check = svgValidation.value
  if (!check.valid || !check.sanitizedSvg)
    return
  emit('addSvgSticker', {
    url: sanitizedSvgToDataUrl(check.sanitizedSvg),
    svg: check.sanitizedSvg,
    motionPreset: customMotion.value,
    label: 'AI SVG 贴纸',
    scale: 0.42,
  })
}
</script>

<template>
  <div class="ai-studio">
    <aside class="ai-studio__nav">
      <button
        type="button"
        class="ai-studio__tab"
        :class="{ 'ai-studio__tab--active': activeCategory === 'scenes' }"
        @click="activeCategory = 'scenes'"
      >
        🎬 Frame 生成镜头 ({{ BUILT_IN_PROCEDURAL_SCENES.length }})
      </button>
      <button
        type="button"
        class="ai-studio__tab"
        :class="{ 'ai-studio__tab--active': activeCategory === 'flower' }"
        @click="activeCategory = 'flower'"
      >
        ✨ 花字种子库 ({{ BUILT_IN_FLOWER_TEXT_PRESETS.length }})
      </button>
      <button
        type="button"
        class="ai-studio__tab"
        :class="{ 'ai-studio__tab--active': activeCategory === 'stickers' }"
        @click="activeCategory = 'stickers'"
      >
        🎯 动态矢量贴纸 ({{ BUILT_IN_SVG_STICKER_PRESETS.length }})
      </button>
      <button
        type="button"
        class="ai-studio__tab"
        :class="{ 'ai-studio__tab--active': activeCategory === 'luts' }"
        @click="activeCategory = 'luts'"
      >
        🎞 电影 3D LUT ({{ BUILT_IN_3D_LUT_FILTERS.length }})
      </button>
      <button
        type="button"
        class="ai-studio__tab"
        :class="{ 'ai-studio__tab--active': activeCategory === 'agent-scene' }"
        @click="activeCategory = 'agent-scene'"
      >
        🧪 frame(t) 镜头沙箱
      </button>
      <button
        type="button"
        class="ai-studio__tab"
        :class="{ 'ai-studio__tab--active': activeCategory === 'agent-svg' }"
        @click="activeCategory = 'agent-svg'"
      >
        🤖 SVG 贴纸直出沙箱
      </button>
    </aside>

    <div class="ai-studio__content">
      <template v-if="activeCategory === 'scenes'">
        <p class="ai-studio__hint">
          确定性纯代码生成主画面（纯时间函数 <code>frame(t)</code> + Worker 离屏沙箱 / WebGL2 Shader + 右侧检查器无损 <code>overrides</code> 参数覆盖）：
        </p>
        <div class="ai-studio__grid">
          <button
            v-for="scene in BUILT_IN_PROCEDURAL_SCENES"
            :key="scene.id"
            type="button"
            class="ai-card"
            @click="pickBuiltInScene(scene)"
          >
            <div
              class="ai-card__preview"
              :class="scene.runtime === 'shader' ? 'ai-card__preview--shader-scene' : 'ai-card__preview--canvas-scene'"
            >
              <span class="ai-card__lut-badge">{{ scene.runtime === 'shader' ? 'GPU SHADER' : 'WORKER frame(t)' }}</span>
            </div>
            <span class="ai-card__title">{{ scene.name }}</span>
          </button>
        </div>
      </template>

      <template v-else-if="activeCategory === 'flower'">
        <div class="ai-studio__toolbar">
          <input
            v-model="customTextInput"
            class="ai-studio__input"
            type="text"
            placeholder="输入预览文案（留空使用预设文案），单击卡片直接上轨…"
          >
        </div>
        <div class="ai-studio__grid">
          <button
            v-for="card in flowerCards"
            :key="card.preset.id"
            type="button"
            class="ai-card"
            @click="pickFlower(card.preset)"
          >
            <div class="ai-card__preview ai-card__preview--checker">
              <img :src="card.previewUrl" :alt="card.preset.name">
            </div>
            <span class="ai-card__title">{{ card.preset.name }}</span>
          </button>
        </div>
      </template>

      <template v-else-if="activeCategory === 'stickers'">
        <div class="ai-studio__grid">
          <button
            v-for="card in stickerCards"
            :key="card.preset.id"
            type="button"
            class="ai-card"
            @click="pickSticker(card.preset)"
          >
            <div class="ai-card__preview ai-card__preview--checker">
              <img :src="card.previewUrl" :alt="card.preset.name">
            </div>
            <span class="ai-card__title">{{ card.preset.name }}</span>
            <span class="ai-card__badge">{{ card.preset.defaultMotion.preset }}</span>
          </button>
        </div>
      </template>

      <template v-else-if="activeCategory === 'luts'">
        <div class="ai-studio__grid">
          <button
            v-for="lut in BUILT_IN_3D_LUT_FILTERS"
            :key="lut.id"
            type="button"
            class="ai-card"
            @click="emit('addLutFilter', { filterId: lut.id, name: lut.label })"
          >
            <div class="ai-card__preview ai-card__preview--lut">
              <span class="ai-card__lut-badge">3D .CUBE</span>
            </div>
            <span class="ai-card__title">{{ lut.label }}</span>
          </button>
        </div>
      </template>

      <template v-else-if="activeCategory === 'agent-scene'">
        <div class="ai-sandbox ai-sandbox--full">
          <div class="ai-sandbox__editor">
            <div class="ai-sandbox__controls">
              <label class="ai-sandbox__field">
                <span>运行时</span>
                <select
                  class="ai-studio__select"
                  :value="customSceneRuntime"
                  @change="e => switchSceneRuntime((e.target as HTMLSelectElement).value as IProceduralSceneRuntime)"
                >
                  <option value="canvas2d">Worker OffscreenCanvas 2D — frame(ctx, state)</option>
                  <option value="shader">WebGL2 Fragment Shader — GLSL ES 3.00</option>
                </select>
              </label>
              <input
                v-model="customSceneName"
                class="ai-studio__input"
                type="text"
                placeholder="镜头名称"
              >
              <button
                type="button"
                class="tool"
                :disabled="!sceneValidation.valid"
                @click="insertAgentScene"
              >
                编译并插入主画面轨
              </button>
            </div>
            <textarea
              v-model="customSceneCode"
              class="ai-sandbox__textarea mono"
              rows="7"
              placeholder="编写纯时间函数 frame(ctx, state) 或 GLSL ES 3.00 片元着色器…"
            />
            <p v-if="sceneValidation.errors.length" class="ai-sandbox__warn">
              安全校验拦截：{{ sceneValidation.errors.join(' · ') }}
            </p>
            <p v-else class="ai-studio__hint">
              安全隔离已就绪：禁绝网络与 DOM 访问，内置确定性随机种子 <code>state.random()</code> 与 320ms 死循环熔断保护，支持实时拖动与 MP4 导出。
            </p>
          </div>
        </div>
      </template>

      <template v-else>
        <div class="ai-sandbox">
          <div class="ai-sandbox__editor">
            <textarea
              v-model="customSvgCode"
              class="ai-sandbox__textarea mono"
              rows="6"
              placeholder="粘贴 Agent / Gemini 生成的 <svg>...</svg> 代码（自动剥离 <script> / <foreignObject> / 外部 URL）"
            />
            <div class="ai-sandbox__controls">
              <label class="ai-sandbox__field">
                <span>动画律动</span>
                <select v-model="customMotion" class="ai-studio__select">
                  <option value="pulse">心跳脉冲</option>
                  <option value="bounce">活力弹跳</option>
                  <option value="float">悬浮摇曳</option>
                  <option value="wiggle">灵动摆动</option>
                  <option value="spin">持续旋转</option>
                  <option value="pop-in">弹簧入场</option>
                  <option value="none">静止</option>
                </select>
              </label>
              <button
                type="button"
                class="tool"
                :disabled="!svgValidation.valid"
                @click="insertAgentSvg"
              >
                安全清洗并插入轨道
              </button>
            </div>
            <p v-if="svgValidation.errors.length" class="ai-sandbox__warn">
              安全沙箱提示：{{ svgValidation.errors.join(' · ') }}
            </p>
          </div>
          <div class="ai-sandbox__preview ai-card__preview--checker">
            <img v-if="customPreviewUrl" :src="customPreviewUrl" alt="Sanitized SVG preview">
            <span v-else class="ai-sandbox__invalid">SVG 无效或被安全策略拦截</span>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.ai-studio {
  display: flex;
  gap: 16px;
  min-height: 0;
  height: 100%;
}

.ai-studio__nav {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 0 0 192px;
  padding-right: 12px;
  border-right: 1px solid var(--line);
  overflow-y: auto;
}

.ai-studio__tab {
  padding: 7px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel);
  color: var(--ink);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.ai-studio__tab--active {
  border-color: var(--accent);
  font-weight: 600;
}

.ai-studio__content {
  flex: 1;
  min-width: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ai-studio__hint {
  margin: 0;
  font-size: 12px;
  opacity: 0.78;
}

.ai-studio__toolbar {
  display: flex;
  gap: 8px;
}

.ai-studio__input,
.ai-studio__select {
  padding: 6px 10px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--panel);
  color: var(--ink);
  font-size: 12px;
}

.ai-studio__input {
  flex: 1;
}

.ai-studio__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(156px, 1fr));
  gap: 10px;
}

.ai-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel);
  color: var(--ink);
  cursor: pointer;
  text-align: left;
}

.ai-card:hover {
  border-color: var(--accent);
}

.ai-card__preview {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 74px;
  border-radius: 6px;
  overflow: hidden;
  padding: 4px;
}

.ai-card__preview--checker {
  background: repeating-conic-gradient(rgba(148, 163, 184, 0.16) 0% 25%, rgba(15, 23, 42, 0.45) 0% 50%) 50% / 14px 14px;
}

.ai-card__preview--lut {
  background: linear-gradient(135deg, #0f766e, #f59e0b 58%, #ec4899);
}

.ai-card__preview--canvas-scene {
  background: radial-gradient(circle at 30% 30%, #1d4ed8, #0f172a 68%, #020617);
}

.ai-card__preview--shader-scene {
  background: linear-gradient(135deg, #22d3ee 0%, #6366f1 48%, #ec4899 100%);
}

.ai-card__lut-badge {
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.58);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.03em;
}

.ai-card__preview img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}

.ai-card__title {
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ai-card__badge {
  position: absolute;
  top: 12px;
  right: 12px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.72);
  color: #e2e8f0;
  font-size: 10px;
}

.ai-sandbox {
  display: grid;
  grid-template-columns: 1fr 220px;
  gap: 12px;
  align-items: stretch;
}

.ai-sandbox--full {
  grid-template-columns: 1fr;
}

.ai-sandbox__editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ai-sandbox__textarea {
  width: 100%;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel);
  color: var(--ink);
  font-size: 12px;
  resize: vertical;
}

.ai-sandbox__controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.ai-sandbox__field {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.ai-sandbox__warn {
  margin: 0;
  font-size: 11px;
  color: #f59e0b;
}

.ai-sandbox__preview {
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 8px;
}

.ai-sandbox__invalid {
  font-size: 11px;
  opacity: 0.7;
  text-align: center;
}
</style>
