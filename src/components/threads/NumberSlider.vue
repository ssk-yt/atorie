<script setup lang="ts">
import { nextTick, ref, useTemplateRef } from 'vue'

import Tip from '@/components/ui/overlay/Tip.vue'

// The root is the tooltip's wrapper, which takes no box: attributes go to the element inside.
defineOptions({ inheritAttrs: false })

/**
 * A slider whose number can also be typed, without a field showing until it is wanted:
 * - click the value, or click the label, to type it (Enter or leaving keeps it, Esc drops it);
 * - drag the label sideways to scrub it, as Figma's number fields do (Shift for fine steps);
 * - with the slider focused, start typing digits and the field opens with them.
 * The field takes arithmetic and units: `1.5s`, `+100`, `*2`, `/2`. Arrow keys step, Shift × 10.
 */
const {
  label,
  value,
  min,
  max,
  step,
  unit = '',
  title
} = defineProps<{
  label: string
  /** null when the selection holds different values. */
  value: number | null
  min: number
  max: number
  step: number
  unit?: string
  title?: string
}>()
const emit = defineEmits<{ change: [value: number] }>()

const editing = ref(false)
const draft = ref('')
const field = useTemplateRef<HTMLInputElement>('field')
const digits = step < 1 ? (step < 0.1 ? 2 : 1) : 0
const shown = (v: number) => v.toFixed(digits).replace(/\.0+$/, '')

function round(v: number) {
  return Math.round(v / step) * step
}

function open(initial?: string) {
  editing.value = true
  draft.value = initial ?? (value === null ? '' : shown(value))
  void nextTick(() => {
    field.value?.focus()
    if (initial === undefined) field.value?.select()
  })
}

/** What the typed text means, from the current value: a number, a unit, or arithmetic on it. */
function parse(text: string): number | null {
  const t = text.trim().replace(/,/g, '').replace(/\s+/g, '')
  const base = value ?? 0
  const m = /^([+\-*/])?(-?\d*\.?\d+)(ms|s|px|%|°|倍|x)?$/.exec(t)
  if (!m) return null
  const [, op, n, u] = m
  let v = Number(n)
  if (u === 's' && unit === 'ms') v *= 1000
  if (op === '+') return base + v
  if (op === '-') return base - v
  if (op === '*') return base * v
  if (op === '/') return v === 0 ? null : base / v
  return v
}

function commit() {
  if (!editing.value) return
  const v = parse(draft.value)
  editing.value = false
  if (v !== null && Number.isFinite(v)) emit('change', Math.max(min, round(v)))
}

function onFieldKey(event: KeyboardEvent) {
  if (event.isComposing) return
  if (event.key === 'Enter') {
    event.preventDefault()
    commit()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    editing.value = false
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault()
    const current = parse(draft.value) ?? value ?? min
    const next = round(
      current + (event.key === 'ArrowUp' ? 1 : -1) * step * (event.shiftKey ? 10 : 1)
    )
    draft.value = shown(Math.max(min, next))
    emit('change', Math.max(min, next))
  }
}

/** Typing a digit on the focused slider opens the field with it. */
function onSliderKey(event: KeyboardEvent) {
  if (/^[0-9.]$/.test(event.key) && !event.metaKey && !event.ctrlKey) {
    event.preventDefault()
    open(event.key)
  }
}

/** The label scrubs when dragged and opens the field when only clicked. */
function onLabelDown(event: PointerEvent) {
  const startX = event.clientX
  const from = value ?? min
  let moved = false
  const target = event.currentTarget as HTMLElement
  target.setPointerCapture(event.pointerId)
  const range = max - min
  const move = (e: PointerEvent) => {
    const dx = e.clientX - startX
    if (!moved && Math.abs(dx) < 3) return
    moved = true
    // A full panel width sweeps the whole range; Shift slows it tenfold.
    const v = from + (dx / 240) * range * (e.shiftKey ? 0.1 : 1)
    emit('change', Math.min(max, Math.max(min, round(v))))
  }
  const up = () => {
    target.removeEventListener('pointermove', move)
    target.removeEventListener('pointerup', up)
    if (!moved) open()
  }
  target.addEventListener('pointermove', move)
  target.addEventListener('pointerup', up)
}
</script>

<template>
  <Tip :label="title"
    ><div v-bind="$attrs">
      <div class="mb-1 flex items-center justify-between gap-2">
        <Tip label="左右にドラッグで調整、クリックで数値を入力"
          ><span
            class="cursor-ew-resize select-none hover:text-surface"
            @pointerdown="onLabelDown"
            >{{ label }}</span
          ></Tip
        >
        <input
          v-if="editing"
          ref="field"
          v-model="draft"
          class="w-24 rounded border border-accent bg-input px-1.5 py-0.5 text-end text-xs tabular-nums text-surface outline-none"
          :placeholder="value === null ? '混在' : ''"
          @keydown="onFieldKey"
          @blur="commit"
        />
        <Tip v-else label="クリックで数値を入力(1.5s、+100、*2 なども可)"
          ><button
            type="button"
            class="rounded px-1 text-muted tabular-nums decoration-dotted underline-offset-2 hover:bg-hover hover:text-surface hover:underline"
            @click="open()"
          >
            {{ value === null ? '混在' : `${shown(value)}${unit ? ` ${unit}` : ''}` }}
          </button></Tip
        >
      </div>
      <input
        type="range"
        :min="min"
        :max="max"
        :step="step"
        :value="value ?? min"
        class="w-full accent-accent"
        @input="emit('change', Number(($event.target as HTMLInputElement).value))"
        @keydown="onSliderKey"
      /></div
  ></Tip>
</template>
