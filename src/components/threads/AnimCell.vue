<script setup lang="ts">
import { computed } from 'vue'

import type { AnimLayer } from '@/app/threads/mock/anim'

/**
 * One animation, drawn on a 220-unit stage that the canvas layer scales to the zoom. Its values
 * reach the running animation as CSS variables, so a change shows at once without restarting it.
 * Stopped, it rests at its first frame; with "play while hovered" it runs only under the pointer.
 */
const { layer, hovered = false } = defineProps<{ layer: AnimLayer; hovered?: boolean }>()

const value = (key: string) => layer.params.find((p) => p.key === key)?.value
const num = (key: string, fallback = 0) => {
  const v = value(key)
  return typeof v === 'number' ? v : fallback
}

const running = computed(() => layer.playing || (layer.common.hoverPlay && hovered))
const duration = computed(() => num('duration', 1000) / layer.common.speed)

/** The `animation` for one keyframe set, or none while stopped. */
function run(name: string, opts: { delay?: number; direction?: string; easing?: string } = {}) {
  if (!running.value) return 'none'
  const easing =
    opts.easing ?? (typeof value('easing') === 'string' ? String(value('easing')) : 'ease-in-out')
  const count = layer.common.loop ? 'infinite' : '1'
  return `${name} ${duration.value}ms ${easing} ${layer.common.delay + (opts.delay ?? 0)}ms ${count} ${opts.direction ?? 'normal'} both`
}

const vars = computed(() => ({
  '--c': layer.color,
  '--h': `${num('height')}px`,
  '--sx': value('squash') ? 1.18 : 1,
  '--sy': value('squash') ? 0.82 : 1,
  '--s': num('scale', 1),
  '--d': `${num('distance')}px`,
  '--min': num('min'),
  '--amp': `${num('amp')}px`,
  '--amount': `${num('amount')}px`,
  '--round': `${num('round')}%`,
  '--r': `${num('radius')}px`,
  '--w': `${num('width', 2)}px`,
  '--bar': String(value('bar') ?? layer.color),
  '--spread': num('spread', 2),
  '--a': `${num('angle')}deg`,
  '--lift': `${num('lift')}px`,
  '--blur': `${num('blur')}px`,
  '--glow': String(value('glow') ?? layer.color),
  '--shine': `${num('shine', 40)}%`,
  '--thick': `${num('thick', 4)}px`
}))

const dots = computed(() => Number(value('dots') ?? 5))
</script>

<template>
  <div class="ab-stage" :style="vars">
    <div
      v-if="layer.kind === 'bounce'"
      class="ab-ball ab-bottom"
      :style="{
        animation: run('ab-bounce', { direction: 'alternate', easing: 'cubic-bezier(.5,0,.5,1)' })
      }"
    />
    <div
      v-else-if="layer.kind === 'pulse'"
      class="ab-ball"
      :style="{ animation: run('ab-pulse') }"
    />
    <div
      v-else-if="layer.kind === 'spin'"
      class="ab-square"
      :style="{
        animation: run('ab-spin', {
          easing: 'linear',
          direction: value('direction') === '左回り' ? 'reverse' : 'normal'
        })
      }"
    />
    <div
      v-else-if="layer.kind === 'slide'"
      class="ab-card"
      :style="{ animation: run('ab-slide', { direction: 'alternate' }) }"
    />
    <div
      v-else-if="layer.kind === 'fade'"
      class="ab-card"
      :style="{ animation: run('ab-fade', { direction: 'alternate' }) }"
    />
    <div v-else-if="layer.kind === 'wave'" class="ab-row">
      <span
        v-for="i in dots"
        :key="i"
        class="ab-dot"
        :style="{
          animation: run('ab-wave', { delay: (i * duration) / (dots * 2), direction: 'alternate' })
        }"
      />
    </div>
    <div
      v-else-if="layer.kind === 'shake'"
      class="ab-card ab-alert"
      :style="{ animation: run('ab-shake', { easing: 'linear' }) }"
    >
      !
    </div>
    <div v-else-if="layer.kind === 'flip'" class="ab-persp">
      <div
        class="ab-card"
        :style="{ animation: run(value('axis') === 'X' ? 'ab-flipx' : 'ab-flipy') }"
      />
    </div>
    <div
      v-else-if="layer.kind === 'morph'"
      class="ab-square"
      :style="{ animation: run('ab-morph', { direction: 'alternate' }) }"
    />
    <div v-else-if="layer.kind === 'orbit'" class="ab-orbit">
      <span class="ab-core" />
      <span class="ab-sat" :style="{ animation: run('ab-orbit', { easing: 'linear' }) }" />
    </div>
    <div v-else-if="layer.kind === 'blink'" class="ab-type">
      Hello<span
        class="ab-cursor"
        :style="{ animation: run('ab-blink', { easing: 'steps(1)' }) }"
      />
    </div>
    <div v-else-if="layer.kind === 'progress'" class="ab-track">
      <span class="ab-bar" :style="{ animation: run('ab-progress') }" />
    </div>
    <div v-else-if="layer.kind === 'ripple'" class="ab-orbit">
      <span class="ab-ring" :style="{ animation: run('ab-ripple', { easing: 'ease-out' }) }" />
      <span class="ab-core" />
    </div>
    <div
      v-else-if="layer.kind === 'swing'"
      class="ab-swing"
      :style="{ animation: run('ab-swing', { direction: 'alternate' }) }"
    >
      <span class="ab-ball" />
    </div>
    <div
      v-else-if="layer.kind === 'float'"
      class="ab-card"
      :class="value('shadow') ? 'ab-shadow' : ''"
      :style="{ animation: run('ab-float', { direction: 'alternate' }) }"
    />
    <div
      v-else-if="layer.kind === 'glow'"
      class="ab-ball"
      :style="{ animation: run('ab-glow', { direction: 'alternate' }) }"
    />
    <div v-else-if="layer.kind === 'stagger'" class="ab-row ab-bars">
      <span
        v-for="i in 5"
        :key="i"
        class="ab-barv"
        :style="{ animation: run('ab-stagger', { delay: i * num('gap'), direction: 'alternate' }) }"
      />
    </div>
    <div
      v-else-if="layer.kind === 'heartbeat'"
      class="ab-heart"
      :style="{ animation: run('ab-heart') }"
    >
      &#9829;
    </div>
    <div v-else-if="layer.kind === 'skeleton'" class="ab-skel">
      <span
        v-for="i in 3"
        :key="i"
        class="ab-line"
        :style="{ width: `${100 - i * 15}%`, animation: run('ab-shimmer', { easing: 'linear' }) }"
      />
    </div>
    <div
      v-else-if="layer.kind === 'loader'"
      class="ab-loader"
      :style="{ animation: run('ab-spin', { easing: 'linear' }) }"
    />
  </div>
</template>

<style>
.ab-stage {
  position: relative;
  width: 220px;
  height: 220px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.ab-ball {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: var(--c);
}
.ab-bottom {
  position: absolute;
  bottom: 48px;
}
.ab-square {
  width: 64px;
  height: 64px;
  border-radius: 10px;
  background: var(--c);
}
.ab-card {
  width: 110px;
  height: 72px;
  border-radius: 12px;
  background: var(--c);
}
.ab-alert {
  display: flex;
  align-items: center;
  justify-content: center;
  font: 700 32px system-ui;
  color: #fff;
}
.ab-shadow {
  box-shadow: 0 18px 24px -12px rgb(0 0 0 / 0.7);
}
.ab-row {
  display: flex;
  gap: 10px;
  align-items: center;
}
.ab-dot {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--c);
}
.ab-persp {
  perspective: 500px;
}
.ab-orbit {
  position: relative;
  width: 140px;
  height: 140px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.ab-core {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--c);
}
.ab-sat {
  position: absolute;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #e5e7eb;
}
.ab-ring {
  position: absolute;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 3px solid var(--c);
}
.ab-type {
  font: 600 30px system-ui;
  color: #e5e7eb;
  display: flex;
  align-items: center;
}
.ab-cursor {
  display: inline-block;
  width: var(--w);
  height: 34px;
  margin-left: 4px;
  background: var(--c);
}
.ab-track {
  width: 150px;
  height: 10px;
  border-radius: 5px;
  background: #ffffff1a;
  overflow: hidden;
}
.ab-bar {
  display: block;
  height: 100%;
  width: 30%;
  background: var(--bar);
  border-radius: 5px;
}
.ab-swing {
  transform-origin: 50% 0;
  height: 110px;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  border-left: 0;
  position: relative;
}
.ab-swing::before {
  content: '';
  position: absolute;
  top: 0;
  left: 50%;
  width: 2px;
  height: 70px;
  background: #9ca3af;
}
.ab-bars {
  align-items: flex-end;
  height: 70px;
}
.ab-barv {
  width: 12px;
  height: 70px;
  border-radius: 4px;
  background: var(--c);
  transform-origin: bottom;
  transform: scaleY(0.3);
}
.ab-heart {
  font-size: 64px;
  line-height: 1;
  color: var(--c);
}
.ab-skel {
  width: 150px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.ab-line {
  height: 14px;
  border-radius: 7px;
  background: linear-gradient(
      90deg,
      #ffffff14 0,
      #ffffff40 var(--shine),
      #ffffff14 calc(var(--shine) * 2)
    )
    0 0 / 200% 100%;
}
.ab-loader {
  width: 56px;
  height: 56px;
  border-radius: 50%;
  border: var(--thick) solid #ffffff1f;
  border-top-color: var(--c);
}

@keyframes ab-bounce {
  from {
    transform: translateY(0) scale(var(--sx), var(--sy));
  }
  30% {
    transform: translateY(0) scale(1, 1);
  }
  to {
    transform: translateY(calc(var(--h) * -1));
  }
}
@keyframes ab-pulse {
  50% {
    transform: scale(var(--s));
  }
}
@keyframes ab-spin {
  to {
    transform: rotate(360deg);
  }
}
@keyframes ab-slide {
  from {
    transform: translateX(calc(var(--d) * -1));
    opacity: 0;
  }
  to {
    transform: none;
    opacity: 1;
  }
}
@keyframes ab-fade {
  to {
    opacity: var(--min);
  }
}
@keyframes ab-wave {
  to {
    transform: translateY(calc(var(--amp) * -1));
  }
}
@keyframes ab-shake {
  0%,
  100% {
    transform: none;
  }
  20%,
  60% {
    transform: translateX(calc(var(--amount) * -1));
  }
  40%,
  80% {
    transform: translateX(var(--amount));
  }
}
@keyframes ab-flipx {
  to {
    transform: rotateX(360deg);
  }
}
@keyframes ab-flipy {
  to {
    transform: rotateY(360deg);
  }
}
@keyframes ab-morph {
  to {
    border-radius: var(--round);
    transform: rotate(90deg);
  }
}
@keyframes ab-orbit {
  from {
    transform: rotate(0) translateX(var(--r)) rotate(0);
  }
  to {
    transform: rotate(360deg) translateX(var(--r)) rotate(-360deg);
  }
}
@keyframes ab-blink {
  50% {
    opacity: 0;
  }
}
@keyframes ab-progress {
  from {
    width: 0;
  }
  to {
    width: 100%;
  }
}
@keyframes ab-ripple {
  from {
    transform: scale(1);
    opacity: 1;
  }
  to {
    transform: scale(calc(var(--spread) * 2));
    opacity: 0;
  }
}
@keyframes ab-swing {
  from {
    transform: rotate(calc(var(--a) * -1));
  }
  to {
    transform: rotate(var(--a));
  }
}
@keyframes ab-float {
  to {
    transform: translateY(calc(var(--lift) * -1));
  }
}
@keyframes ab-glow {
  to {
    box-shadow: 0 0 var(--blur) calc(var(--blur) / 3) var(--glow);
  }
}
@keyframes ab-stagger {
  to {
    transform: scaleY(1);
  }
}
@keyframes ab-heart {
  0%,
  40%,
  100% {
    transform: scale(1);
  }
  10%,
  28% {
    transform: scale(var(--s));
  }
}
@keyframes ab-shimmer {
  from {
    background-position: 100% 0;
  }
  to {
    background-position: -100% 0;
  }
}
</style>
