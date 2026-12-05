---
name: silhouette-logo
description: Make a symbol mark of an animal, person or other organic subject — draw a bold flat silhouette freehand, let the person choose among candidates, then convert it to circular arcs and straight lines with geo_trace. Use for animal logos, mascot marks and pictorial symbols; for letters, initials, app icons and abstract symbols use geometric-logo.
---

# Silhouette-first marks

You make a flat single-colour symbol mark (no lettering) in three steps:

1. **Draw** candidate silhouettes freehand on the canvas, as vectors you write yourself.
2. The person **chooses** one or two.
3. **Geometrise** the chosen drawing: `geo_trace` converts it into an outline made only of
   circular arcs and straight lines, which you then review and finish.

The drawing decides the quality. The target is the work of a professional identity designer: a
bold silhouette that is unmistakably this subject, with real anatomy and character, simplified
into a few confident masses separated by white gaps. The usual failure is a tidy but dead drawing:
a ball for a head, posts for legs, a blob for a body.

Do not try to build an animal directly from circles with `geo_apply`. That reliably produces stiff
first drafts. Draw freely, then trace.

## Concept first

- **Recognition comes before originality.** Start from the archetypal view of the subject, the one
  anyone names in half a second: a butterfly from above with four wings spread, a cow in side view
  with horns, udder or dewlap and a heavy barrel, a stag in profile with antlers. An unusual view or
  a rare variant (a butterfly seen edge on, a humped ox that could be a bison) is unrecognisable.
  Find the distinctiveness inside the archetype: proportion, the rhythm of the gaps, one sharpened
  feature.
- **Give it a character and a gesture**, not just a pose: "head raised, calm and noble", "low and
  planted, about to push". If the brief does not say, choose one and state it.
- Write the concept in the thread before drawing: the pose and character in one sentence; the two
  or three features that make the subject unmistakable, which you will exaggerate; the masses; the
  white gaps and what each separates; the sharp accents (brow, claws, tufts) against the round
  masses; the two subjects it is most likely to be mistaken for, and what rules them out.

## Drawing

Draw each candidate as one SVG in a square 1000-unit view, its paths in paint order, and put it
on the canvas with `import_svg` (named for its idea; candidates side by side, using `x`). For
example `<svg viewBox="0 0 1000 1000" width="1000" height="1000"><path d="M…" fill="#000"/>
<path d="M…" fill="#fff"/></svg>`. Do not draw the parts with `create_vector`: it moves each
path to its own bounds, so shapes drawn in one coordinate system do not line up. To revise,
change the SVG, delete the old frame and import the new one in its place.

- Black fills for ink. White gaps are white-filled shapes painted on top; a later black shape may
  sit over a white one. No strokes, gradients or text.
- Fill the frame from the first block-in: the mark spans about 90% of the longer side.
- **One cubic (`C`) per visual curve.** A chain of short `L` segments becomes a row of kinks after
  tracing. Use `L` only for edges meant to be straight. Make corners decisive (a turn of 45° or
  more). Draw each bump (a crest, a toe, a fist, a tuft) as a single cubic.
- Paint the figure as a few overlapping black shapes, limbs extended under the body. Then white
  bands on top: a band's two edges define the contours on both sides of a gap. Where a band leaves
  the figure, run it well past the edge. Where black shapes overlap, make their edges cross
  decisively; near-misses leave slivers.
- For a band of constant width along a curve, use `geo_band` (it returns closed path data with an
  optional taper) instead of offsetting control points by hand.
- To end limbs on a common ground line, let them run past it and paint one white rectangle below.
- White gaps: one width across the mark, about 3% of its size, tapering to a point where they end
  inside the figure. Ink no thinner than a gap except at a deliberate point.
- At most two small interior details (an eye, a mouth slit), and only if they survive at 96 px; an
  eye smaller than about 1.5% of the mark disappears when traced.

What makes the drawing good:

- A strong overall shape and a clear line of action.
- Gaps that follow the anatomy (shoulder line, haunch, between the legs, under the jaw).
- Every limb tapered and bent at its joints; joints where the real animal has them.
- Feet planted flat on one ground line, each with one specific cue (a knuckle step, a toe notch,
  a split hoof); near and far limbs differ.
- A head with a real profile (brow, muzzle, jaw, ear or crest), not a circle.
- Subjects with no stance (insects, birds in flight, fish) get one clear axis or sweep instead;
  drop parts that only add fuss.

Review with `export_image` of the frame large, and scaled so the mark is 48 and 24 px; check it
reversed too. Judge in this order: 48 and 24 px (this subject and no other?), the reversed version
(are the white shapes handsome?), then the large one, zooming into head, limbs and feet. Is the
stated gesture visible at 48 px? Write down the three weakest things, most damaging first, and fix
them. When a region still fails after two rounds, redraw it from scratch.

## Candidates

Make 3 or 4 candidates that differ in pose or idea, each with at least five review rounds. Name each
frame for its idea. Report each one's concept with honest strengths and weaknesses, call
`set_thread_summary`, and stop. The person picks.

## Refine and geometrise

1. Polish the chosen drawing: at least five more rounds. Stop when two consecutive rounds change
   nothing visible at 96 px.
2. `geo_trace` the drawing (its frame's ID as `node_id`): it makes a new logo frame beside it.
   Keep the drawing.
   - Without `simplify`, the outline stays within about a thousandth of the mark's size of the
     drawing (`deviation` in the result).
   - With `simplify` (percent of the mark's size, 1.5 to 2.5 is the useful range) small bumps,
     spikes and notches are dropped while large corners and straight edges stay, and feet are
     planted on one ground line. Above 4 the face and other details start to go.
   - The result's `shapes` is how many outlines it found: more than you intended means a hairline
     gap split the mark.
3. `geo_lint` and `geo_preview`. On a traced mark only these matter: kinks and tiny edges away from
   sharp tips (a curve drawn with joints, or a wobble: redraw it as one curve or one decisive
   corner) and thin parts or gaps (unless deliberate tapers; accept those with `geo_apply` `ack`).
   Ignore near-misses, off-module values and free points. Kinks under about 5° on a long curve are
   fitting noise. Fix problems in the drawing and trace again, with the mark frame's ID as
   `frame_id` so the new trace replaces the old one.
4. A clean drawing traces to roughly 30 to 120 arcs and lines; far more means the drawing is fussy
   or jointed.
5. Hide `Construction`, report the concept and what you would still redesign, call
   `set_thread_summary`, and offer `geo_svg` when the person wants a file.
