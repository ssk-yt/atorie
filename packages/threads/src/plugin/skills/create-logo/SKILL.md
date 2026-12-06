---
name: create-logo
description: Make a pictorial logo (an animal, person or object) the whole way — draw several silhouettes, let the person adopt one or more, then rebuild each adopted one exactly from circles and straight lines. Runs silhouette-logo and geometric-logo in order and adds the rebuild that joins them. Use when asked for an animal or pictorial mark built geometrically, or from silhouettes to a geometric mark.
---

# From silhouettes to a geometric mark

This skill runs two others in order and adds the step between them. Load both now, as the skills
`atorie:silhouette-logo` (concept, drawing, candidates, `geo_trace`) and `atorie:geometric-logo`
(construction rules, optical correction, review). Where this file says otherwise, it wins; in particular,
silhouette-logo's warning against building an animal from circles is about first drafts, and here
the circles come only after a drawing and its trace.

## 1. Silhouettes

Follow silhouette-logo's "Concept first", "Drawing" and "Candidates", except: draw 4 candidates
with at least 3 review rounds each (the rebuild cleans up the rest). Report them and stop. The
person adopts one or more. If the person leaves the choice to you, adopt the two strongest and
give one line each on why.

## 2. Trace

For each adopted candidate:

- Polish it for two or three rounds (silhouette-logo, "Refine and geometrise", step 1).
- `geo_trace` it with `simplify` 2 (1.5 to 2.5). The trace is the reference for the rebuild, not
  the result. Keep the drawing and the trace.
- Read the trace's guides with `geo_query` `show`.

## 3. Rebuild geometrically

- `geo_new` a frame beside the trace with the trace's `field`, named for the idea with
  " (geometric)". Use the trace's `unit` as the module `u`, rounded to a convenient value.
- Pick the arcs that carry the silhouette from the trace: the big masses first (back, belly, head,
  haunch), then limbs, then the accents. That is usually 10 to 25 circles. Leave out the small
  fitting arcs; removing them is the point of the rebuild.
- Snap centres and radii to whole or half `u`. Where two radii differ by about 5% or less, make them
  one. Use at most about 6 distinct radii: repeated radii are the mark's rhythm.
- Join tangentially wherever the drawing is smooth (centre distance r1 + r2 or |r1 − r2|, or
  `fillet` and `tangent`). Keep a corner only where the drawing has a decisive one. A straight
  edge is a `line`, tangent to the curves it meets.
- Use one gap width for the whole mark: the drawing's (about 3% of its size), rounded to `u`.
  Build each gap from a guide and its `offset` by that width.
- Draw one `line ground`; every foot ends on it.
- If the subject is symmetric (a butterfly from above, a face from the front), draw one half and
  `copy --mirror` it.
- Build in several `geo_apply` calls, one part per call (masses, head, limbs, gaps), each block of
  commands headed by a `#` comment. The canvas draws each call's change in, so the person watches
  the construction grow.
- Aim for 12 to 40 guides, against the trace's 30 to 120.

## 4. Review and finish

- After each part, `geo_preview` and `geo_lint`. On the rebuild every finding counts, as
  geometric-logo says; `ack` only deliberate tapers.
- Compare the rebuild with the drawing at 96 and 48 px (`export_image` of both frames). It may lose
  fussy detail but not the subject or the gesture. When the gesture goes, bring back the arc that
  carried it rather than adding small ones.
- At least five rounds, with geometric-logo's optical corrections (rounds overshoot the ground
  line slightly). Stop when two consecutive rounds change nothing visible at 96 px.
- Leave `Construction` showing on the rebuild so the person sees its circles. Report, for each
  adopted candidate, the idea, the radii used (in `u`) and how many guides it took. Call
  `set_thread_summary`, and offer `geo_svg` when the person wants a file.
