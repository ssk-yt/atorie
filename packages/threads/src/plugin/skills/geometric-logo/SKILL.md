---
name: geometric-logo
description: Make a geometric logo mark from circle arcs and straight lines only, built on one idea and one proportion, as flat filled shapes, shape first and color last. Use when asked for a logo, a mark, a symbol, or an initial monogram; not for realistic or hand-drawn illustration.
---

# Geometric logos

A geometric logo is drawn as with a compass and a ruler: every edge is part of a circle or a
straight line, and each curve can say which circle it comes from. Nothing is freehand.

## How to think

1. **Only arcs and lines.** Build every outline from circles, arcs of circles, and straight
   lines. Each curve belongs to a circle you can name: its center and its radius.
2. **Start from one idea**, and let it run through the whole mark. For example:
   - cut the shape out of a single arch;
   - overlap circles of one size, so every curve matches;
   - replace a letter's skeleton with circles and lines.
3. **Reduce the motif to its one decisive point.** Do not draw the animal or the object; choose
   its most telling part or movement. Fur, faces, and other detail become planes and cuts.
4. **Show it with planes**, not lines: flat filled shapes put together. The gaps between them,
   the cuts, are part of the form.
5. **Fix the proportion first.** Choose the frame the mark must fit before you draw: a golden
   rectangle (1 : 1.618), √2 (1 : 1.414), or a square (1 : 1). Without one asked for, choose the
   one that suits the form. The finished mark fits that frame exactly.
6. **Shape first, color last.** Work in one flat color until the form is settled; add color after.

## How to tell it is right

- The curves' radii and centers repeat: a few radii, centers on the grid or on each other.
- The angles repeat: 45°, 60°, 90°, or one angle used throughout.
- The gaps and the widths of the planes keep one relation, such as the same width, or half.

## Good for, and not

- Good for: abstract marks, initials of one to three letters, simplified animals and objects.
- Not for: realistic shading, hand-drawn lines, feathers or hair drawn one by one, characters
  whose expression is the point. Say so, and suggest a vector illustration instead.

## Making it in the editor

1. Make a frame for the mark at the chosen proportion, such as 512 × 512 or 512 × 316 (golden),
   and inside it a `Construction` frame for the guides.
2. Draw the guides in `Construction`: the circles with `create_shape` (`ELLIPSE`, its size the
   diameter, its position the center minus the radius) and the lines with `create_shape` (`LINE`),
   as thin strokes without fills. Name each after what it is, such as `circle r=128 @ (256,256)`.
3. Work out the numbers before you draw: centers, radii, and where circles and lines meet.
   Use exact values from the proportion (for the golden ratio, 1.618034; for √2, 1.414214) and
   round only the last step, to a whole or half pixel.
4. Build the planes:
   - from circles and rectangles combined with `boolean` (`union`, `subtract`, `intersect`,
     `exclude`; the first layer is the one others are taken from), or
   - as one outline with `create_vector` and SVG path data that uses only `M`, `L`, `A`, and `Z`,
     each `A` with the radius of the circle it belongs to.
   Fill them with one flat color, no stroke.
5. Look at it with `export_image` at the frame's size, and again small (scale so the mark is 32px
   and 16px high): it must still read. Check it in black only and white on dark.
6. When the form holds, hide `Construction` (keep it: it is the mark's reasoning), then add color
   if asked. Name the layers for what they are.
7. Report the idea, the proportion, the circles and angles you used, and anything you left out
   and why; call `set_thread_summary`. Offer `export_svg` of the mark when the person wants a file.

Several directions at once: give each its own frame side by side, and keep to it.
