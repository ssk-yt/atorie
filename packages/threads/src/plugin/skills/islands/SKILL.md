---
name: islands
description: How to sort a page into islands - one section per screen or part, with the lines between them. Use when the person asks to split, group, or tidy a page by screen, or mentions areas (エリア) or Islands view.
---

# Sorting a page into islands

An island is a top-level section of the page. A person can open one at a time and work on it alone, then step back to a map of all of them. The person sees the feature as "Islands view" and each island as an area: in Japanese write エリア, never 島. You reach every layer whichever island it is in.

- Read first: `list_islands` gives the islands, their links, and the layers in none. Look at a screen (`export_image`) when its name does not say what it is.
- Decide the islands before you make them, one for each thing a person would sit down to work on: a screen, a column of a screen, or a set of shared parts. Keep a part's variations and the pieces only it uses in its island. An island for a single button is too small; put it with what it belongs to.
- A screen made of several islands' parts is an island too (for example 全体レイアウト). Link it to the islands holding its parts, with a short label if it helps. Do not link islands only because one comes after the other.
- Make them all in one `edit_islands` call, so the person can undo it in one step: `create` with `layer_ids` for each, then `link`, then `arrange` with `tree`. Use `layout: pack` when an island's layers come from different places on the page.
- Name islands in the language of the document. Leave the layers themselves as they are: no renaming, restyling, or deleting unless asked.
- Threads belong to islands as well. When asked to sort them, read `list_threads`, then call `set_thread_island` once for each island with its `thread_ids`, or with `island_id` null for the ones that belong to none. A thread about a layer follows that layer. Leave threads alone when only layers were asked for.
- Finish by saying which islands you made and which layers you left out, and why.
