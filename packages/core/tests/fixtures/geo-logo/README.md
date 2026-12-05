# Geometric logo fixtures

Made with the prototype the `geo_` tools were ported from (`~/Dev/open-rikyu`, `src/lg.py`, 2026-12-05).

- `construct/*.json`: a construction (`input`) and what the prototype's `geom.resolve` made of it (`expected`: guides, points, shapes, problems) and its `lint` report (`lint_text`). Handed over with the prototype (`open-rikyu/handoff/fixtures/construct/`).
- `commands/every-command.json`: a `lg batch` script using every command once, with the document, the lines it printed, and the problems left.
- `trace/*.sketch.svg`: silhouettes an agent drew as Bézier paths, 1000 units across, and `trace/*.python-trace.json`: the constructions the prototype's `lg trace` made of their 1200px images (so in coordinates 1.2 times the SVG's). Handed over with the prototype (`open-rikyu/handoff/fixtures/trace/`) as the acceptance set for `geo_trace` (handoff README 7.1).
