---
name: animate
description: Make motion as a code layer — loading spinners, hover lifts, attention pulses, transitions — with values a person tunes without asking you again. Use when asked to animate a layer or to make an animation.
---

# Animating with code layers

A code layer is a frame whose picture is HTML, CSS, and JavaScript that runs in a sandbox on the
canvas. It starts stopped, showing a still of its first frame; people play it, and tune the values
you expose in the animation console without calling you.

## Make one

1. Look at what it is for: `get_node` on the layer you were asked about, its size and colors.
2. Call `create_code_layer` with a `name`, `x`, `y`, `width`, `height` (beside or over the layer you
   animate, or in `parent_id`), the `code`, and a `params_schema`.
3. Check it with `capture_code_layer` at a moment or two (`at_ms`) and fix what looks wrong with
   `update_code_layer`. Read the code back with `get_code_layer` before you change it.
4. Say what you made and which values it exposes, and call `set_thread_summary`.

## The code

- Write HTML for the frame: markup, a `<style>`, and a `<script type="module">` when you need one.
  The frame is the layer's size; `html` and `body` fill it with no margin and a transparent background.
- Prefer CSS animations and `element.animate()`. The editor plays, pauses, seeks, loops, and speeds
  them up on its own, and takes the still from them.
- For drawn motion, use one `<canvas>` and `ofl.onFrame((ms) => draw(ms), { durationMs })`: it is
  called each frame while playing, and on every seek, with the time in ms.
- Read values as CSS variables `var(--p-<name>)` (booleans are `1` or `0`) or in script with
  `ofl.onParams((p) => …)`, which runs at once and on every change. Use the values directly; never
  restart the animation to apply one.
- A number reaches CSS without a unit: write `calc(var(--p-duration) * 1ms)` and
  `calc(var(--p-lift) * 1px)`.
- Do not rely on `:hover` or clicks: the layer cannot be pointed at. Show a hover effect as an
  animation that plays it, such as lifting and settling in a loop.
- Load libraries only through `<script type="importmap">` from https://esm.sh or
  https://cdn.jsdelivr.net. If you load something before the first frame is right, call `ofl.wait()`
  at the start and `ofl.ready()` when it is; otherwise the layer is ready when it loads.
- The code must be ready within 3 seconds and throw nothing first, or the call answers
  `runtime_contract` with the reason and the frame's console. Fix the code and call again.

## The values

Expose two to five values a designer would reach for — length, distance, easing, color — each with
a `label` in the person's language and a range that never breaks the motion:

```json
{
  "type": "object",
  "properties": {
    "duration": { "type": "number", "minimum": 200, "maximum": 3000, "multipleOf": 50, "default": 900, "x-ui": { "label": "長さ", "unit": "ms" } },
    "lift": { "type": "number", "minimum": 0, "maximum": 40, "default": 8, "x-ui": { "label": "浮かせる高さ", "unit": "px" } },
    "easing": { "type": "string", "format": "easing", "default": "ease-out", "x-ui": { "label": "イージング" } },
    "shadow": { "type": "boolean", "default": true, "x-ui": { "label": "影" } },
    "tint": { "type": "string", "format": "color", "default": "#7c3aed", "x-ui": { "label": "色" } }
  }
}
```

The editor already has speed, loop, play while hovered, and start delay for every animation; do
not add those as values.
