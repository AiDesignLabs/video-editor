import type { IProceduralSceneDefinition, ISceneOverrideValue, ISvgStickerMotion, ITextBasic } from '@video-editor/shared'
import type { EffectDefinition } from '../timeline/effect-registry'
import { registerProceduralScene, resolveSceneParams } from '../procedural-scene'
import { sanitizedSvgToDataUrl, sanitizeSvgMarkup } from '../safe-svg'
import { registerEffect } from '../timeline/effect-registry'
import { createLutEffectDefinition, generateProceduralCubeLut } from '../timeline/lut-filter'

// ============================================================================
// 1. Official 3D LUT Color Grading Seed Library (`.cube` standard)
// ============================================================================

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v))
}

function sCurve(x: number, strength = 1): number {
  const s = x * x * (3 - 2 * x)
  return clamp01(x + (s - x) * strength)
}

function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export const BUILT_IN_3D_LUT_FILTERS: EffectDefinition[] = [
  createLutEffectDefinition({
    id: 'lut-teal-orange',
    label: '电影青橙 LUT',
    labels: { 'zh-CN': '电影青橙 LUT', 'en-US': 'Teal & Orange LUT' },
    cube: generateProceduralCubeLut('Teal & Orange Cinema', 17, (r, g, b) => {
      const y = luma(r, g, b)
      const shadowWeight = (1 - y) * (1 - y)
      const highWeight = y * y
      const ro = sCurve(r, 0.45) + highWeight * 0.11 - shadowWeight * 0.07
      const go = sCurve(g, 0.35) + highWeight * 0.02 + shadowWeight * 0.02
      const bo = sCurve(b, 0.35) - highWeight * 0.09 + shadowWeight * 0.13
      return [ro, go, bo]
    }),
  }),
  createLutEffectDefinition({
    id: 'lut-kodak-warm',
    label: '复古柯达胶片 LUT',
    labels: { 'zh-CN': '复古柯达胶片 LUT', 'en-US': 'Kodak Warm Film LUT' },
    cube: generateProceduralCubeLut('Kodak 2383 Warm', 17, (r, g, b) => {
      // Lifted matte blacks + golden highlights + lush greens
      const lift = 0.035
      const rc = lift + sCurve(r, 0.5) * 0.95 + 0.035
      const gc = lift + sCurve(g, 0.42) * 0.93 + 0.015
      const bc = lift * 1.15 + sCurve(b, 0.3) * 0.86
      return [rc, gc, bc]
    }),
  }),
  createLutEffectDefinition({
    id: 'lut-fuji-velvia',
    label: '富士森系清透 LUT',
    labels: { 'zh-CN': '富士森系清透 LUT', 'en-US': 'Fuji Fresh Emerald LUT' },
    cube: generateProceduralCubeLut('Fuji Emerald Fresh', 17, (r, g, b) => {
      const y = luma(r, g, b)
      const sat = 1.22
      const rs = y + (r - y) * sat - 0.02
      const gs = y + (g - y) * sat + 0.025
      const bs = y + (b - y) * sat + 0.03
      return [sCurve(clamp01(rs), 0.32), sCurve(clamp01(gs), 0.35), sCurve(clamp01(bs), 0.28)]
    }),
  }),
  createLutEffectDefinition({
    id: 'lut-cyber-neon',
    label: '赛博霓虹紫青 LUT',
    labels: { 'zh-CN': '赛博霓虹紫青 LUT', 'en-US': 'Cyberpunk Neon LUT' },
    cube: generateProceduralCubeLut('Cyberpunk Magenta Cyan', 17, (r, g, b) => {
      const y = luma(r, g, b)
      const magentaPush = Math.max(0, r - g) * 0.25
      const cyanPush = Math.max(0, b - r) * 0.25
      const ro = sCurve(r, 0.55) + magentaPush + y * 0.04
      const go = sCurve(g * 0.92, 0.4) + cyanPush * 0.6
      const bo = sCurve(Math.min(1, b * 1.12 + 0.05), 0.45) + magentaPush * 0.5
      return [ro, go, bo]
    }),
  }),
  createLutEffectDefinition({
    id: 'lut-winter-crisp',
    label: '冬日冷冽去灰 LUT',
    labels: { 'zh-CN': '冬日冷冽去灰 LUT', 'en-US': 'Winter Crisp Dehaze LUT' },
    cube: generateProceduralCubeLut('Winter Crisp Dehaze', 17, (r, g, b) => {
      const ro = sCurve(clamp01((r - 0.04) * 1.06), 0.45) * 0.96
      const go = sCurve(clamp01((g - 0.03) * 1.07), 0.45) * 0.99
      const bo = sCurve(clamp01((b - 0.01) * 1.09), 0.4) * 1.04
      return [ro, go, bo]
    }),
  }),
  createLutEffectDefinition({
    id: 'lut-bleach-bypass',
    label: '银盐冷峻大片 LUT',
    labels: { 'zh-CN': '银盐冷峻大片 LUT', 'en-US': 'Silver Bleach Bypass LUT' },
    cube: generateProceduralCubeLut('Silver Bleach Bypass', 17, (r, g, b) => {
      const y = sCurve(luma(r, g, b), 0.75)
      return [
        r * 0.42 + y * 0.58,
        g * 0.42 + y * 0.58,
        b * 0.46 + y * 0.56,
      ]
    }),
  }),
  createLutEffectDefinition({
    id: 'lut-golden-hour',
    label: '落日流金暖阳 LUT',
    labels: { 'zh-CN': '落日流金暖阳 LUT', 'en-US': 'Golden Hour Sunset LUT' },
    cube: generateProceduralCubeLut('Golden Hour Sunset', 17, (r, g, b) => {
      const y = luma(r, g, b)
      return [
        sCurve(clamp01(r * 1.08 + 0.03), 0.35),
        sCurve(clamp01(g * 1.01 + y * 0.03), 0.32),
        sCurve(clamp01(b * 0.86 + (1 - y) * 0.04), 0.28),
      ]
    }),
  }),
  createLutEffectDefinition({
    id: 'lut-noir-contrast',
    label: '高反差黑白纪实 LUT',
    labels: { 'zh-CN': '高反差黑白纪实 LUT', 'en-US': 'Noir Documentary B&W LUT' },
    cube: generateProceduralCubeLut('Noir Contrast BW', 17, (r, g, b) => {
      const y = sCurve(clamp01(0.28 * r + 0.62 * g + 0.10 * b), 0.8)
      return [y, y * 0.995, y * 0.985]
    }),
  }),
]

for (const lutDef of BUILT_IN_3D_LUT_FILTERS)
  registerEffect(lutDef)

// ============================================================================
// 2. Official Flower Text (花字) Declarative Seed Presets
// ============================================================================

export interface FlowerTextPreset {
  id: string
  name: string
  category: 'variety' | 'vlog' | 'neon' | 'cinema' | 'badge'
  previewText: string
  style: Omit<ITextBasic, 'content'>
}

export const BUILT_IN_FLOWER_TEXT_PRESETS: readonly FlowerTextPreset[] = [
  {
    id: 'flower-variety-pop',
    name: '综艺爆款黄黑双描边',
    category: 'variety',
    previewText: '前方高能预警！',
    style: {
      flowerPresetId: 'flower-variety-pop',
      fontSize: 54,
      fontWeight: '900',
      align: 'center',
      fillGradient: {
        type: 'linear',
        angle: 90,
        stops: [
          { offset: 0, color: '#fff59d' },
          { offset: 0.5, color: '#ffd600' },
          { offset: 1, color: '#ff9100' },
        ],
      },
      strokes: [
        { color: '#111827', width: 8, opacity: 1 },
        { color: '#ffffff', width: 3, opacity: 1 },
      ],
      extrude: { offsetX: 4, offsetY: 5, color: '#000000' },
    },
  },
  {
    id: 'flower-cyber-neon',
    name: '赛博霓虹青粉发光',
    category: 'neon',
    previewText: 'CYBER 2077 觉醒',
    style: {
      flowerPresetId: 'flower-cyber-neon',
      fontSize: 52,
      fontWeight: '800',
      align: 'center',
      letterSpacing: 2,
      fillGradient: {
        type: 'linear',
        angle: 15,
        stops: [
          { offset: 0, color: '#00f5d4' },
          { offset: 0.55, color: '#ffffff' },
          { offset: 1, color: '#ff2a85' },
        ],
      },
      strokes: [
        { color: '#240046', width: 6, opacity: 1 },
      ],
      dropShadow: {
        color: '#ff2a85',
        opacity: 0.9,
        blur: 18,
        distance: 0,
        angle: 45,
      },
    },
  },
  {
    id: 'flower-candy-strawberry',
    name: '甜美草莓奶油字',
    category: 'variety',
    previewText: '今日份开心已送达',
    style: {
      flowerPresetId: 'flower-candy-strawberry',
      fontSize: 48,
      fontWeight: '800',
      align: 'center',
      fillGradient: {
        type: 'linear',
        angle: 90,
        stops: [
          { offset: 0, color: '#ff9ebb' },
          { offset: 1, color: '#ff477e' },
        ],
      },
      strokes: [
        { color: '#ff477e', width: 8, opacity: 1 },
        { color: '#fff8fb', width: 4.5, opacity: 1 },
      ],
      dropShadow: {
        color: 'rgba(255,71,126,0.45)',
        opacity: 0.65,
        blur: 10,
        distance: 4,
        angle: 90,
      },
    },
  },
  {
    id: 'flower-badge-breaking',
    name: '红底圆角爆点胶囊',
    category: 'badge',
    previewText: '核心重点必看',
    style: {
      flowerPresetId: 'flower-badge-breaking',
      fontSize: 42,
      fontWeight: '800',
      align: 'center',
      fill: '#ffffff',
      strokes: [
        { color: '#7f1d1d', width: 2.5, opacity: 1 },
      ],
      background: {
        color: '#ef4444',
        opacity: 0.95,
        paddingX: 26,
        paddingY: 12,
        cornerRadius: 24,
        borderColor: '#fde047',
        borderWidth: 4,
      },
      dropShadow: {
        color: 'rgba(0,0,0,0.45)',
        opacity: 0.7,
        blur: 12,
        distance: 5,
        angle: 90,
      },
    },
  },
  {
    id: 'flower-vlog-glass',
    name: '极简半透黑标字幕',
    category: 'vlog',
    previewText: '一个人去海边看日落',
    style: {
      flowerPresetId: 'flower-vlog-glass',
      fontSize: 38,
      fontWeight: '600',
      align: 'center',
      letterSpacing: 1.5,
      fill: '#f8fafc',
      background: {
        color: 'rgba(15,23,42,0.78)',
        opacity: 0.85,
        paddingX: 22,
        paddingY: 10,
        cornerRadius: 14,
        borderColor: 'rgba(255,255,255,0.28)',
        borderWidth: 1.5,
      },
    },
  },
  {
    id: 'flower-gold-luxury',
    name: '黑金质感尊享标题',
    category: 'cinema',
    previewText: '年度巨献 · 巅峰时刻',
    style: {
      flowerPresetId: 'flower-gold-luxury',
      fontSize: 50,
      fontWeight: '800',
      align: 'center',
      letterSpacing: 3,
      fillGradient: {
        type: 'linear',
        angle: 90,
        stops: [
          { offset: 0, color: '#fffbeb' },
          { offset: 0.45, color: '#f59e0b' },
          { offset: 0.8, color: '#b45309' },
          { offset: 1, color: '#fde68a' },
        ],
      },
      strokes: [
        { color: '#1c1917', width: 6, opacity: 1 },
      ],
      dropShadow: {
        color: '#000000',
        opacity: 0.85,
        blur: 14,
        distance: 5,
        angle: 90,
      },
    },
  },
  {
    id: 'flower-comic-punch',
    name: '美漫波普立体撞色',
    category: 'variety',
    previewText: 'BOOM! 绝杀时刻',
    style: {
      flowerPresetId: 'flower-comic-punch',
      fontSize: 56,
      fontWeight: '900',
      fontStyle: 'italic',
      align: 'center',
      fill: '#38bdf8',
      strokes: [
        { color: '#0f172a', width: 8, opacity: 1 },
        { color: '#facc15', width: 3.5, opacity: 1 },
      ],
      extrude: { offsetX: 6, offsetY: 6, color: '#ef4444' },
    },
  },
  {
    id: 'flower-cinema-bilingual',
    name: '电影感暖黄黑边对白',
    category: 'cinema',
    previewText: '有些风景，只有出发才看得到',
    style: {
      flowerPresetId: 'flower-cinema-bilingual',
      fontSize: 38,
      fontWeight: '700',
      align: 'center',
      letterSpacing: 1,
      fill: '#fef08a',
      strokes: [
        { color: '#000000', width: 3.5, opacity: 0.95 },
      ],
      dropShadow: {
        color: '#000000',
        opacity: 0.7,
        blur: 6,
        distance: 2,
        angle: 90,
      },
    },
  },
]

export function applyFlowerTextPreset(preset: FlowerTextPreset, customContent?: string): ITextBasic {
  return JSON.parse(JSON.stringify({
    content: customContent?.trim() ? customContent : preset.previewText,
    ...preset.style,
  })) as ITextBasic
}

// ============================================================================
// 3. Official Parametric Vector SVG Sticker Seed Library
// ============================================================================

export interface SvgStickerPreset {
  id: string
  name: string
  category: 'social' | 'pointer' | 'badge' | 'mood' | 'frame'
  svg: string
  defaultMotion: ISvgStickerMotion
  defaultScale?: number
}

const RAW_SVG_STICKER_PRESETS: SvgStickerPreset[] = [
  {
    id: 'svg-sticker-like-burst',
    name: '双击点赞爱心爆闪',
    category: 'social',
    defaultMotion: { preset: 'pulse', speed: 1.4, amplitude: 1 },
    defaultScale: 0.35,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240">
      <defs>
        <linearGradient id="heartG" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#ff5e8e"/>
          <stop offset="100%" stop-color="#ff1744"/>
        </linearGradient>
      </defs>
      <circle cx="120" cy="120" r="102" fill="none" stroke="#ffd1dc" stroke-width="5" stroke-dasharray="14 14"/>
      <path d="M120 194 C120 194 46 146 46 92 C46 65 67 46 92 46 C107 46 116 54 120 63 C124 54 133 46 148 46 C173 46 194 65 194 92 C194 146 120 194 120 194 Z" fill="url(#heartG)" stroke="#ffffff" stroke-width="8" stroke-linejoin="round"/>
      <circle cx="88" cy="82" r="9" fill="#ffffff" fill-opacity="0.55"/>
    </svg>`,
  },
  {
    id: 'svg-sticker-neon-arrow',
    name: '霓虹指示大箭头',
    category: 'pointer',
    defaultMotion: { preset: 'bounce', speed: 1.8, amplitude: 0.9 },
    defaultScale: 0.36,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 260 180" width="260" height="180">
      <defs>
        <linearGradient id="arrG" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#00f5d4"/>
          <stop offset="100%" stop-color="#3b82f6"/>
        </linearGradient>
      </defs>
      <path d="M24 66 H144 V28 L236 90 L144 152 V114 H24 Z" fill="url(#arrG)" stroke="#0f172a" stroke-width="10" stroke-linejoin="round"/>
      <path d="M32 74 H152 V44 L220 90" fill="none" stroke="#ffffff" stroke-width="5" stroke-linecap="round" stroke-opacity="0.7"/>
    </svg>`,
  },
  {
    id: 'svg-sticker-hot-explosion',
    name: 'BOOM 漫画爆炸贴',
    category: 'badge',
    defaultMotion: { preset: 'pop-in', speed: 1.2, amplitude: 1.15 },
    defaultScale: 0.42,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 220" width="280" height="220">
      <polygon points="140,10 169,52 222,26 210,78 268,94 226,132 256,180 198,176 184,214 140,182 96,214 82,176 24,180 54,132 12,94 70,78 58,26 111,52" fill="#facc15" stroke="#111827" stroke-width="9" stroke-linejoin="round"/>
      <polygon points="140,28 164,62 208,42 198,84 244,98 208,128 232,166 186,162 174,194 140,168 106,194 94,162 48,166 72,128 36,98 82,84 72,42 116,62" fill="#ef4444"/>
      <text x="140" y="126" font-family="sans-serif" font-size="48" font-weight="900" text-anchor="middle" fill="#ffffff" stroke="#111827" stroke-width="8" paint-order="stroke">HOT!</text>
    </svg>`,
  },
  {
    id: 'svg-sticker-rec-frame',
    name: 'REC 相机取景框',
    category: 'frame',
    defaultMotion: { preset: 'pulse', speed: 0.8, amplitude: 0.25 },
    defaultScale: 0.85,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240" width="400" height="240">
      <path d="M20 64 V20 H64 M336 20 H380 V64 M380 176 V220 H336 M64 220 H20 V176" fill="none" stroke="#ffffff" stroke-width="6" stroke-linecap="round"/>
      <circle cx="52" cy="48" r="10" fill="#ef4444"/>
      <text x="74" y="56" font-family="monospace" font-size="24" font-weight="700" fill="#ffffff">REC</text>
      <line x1="186" y1="120" x2="214" y2="120" stroke="#ffffff" stroke-width="2" stroke-opacity="0.7"/>
      <line x1="200" y1="106" x2="200" y2="134" stroke="#ffffff" stroke-width="2" stroke-opacity="0.7"/>
    </svg>`,
  },
  {
    id: 'svg-sticker-sparkle-stars',
    name: 'Bling 闪耀星芒组',
    category: 'mood',
    defaultMotion: { preset: 'wiggle', speed: 1.1, amplitude: 0.9 },
    defaultScale: 0.34,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240">
      <path d="M120 20 Q126 104 210 110 Q126 116 120 200 Q114 116 30 110 Q114 104 120 20 Z" fill="#fef08a" stroke="#f59e0b" stroke-width="6" stroke-linejoin="round"/>
      <path d="M190 36 Q193 66 222 69 Q193 72 190 102 Q187 72 158 69 Q187 66 190 36 Z" fill="#ffffff" stroke="#38bdf8" stroke-width="4"/>
      <path d="M56 154 Q58 176 80 178 Q58 180 56 202 Q54 180 32 178 Q54 176 56 154 Z" fill="#fbcfe8" stroke="#ec4899" stroke-width="4"/>
    </svg>`,
  },
  {
    id: 'svg-sticker-subscribe-pill',
    name: '关注订阅小铃铛胶囊',
    category: 'social',
    defaultMotion: { preset: 'float', speed: 1.0, amplitude: 0.8 },
    defaultScale: 0.4,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 110" width="320" height="110">
      <rect x="10" y="12" width="300" height="86" rx="43" fill="#ff2a5f" stroke="#ffffff" stroke-width="6"/>
      <circle cx="60" cy="55" r="26" fill="#ffffff"/>
      <path d="M60 39 L65 51 L78 52 L68 60 L71 73 L60 66 L49 73 L52 60 L42 52 L55 51 Z" fill="#f59e0b"/>
      <text x="184" y="67" font-family="sans-serif" font-size="34" font-weight="800" text-anchor="middle" fill="#ffffff">点个关注 +</text>
    </svg>`,
  },
  {
    id: 'svg-sticker-focus-circle',
    name: '手绘红圈重点标记',
    category: 'pointer',
    defaultMotion: { preset: 'wiggle', speed: 0.9, amplitude: 0.6 },
    defaultScale: 0.38,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 200" width="240" height="200">
      <path d="M36 98 C34 44 96 22 152 30 C208 38 222 86 204 134 C186 178 106 184 58 158 C24 138 22 86 58 60" fill="none" stroke="#ef4444" stroke-width="11" stroke-linecap="round"/>
    </svg>`,
  },
  {
    id: 'svg-sticker-spin-sunburst',
    name: '旋转活力太阳徽章',
    category: 'mood',
    defaultMotion: { preset: 'spin', speed: 0.25, amplitude: 1 },
    defaultScale: 0.35,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240">
      <polygon points="120,12 142,46 182,32 184,74 224,86 204,122 224,158 184,170 182,212 142,198 120,232 98,198 58,212 56,170 16,158 36,122 16,86 56,74 58,32 98,46" fill="#fb923c" stroke="#fff7ed" stroke-width="6" stroke-linejoin="round"/>
      <circle cx="120" cy="122" r="52" fill="#fde047" stroke="#ea580c" stroke-width="6"/>
    </svg>`,
  },
]

export const BUILT_IN_SVG_STICKER_PRESETS: readonly SvgStickerPreset[] = RAW_SVG_STICKER_PRESETS.map((preset) => {
  const checked = sanitizeSvgMarkup(preset.svg)
  return {
    ...preset,
    svg: checked.sanitizedSvg ?? preset.svg,
  }
})

export function buildSvgStickerSegmentPayload(preset: SvgStickerPreset): {
  format: 'svg'
  url: string
  svg: string
  svgMotion: ISvgStickerMotion
  scale: number
} {
  return {
    format: 'svg',
    url: sanitizedSvgToDataUrl(preset.svg),
    svg: preset.svg,
    svgMotion: { ...preset.defaultMotion },
    scale: preset.defaultScale ?? 0.4,
  }
}

// ============================================================================
// 4. Official Procedural `frame(t)` Shot Presets (Deterministic Code-as-Shot)
//    3 GPU GLSL ES 3.00 Shots + 3 Sandboxed Worker OffscreenCanvas 2D Shots
// ============================================================================

export const BUILT_IN_PROCEDURAL_SCENES: readonly IProceduralSceneDefinition[] = [
  {
    id: 'scene-kinetic-title',
    name: '逐字弹性动态片头卡',
    runtime: 'canvas2d',
    paramsSchema: {
      title: { type: 'text', label: '主标题', default: 'AI-NATIVE STUDIO' },
      subtitle: { type: 'text', label: '副标题', default: 'Pure frame(t) Procedural Motion Shot' },
      accentColor: { type: 'color', label: '主题高亮色', default: '#38bdf8' },
      bgColor: { type: 'color', label: '背景底色', default: '#090d16' },
    },
    code: `function frame(ctx, state) {
  const { t, duration, progress, width, height, params } = state;
  const title = String(params.title || 'AI-NATIVE STUDIO');
  const subtitle = String(params.subtitle || '');
  const accent = String(params.accentColor || '#38bdf8');
  const bg = String(params.bgColor || '#090d16');

  // Deep radial backdrop
  const grad = ctx.createRadialGradient(width * 0.5, height * 0.42, width * 0.05, width * 0.5, height * 0.5, width * 0.75);
  grad.addColorStop(0, '#172554');
  grad.addColorStop(0.55, bg);
  grad.addColorStop(1, '#030712');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Subtle animated grid lines
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.09)';
  ctx.lineWidth = 1;
  const cell = Math.max(32, Math.round(width / 20));
  const shift = (t * 28) % cell;
  for (let x = -cell + shift; x < width + cell; x += cell) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = -cell + shift * 0.5; y < height + cell; y += cell) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  // Glowing ambient orb
  ctx.save();
  ctx.globalAlpha = 0.22;
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(width * (0.5 + Math.sin(t * 1.3) * 0.08), height * 0.44, Math.min(width, height) * 0.24, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Per-character staggered spring entrance
  const chars = Array.from(title);
  const fontSize = Math.max(24, Math.round(Math.min(width * 0.068, height * 0.13)));
  ctx.font = '900 ' + fontSize + 'px system-ui, -apple-system, sans-serif';
  ctx.textBaseline = 'middle';
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const tracking = fontSize * 0.06;
  const totalW = widths.reduce((a, b) => a + b, 0) + Math.max(0, chars.length - 1) * tracking;
  let cursorX = (width - totalW) * 0.5;
  const centerY = height * 0.45;

  for (let i = 0; i < chars.length; i++) {
    const delay = i * 0.045;
    const u = Math.max(0, Math.min(1, (t - delay) / 0.52));
    const spring = u === 0 ? 0 : 1 - Math.exp(-6.5 * u) * Math.cos(11 * u);
    const yOffset = (1 - spring) * fontSize * 0.85;
    const rot = (1 - spring) * -0.22;
    const charW = widths[i];

    ctx.save();
    ctx.translate(cursorX + charW * 0.5, centerY + yOffset);
    ctx.rotate(rot);
    ctx.scale(0.5 + 0.5 * spring, 0.5 + 0.5 * spring);
    ctx.globalAlpha = Math.min(1, u * 2.2);
    ctx.fillStyle = '#0f172a';
    ctx.fillText(chars[i], -charW * 0.5 + 3, 4);
    ctx.fillStyle = i % 5 === 0 ? accent : '#f8fafc';
    ctx.fillText(chars[i], -charW * 0.5, 0);
    ctx.restore();

    cursorX += charW + tracking;
  }

  // Subtitle pill + deterministic progress indicator
  if (subtitle) {
    const subProgress = Math.max(0, Math.min(1, (t - 0.35) / 0.45));
    const ease = 1 - Math.pow(1 - subProgress, 3);
    const subSize = Math.max(13, Math.round(fontSize * 0.32));
    ctx.save();
    ctx.globalAlpha = ease;
    ctx.font = '600 ' + subSize + 'px system-ui, -apple-system, sans-serif';
    const subW = ctx.measureText(subtitle).width;
    const pillW = subW + subSize * 2.2;
    const pillH = subSize * 2.0;
    const pillX = (width - pillW) * 0.5;
    const pillY = centerY + fontSize * 0.78 + (1 - ease) * 16;

    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, pillH * 0.5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#e2e8f0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(subtitle, width * 0.5, pillY + pillH * 0.52);
    ctx.restore();
  }

  // Bottom progress bar
  const barW = width * 0.36;
  const barX = (width - barW) * 0.5;
  const barY = height * 0.84;
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.fillRect(barX, barY, barW, 4);
  ctx.fillStyle = accent;
  ctx.fillRect(barX, barY, barW * progress, 4);
}`,
  },
  {
    id: 'scene-particle-snow',
    name: '确定性流光粒子星尘',
    runtime: 'canvas2d',
    paramsSchema: {
      headline: { type: 'text', label: '中心文案', default: 'DETERMINISTIC SPARKS' },
      count: { type: 'number', label: '粒子数量', default: 140, min: 20, max: 400, step: 10 },
      speed: { type: 'number', label: '漂移速度', default: 1.0, min: 0.2, max: 3.0, step: 0.1 },
      particleColor: { type: 'color', label: '粒子主色', default: '#fbbf24' },
    },
    code: `function frame(ctx, state) {
  const { t, width, height, params, random } = state;
  const count = Math.max(10, Math.min(500, Number(params.count) || 140));
  const speed = Number(params.speed) || 1.0;
  const color = String(params.particleColor || '#fbbf24');
  const headline = String(params.headline || '');

  const bg = ctx.createLinearGradient(0, 0, 0, height);
  bg.addColorStop(0, '#090514');
  bg.addColorStop(0.5, '#190d2e');
  bg.addColorStop(1, '#050814');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Every particle's initial seed comes from deterministic random(), and position is pure f(t).
  for (let i = 0; i < count; i++) {
    const rx = random();
    const ry = random();
    const radius = (1.5 + random() * 5.5) * (width / 960);
    const vy = (28 + random() * 78) * speed;
    const swayAmp = 12 + random() * 34;
    const swayFreq = 0.8 + random() * 1.8;
    const phase = random() * Math.PI * 2;
    const alpha = 0.25 + random() * 0.72;

    const rawY = ry * height - t * vy;
    const y = ((rawY % height) + height) % height;
    const x = ((rx * width + Math.sin(t * swayFreq + phase) * swayAmp) % width + width) % width;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = i % 3 === 0 ? '#ffffff' : color;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(1.2, radius), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  if (headline) {
    const fontSize = Math.max(20, Math.round(width * 0.048));
    ctx.save();
    ctx.font = '800 ' + fontSize + 'px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillText(headline, width * 0.5 + 2, height * 0.5 + 3);
    ctx.fillStyle = '#fef3c7';
    ctx.fillText(headline, width * 0.5, height * 0.5);
    ctx.restore();
  }
}`,
  },
  {
    id: 'scene-data-bar-race',
    name: '动态数据增长信息图',
    runtime: 'canvas2d',
    paramsSchema: {
      headline: { type: 'text', label: '图表标题', default: 'AIGC 渲染效率提升对比' },
      metricLabel: { type: 'text', label: '核心指标', default: 'FPS / 实时生成吞吐' },
      targetValue: { type: 'number', label: '目标数值', default: 240, min: 10, max: 9999, step: 10 },
      accentColor: { type: 'color', label: '柱状图主色', default: '#22c55e' },
    },
    code: `function frame(ctx, state) {
  const { t, width, height, params } = state;
  const headline = String(params.headline || 'AIGC 渲染效率提升对比');
  const metricLabel = String(params.metricLabel || 'FPS');
  const target = Number(params.targetValue) || 240;
  const accent = String(params.accentColor || '#22c55e');

  ctx.fillStyle = '#0b1120';
  ctx.fillRect(0, 0, width, height);

  const padX = width * 0.1;
  const topY = height * 0.16;
  const ease = 1 - Math.pow(1 - Math.min(1, t / 1.4), 3);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '800 ' + Math.max(18, Math.round(width * 0.036)) + 'px system-ui, sans-serif';
  ctx.textBaseline = 'top';
  ctx.fillText(headline, padX, topY);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '500 ' + Math.max(12, Math.round(width * 0.02)) + 'px system-ui, sans-serif';
  ctx.fillText(metricLabel, padX, topY + width * 0.048);

  // Rolling hero number
  const currentVal = Math.round(target * ease);
  ctx.save();
  ctx.fillStyle = accent;
  ctx.font = '900 ' + Math.max(26, Math.round(width * 0.065)) + 'px ui-monospace, monospace';
  ctx.textAlign = 'right';
  ctx.fillText(currentVal + '+', width - padX, topY - 4);
  ctx.restore();

  const items = [
    { name: 'AI Shader + frame(t)', ratio: 1.0, highlight: true },
    { name: '传统序列帧贴纸包', ratio: 0.62, highlight: false },
    { name: '离线模板预渲染', ratio: 0.38, highlight: false },
    { name: '手工逐帧关键帧', ratio: 0.21, highlight: false },
  ];

  const listTop = height * 0.38;
  const rowH = height * 0.125;
  const maxBarW = width - padX * 2;

  items.forEach((item, idx) => {
    const rowEase = Math.max(0, Math.min(1, (t - idx * 0.12) / 1.1));
    const smooth = 1 - Math.pow(1 - rowEase, 3);
    const y = listTop + idx * rowH;
    const barH = Math.max(14, rowH * 0.44);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 ' + Math.max(11, Math.round(width * 0.019)) + 'px system-ui, sans-serif';
    ctx.fillText(item.name, padX, y);

    const trackY = y + rowH * 0.36;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.beginPath();
    ctx.roundRect(padX, trackY, maxBarW, barH, 6);
    ctx.fill();

    ctx.fillStyle = item.highlight ? accent : '#475569';
    ctx.beginPath();
    ctx.roundRect(padX, trackY, Math.max(8, maxBarW * item.ratio * smooth), barH, 6);
    ctx.fill();
  });
}`,
  },
  {
    id: 'scene-aurora-nebula',
    name: 'GPU 流体极光星云镜头',
    runtime: 'shader',
    uniforms: {
      uSpeed: { type: 'f32', value: 1.0 },
      uPrimaryColor: { type: 'vec3<f32>', value: [0.13, 0.83, 0.93] },
      uSecondaryColor: { type: 'vec3<f32>', value: [0.66, 0.33, 0.97] },
    },
    paramsSchema: {
      uSpeed: { type: 'number', label: '流动速度', default: 1.0, min: 0.2, max: 3.0, step: 0.1 },
      uPrimaryColor: { type: 'color', label: '极光主色', default: '#22d3ee' },
      uSecondaryColor: { type: 'color', label: '星云副色', default: '#a855f7' },
    },
    code: `precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;

uniform float uTime;
uniform vec2 uResolution;
uniform float uSpeed;
uniform vec3 uPrimaryColor;
uniform vec3 uSecondaryColor;

void main(void) {
  vec2 uv = vTextureCoord;
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0) * 2.2;
  float t = uTime * uSpeed;

  for (int i = 1; i < 5; i++) {
    float fi = float(i);
    p.x += 0.34 / fi * sin(fi * 2.4 * p.y + t * 0.9 + fi);
    p.y += 0.34 / fi * cos(fi * 2.1 * p.x + t * 0.75 + fi * 1.4);
  }

  float wave = 0.5 + 0.5 * sin(p.x * 1.8 + p.y * 1.6 + t);
  float glow = smoothstep(1.35, 0.1, length(uv - 0.5));
  vec3 deepBg = vec3(0.03, 0.05, 0.11);
  vec3 aurora = mix(uPrimaryColor, uSecondaryColor, wave);
  vec3 col = mix(deepBg, aurora, clamp(wave * 0.85 * glow + 0.12, 0.0, 1.0));
  finalColor = vec4(col, 1.0);
}`,
  },
  {
    id: 'scene-cyber-grid',
    name: 'GPU 赛博日落透视网格',
    runtime: 'shader',
    uniforms: {
      uSpeed: { type: 'f32', value: 1.2 },
      uGridColor: { type: 'vec3<f32>', value: [0.93, 0.28, 0.60] },
      uSunColor: { type: 'vec3<f32>', value: [0.98, 0.75, 0.14] },
    },
    paramsSchema: {
      uSpeed: { type: 'number', label: '前进速度', default: 1.2, min: 0.2, max: 3.0, step: 0.1 },
      uGridColor: { type: 'color', label: '霓虹网格色', default: '#ec4899' },
      uSunColor: { type: 'color', label: '落日核心色', default: '#fbbf24' },
    },
    code: `precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;

uniform float uTime;
uniform vec2 uResolution;
uniform float uSpeed;
uniform vec3 uGridColor;
uniform vec3 uSunColor;

void main(void) {
  vec2 uv = vTextureCoord;
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 centered = vec2((uv.x - 0.5) * aspect, uv.y - 0.48);

  // Sky gradient + striped synthwave sun
  vec3 sky = mix(vec3(0.05, 0.02, 0.14), vec3(0.24, 0.06, 0.34), clamp(1.0 - uv.y * 1.8, 0.0, 1.0));
  vec2 sunUv = vec2(centered.x, uv.y - 0.33);
  float sunDist = length(sunUv);
  float sunMask = smoothstep(0.22, 0.205, sunDist);
  float stripes = step(0.22, fract(uv.y * 28.0 - uTime * 0.4)) + step(uv.y, 0.28);
  vec3 sunCol = mix(uGridColor, uSunColor, clamp((0.48 - uv.y) * 3.0, 0.0, 1.0));
  vec3 col = mix(sky, sunCol, sunMask * clamp(stripes, 0.0, 1.0));

  // 3D perspective floor plane below horizon (uv.y > 0.5)
  if (uv.y > 0.5) {
    float dy = uv.y - 0.5;
    float z = 0.24 / max(dy, 0.002);
    float x = centered.x * z * 2.2;
    float travel = z - uTime * uSpeed * 2.4;
    float gx = abs(fract(x) - 0.5);
    float gz = abs(fract(travel) - 0.5);
    float line = 1.0 - smoothstep(0.0, 0.045, min(gx, gz));
    float fog = exp(-dy * 1.6) * smoothstep(0.0, 0.05, dy);
    vec3 floorBase = vec3(0.03, 0.02, 0.09);
    col = mix(floorBase, uGridColor, clamp(line * fog * 1.25, 0.0, 1.0));
  }

  // Horizon glow bar
  col += uGridColor * exp(-abs(uv.y - 0.5) * 48.0) * 0.75;
  finalColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,
  },
  {
    id: 'scene-halftone-wave',
    name: 'GPU 波普半调律动矩阵',
    runtime: 'shader',
    uniforms: {
      uScale: { type: 'f32', value: 24.0 },
      uSpeed: { type: 'f32', value: 1.4 },
      uDotColor: { type: 'vec3<f32>', value: [0.22, 0.74, 0.97] },
    },
    paramsSchema: {
      uScale: { type: 'number', label: '网点密度', default: 24.0, min: 10, max: 60, step: 2 },
      uSpeed: { type: 'number', label: '波纹速度', default: 1.4, min: 0.2, max: 4.0, step: 0.1 },
      uDotColor: { type: 'color', label: '波普网点色', default: '#38bdf8' },
    },
    code: `precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;

uniform float uTime;
uniform vec2 uResolution;
uniform float uScale;
uniform float uSpeed;
uniform vec3 uDotColor;

void main(void) {
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 uv = vec2(vTextureCoord.x * aspect, vTextureCoord.y);
  vec2 grid = uv * max(4.0, uScale);
  vec2 cell = floor(grid);
  vec2 local = fract(grid) - 0.5;

  float distFromCenter = length((cell / max(4.0, uScale)) - vec2(0.5 * aspect, 0.5));
  float wave = 0.5 + 0.5 * sin(distFromCenter * 12.0 - uTime * uSpeed * 3.2);
  float radius = mix(0.12, 0.44, wave);
  float dotMask = smoothstep(radius + 0.04, radius - 0.04, length(local));

  vec3 bg = vec3(0.06, 0.09, 0.16);
  vec3 tint = mix(uDotColor, vec3(0.99, 0.88, 0.28), wave * 0.45);
  finalColor = vec4(mix(bg, tint, dotMask), 1.0);
}`,
  },
]

for (const sceneDef of BUILT_IN_PROCEDURAL_SCENES)
  registerProceduralScene(sceneDef)

export function buildProceduralSceneSegmentPayload(scene: IProceduralSceneDefinition): {
  type: 'scene'
  sceneId: string
  url: string
  overrides: Record<string, ISceneOverrideValue>
} {
  return {
    type: 'scene',
    sceneId: scene.id,
    url: `scene://builtin/${scene.id}`,
    overrides: resolveSceneParams(scene, undefined),
  }
}
