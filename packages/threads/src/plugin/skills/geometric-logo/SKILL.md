---
name: geometric-logo
description: Build a lettermark, monogram, app icon or abstract symbol exactly from circles and straight lines with the geo_ tools — one stroke weight, tangent joins, exact symmetry, optical correction. Use when asked for a logo, icon or mark that is a letter, initials or an abstract/geometric symbol. For animals, people and other organic subjects use silhouette-logo instead.
---

# Geometric marks: lettermarks, monograms, app icons

Every edge is part of a circle or a straight line, and every curve can name its circle. You
build the construction with `geo_apply`; the mark and its `Construction` guides are redrawn on
the canvas from it after every call. Quality comes from exact geometry, one stroke weight, true
symmetry and optical correction.

Work in two phases. Unless the person has already chosen a direction, you are in **candidates**.

- **Candidates**: 3 or 4 different ideas, each built cleanly but quickly, side by side. Then stop
  and let the person choose.
- **Refine**: take the chosen candidate to a finished mark.

## The tools

- `geo_new` makes a mark frame with its own field (default 0..100 square). For an app icon the
  field is the tile.
- `geo_apply` runs construction commands, one per line, all or nothing. Coordinates: x right,
  y **down**; `cw`/`ccw` as seen on screen. Positions are `x,y`, a point ID, or `C@DEG` (the point
  on circle C at that angle; 0 = right, 90 = bottom).
  - guides: `circle`, `circle3`, `line` (`--angle`), `offset G D`, `fillet G1 G2 R --near`,
    `tangent A B --near`
  - points: `point ID G1 G2 --near x,y` (intersection), `point ID G --near x,y` (on a guide)
  - shapes: `shape ID --path "P1 g1:cw P2 g2 ..." [--op add|cut]`, `shape ID --circle G`,
    `rect ID POS POS [--radius R]`
  - `copy SHAPE --mirror LINE | --rotate POS DEG --times N | --translate DX,DY --times N`
  - `set`, `move`, `rm`, `order`, `ack`
  `offset`, `fillet`, `tangent`, intersections and copies are live: change a base circle with
  `set` and everything built on it follows.
- `geo_query` shows the construction with resolved coordinates, lists intersections and
  candidate solutions. Use it before placing a point when you are unsure which solution a hint
  picks.
- `geo_preview` returns one image: the mark large and reversed, at 96 down to 16 px, and on
  app-icon tiles from 180 to 29 px, dark and light. **Look at it after every few commands.**
  With `tile: 'field'` the field itself is the tile, so the mark keeps the size and place you drew
  it at; without it, the mark is fitted to each tile.
- `geo_lint` reviews the construction; on constructed geometry every finding is worth acting on.
- `geo_svg` returns the exact arc-and-line SVG.

## Construction

- **Module.** Keep centres, radii and stroke widths on whole or half units of the field unless a
  tangency forces otherwise.
- **One stroke weight.** Decide the stroke width `w` first (an app icon: 10 to 14 units on the
  100 field; thinner disappears at 29 px). A straight stroke is the band between a line and its
  `offset` by `w`; a curved stroke is the band between a circle of radius `R` and its `offset` by
  `-w`. Every stroke uses the same `w`, except for optical corrections; a stroke cut out of a
  solid is a stroke too.
- **Curves meet straights tangentially.** A bowl joins a stem where the circle touches the stem's
  edge line (centre exactly one radius from the line, or build it with `fillet`/`tangent`). A join
  that is neither tangent nor a clean right angle reads as a mistake.
- **Terminals** are cut consistently: all perpendicular to the stroke, or all horizontal, or all
  at one chosen angle.
- **Symmetry is exact.** Draw one half or one sector and `copy` it. Never draw both halves.
  A half that touches the axis merges with its mirror into one seamless shape.
- **Build with overlapping parts.** Add shapes that overlap or touch merge into one silhouette;
  a letter is easiest as a few overlapping pieces (stem, bowl, arm). Cut shapes remove ink
  painted before them.
- **Arc direction.** A wrong `:cw`/`:ccw` runs the edge the long way round and floods the shape:
  if the preview shows a filled disc where a counter should be, flip that edge.
- **Pills** are `rect ... --radius` with the radius at half the short side.
- **Counters** (the white inside a letter) are designed shapes. Keep them open enough for 29 px.

## Optical correction

- Rounds and points overshoot the lines flat forms sit on by 1 to 2% of the height.
- Horizontal strokes about 90% of `w`.
- Thin strokes slightly into crowded junctions, or open a small ink trap, for marks used tiny.
- In an icon tile, place the mark 1 to 2 units above true centre.

## Idea

A letter set in a circle is not a mark. One idea per candidate, for example:

- the letter built from one continuous stroke or one repeated element (a single radius used
  several times);
- negative space: the letter appears in the white between shapes, or a second meaning hides in
  a counter;
- the letter fused with the product's meaning (an M whose valley is a mountain pass for a hiking
  app, an S whose two bowls are a pair of speech balloons for a chat app);
- radical reduction: the fewest parts that still read as the letter;
- a container relationship: the letter cut out of, or breaking out of, its tile.

Each candidate is a different idea, not a variation in weight. One may be the "safe" option, a
purely typographic letter done beautifully; say so.

## App icons

- The field is the tile; do not draw the tile. `geo_preview` with `tile: 'field'` lays the tile
  under the field, so the size and position you draw are what ships. "Single colour on a dark tile" is the dark row of the
  preview; the light row is the reversed check.
- The mark occupies about 55 to 75% of the tile (heavy marks smaller, open marks larger); every
  part at least 8 units from the edge.
- It reads at 29 and 40 px: one bold idea, no hairlines, no detail under about 6 units.

## Review

After every few commands, `geo_preview` and `geo_lint`. Judge in this order: reads at 29 and
40 px; idea clear in one second; strokes visibly equal (check the numbers with `geo_query`);
joins tangent or decisive; terminals consistent; symmetry exact; optical corrections in place;
counters breathe. Fix the three weakest things each round.

## Phase: candidates

- One `geo_new` frame per candidate, side by side, named for its idea.
- 3 to 6 review rounds each: clean construction, reads at 29 px; not yet every optical correction.
- Report each candidate's idea with honest strengths and weaknesses, call `set_thread_summary`,
  and stop. The person picks.

## Phase: refine

- Work on the chosen frame (duplicate it first if the person may want to compare).
- At least eight review rounds, with every optical correction. Stop when two consecutive rounds
  change nothing visible at 120 px.
- When the form holds, hide `Construction` (keep it: it is the mark's reasoning). Add colour only
  if asked. Report the idea, stroke weight, radii and angles used, call `set_thread_summary`, and
  offer `geo_svg` when the person wants a file.
