import type { IAnimation, IBackground, IChromaKey, IDropShadow, IFramesSegmentUnion, IMask, IPalette, IStroke, ITextBasic, ITransform, ITransition } from '@video-editor/shared'
import type { JSONSchemaType } from 'ajv'
import { INVALID_RGBA } from './common'

export const INVALID_ANIMATION_TYPE = 'data/animation/type must be a string and one of ["in", "out", "combo"]'
export const INVALID_TEXT_BASIC_ALIGN_TYPE = 'data/align must be a string and one of ["left", "center", "right", "justify"]'

export type Definition = NonNullable<JSONSchemaType<IFramesSegmentUnion>['definitions']>[string]

// exclude `oneOf` field，and extends `properties` field
type GDefinition<T> = Omit<Definition, 'oneOf'> & {
  properties: Required<Record<keyof T, Definition['properties'][string]>>
  oneOf?: Definition['oneOf']
}

/**
 * Complete inline schema for the optional `keyframes` field. Every segment
 * rule must include it (the JSONSchemaType compiler enforces coverage);
 * cast it to the rule's own property type at the use site, mirroring `extra`.
 */
export const commonKeyframesProperty: Definition = {
  type: 'array',
  nullable: true,
  items: {
    type: 'object',
    properties: {
      property: {
        type: 'string',
        enum: ['opacity', 'position.x', 'position.y', 'scale', 'rotation', 'volume', 'intensity'],
      },
      frames: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          properties: {
            timeMs: { type: 'number', minimum: 0 },
            value: { type: 'number' },
            easing: {
              anyOf: [
                { type: 'string', enum: ['linear', 'easeIn', 'easeOut', 'easeInOut'] },
                { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4 },
              ],
            },
          },
          required: ['timeMs', 'value'],
        },
      },
    },
    required: ['property', 'frames'],
  },
}

export const commonTransformDefs: GDefinition<ITransform> = {
  type: 'object',
  properties: {
    position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
    rotation: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
    scale: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
  },
  required: ['position', 'rotation', 'scale'],
}

export const commonAnimationDefs: GDefinition<IAnimation> = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    type: { type: 'string', enum: ['in', 'out', 'combo'] },
    duration: { type: 'number', minimum: 0 },
    url: { type: 'string', format: 'uri' },
  },
  required: ['id', 'name', 'type', 'duration'],
  errorMessage: {
    properties: {
      type: INVALID_ANIMATION_TYPE,
    },
  },
}

export const commonTransitionDefs: GDefinition<ITransition> = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    duration: { type: 'number', minimum: 0 },
  },
  required: ['id', 'name', 'duration'],
}

export const commonPaletteDefs: GDefinition<IPalette> = {
  type: 'object',
  properties: {
    temperature: { type: 'number', minimum: 1000, maximum: 40000 },
    hue: { type: 'number', minimum: -1, maximum: 1 },
    saturation: { type: 'number', minimum: -1, maximum: 1 },
    brightness: { type: 'number', minimum: -1, maximum: 1 },
    contrast: { type: 'number', minimum: -1, maximum: 1 },
    shine: { type: 'number', minimum: -1, maximum: 1 },
    highlight: { type: 'number', minimum: -1, maximum: 1 },
    shadow: { type: 'number', minimum: -1, maximum: 1 },
    sharpness: { type: 'number', minimum: -1, maximum: 1 },
    vignette: { type: 'number', minimum: 0, maximum: 1 },
    fade: { type: 'number', minimum: 0, maximum: 1 },
    grain: { type: 'number', minimum: 0, maximum: 1 },
  },
  required: ['temperature', 'hue', 'saturation', 'brightness', 'contrast', 'shine', 'highlight', 'shadow', 'sharpness', 'vignette', 'fade', 'grain'],
}

export const INVALID_MASK_SHAPE = 'shape must be a string and one of ["rect", "ellipse"]'
export const INVALID_CHROMA_KEY_COLOR = 'color must be a hex string like "#00ff00"'

export const SAFE_COLOR_PATTERN = '^(#[0-9a-fA-F]{3,8}|rgba?\\(\\s*[0-9]{1,3}\\s*,\\s*[0-9]{1,3}\\s*,\\s*[0-9]{1,3}(?:\\s*,\\s*[0-9.]+)?\\s*\\))$'

export const BLEND_MODE_ENUM = [
  'normal',
  'add',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
] as const

export const commonMaskDefs: GDefinition<IMask> = {
  type: 'object',
  properties: {
    shape: { type: 'string', enum: ['rect', 'ellipse', 'heart', 'star'] },
    center: { type: 'array', items: { type: 'number', minimum: -1, maximum: 1 }, minItems: 2, maxItems: 2 },
    size: { type: 'array', items: { type: 'number', minimum: 0, maximum: 1 }, minItems: 2, maxItems: 2 },
    feather: { type: 'number', minimum: 0, maximum: 1 },
    roundCorner: { type: 'number', minimum: 0, maximum: 1 },
    expansion: { type: 'number', minimum: -0.5, maximum: 0.5 },
    rotation: { type: 'number', minimum: 0, maximum: 360 },
    inverse: { type: 'boolean' },
  },
  required: ['shape', 'center', 'size'],
  errorMessage: {
    properties: {
      shape: INVALID_MASK_SHAPE,
    },
  },
}

export const commonChromaKeyDefs: GDefinition<IChromaKey> = {
  type: 'object',
  properties: {
    color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
    similarity: { type: 'number', minimum: 0, maximum: 1 },
    smoothness: { type: 'number', minimum: 0, maximum: 1 },
    spillSuppress: { type: 'number', minimum: 0, maximum: 1 },
  },
  required: ['color', 'similarity'],
  errorMessage: {
    properties: {
      color: INVALID_CHROMA_KEY_COLOR,
    },
  },
}

export const commonDropShadowDefs: GDefinition<IDropShadow> = {
  type: 'object',
  properties: {
    color: { type: 'string', pattern: SAFE_COLOR_PATTERN, nullable: true },
    opacity: { type: 'number', minimum: 0, maximum: 1 },
    blur: { type: 'number', minimum: 0, maximum: 100 },
    distance: { type: 'number' },
    angle: { type: 'number' },
  },
  required: ['color'],
  errorMessage: {
    properties: {
      color: INVALID_RGBA,
    },
  },
}

export const commonStrokeDefs: GDefinition<IStroke> = {
  type: 'object',
  properties: {
    color: { type: 'string', pattern: SAFE_COLOR_PATTERN, nullable: true },
    width: { type: 'number' },
    opacity: { type: 'number', minimum: 0, maximum: 1 },
  },
  required: ['color', 'width'],
  errorMessage: {
    properties: {
      color: INVALID_RGBA,
    },
  },
}

export const commonBackgroundDefs: GDefinition<IBackground> = {
  type: 'object',
  properties: {
    color: { type: 'string', pattern: SAFE_COLOR_PATTERN, nullable: true },
    opacity: { type: 'number', minimum: 0, maximum: 1 },
    paddingX: { type: 'number', minimum: 0, maximum: 200 },
    paddingY: { type: 'number', minimum: 0, maximum: 200 },
    cornerRadius: { type: 'number', minimum: 0, maximum: 200 },
    borderColor: { type: 'string', pattern: SAFE_COLOR_PATTERN, nullable: true },
    borderWidth: { type: 'number', minimum: 0, maximum: 32 },
  },
  required: ['color'],
  errorMessage: {
    properties: {
      color: INVALID_RGBA,
    },
  },
}

export const commonTextGradientProperty: Definition = {
  type: 'object',
  nullable: true,
  properties: {
    type: { type: 'string', enum: ['linear', 'radial'] },
    angle: { type: 'number' },
    stops: {
      type: 'array',
      minItems: 2,
      maxItems: 12,
      items: {
        type: 'object',
        properties: {
          offset: { type: 'number', minimum: 0, maximum: 1 },
          color: { type: 'string', pattern: SAFE_COLOR_PATTERN },
        },
        required: ['offset', 'color'],
      },
    },
  },
  required: ['stops'],
}

export const commonTextBasicDefs: GDefinition<ITextBasic> = {
  type: 'object',
  properties: {
    content: { type: 'string' },
    align: { type: 'string', enum: ['left', 'center', 'right', 'justify'] },
    dropShadow: { $ref: '#/definitions/IDropShadow' },
    fontFamily: {
      anyOf: [
        { type: 'string' },
        { type: 'array', items: { type: 'string' } },
      ],
    },
    fontSize: { type: 'number' },
    fontWeight: { type: 'string', enum: ['normal', 'bold', 'bolder', 'lighter', '100', '200', '300', '400', '500', '600', '700', '800', '900'] },
    fontStyle: { type: 'string', enum: ['normal', 'italic', 'oblique'] },
    underline: { type: 'boolean' },
    fill: { type: 'string', pattern: SAFE_COLOR_PATTERN, nullable: true },
    fillGradient: commonTextGradientProperty,
    letterSpacing: { type: 'number' },
    leading: { type: 'number' },
    stroke: { $ref: '#/definitions/IStroke' },
    strokes: {
      type: 'array',
      nullable: true,
      maxItems: 8,
      items: { $ref: '#/definitions/IStroke' },
    },
    extrude: {
      type: 'object',
      nullable: true,
      properties: {
        offsetX: { type: 'number', minimum: -64, maximum: 64 },
        offsetY: { type: 'number', minimum: -64, maximum: 64 },
        color: { type: 'string', pattern: SAFE_COLOR_PATTERN },
      },
      required: ['offsetX', 'offsetY', 'color'],
    },
    highlights: {
      type: 'array',
      nullable: true,
      maxItems: 16,
      items: {
        type: 'object',
        properties: {
          keyword: { type: 'string', minLength: 1 },
          fill: { type: 'string', pattern: SAFE_COLOR_PATTERN },
          fillGradient: commonTextGradientProperty,
          stroke: { $ref: '#/definitions/IStroke' },
          scale: { type: 'number', minimum: 0.5, maximum: 3 },
        },
        required: ['keyword'],
      },
    },
    flowerPresetId: { type: 'string', nullable: true },
    background: { $ref: '#/definitions/IBackground' },
  },
  required: ['content'],
  errorMessage: {
    properties: {
      align: INVALID_TEXT_BASIC_ALIGN_TYPE,
      fill: INVALID_RGBA,
    },
  },
}
