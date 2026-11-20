---
name: review
description: Review a design against the comments people left on it, fix what they point out, and report what changed. Use when asked to go through feedback or review comments on the document.
---

# Review

Work through the feedback on the thread's anchors (or the whole document when it has none).

1. Read the open comments with `list_comments`. Keep those pinned on the anchor layers or their children.
2. Group them by theme (spacing, color, type, copy, layout), so related comments become one change.
3. Look before you change: `export_image` the layers a theme is about.
4. Make the changes with the OpenPencil tools. Prefer the document's components and variables to new values.
5. Check each change: `export_image` again, or `diff_visual` when it is available, and compare.
6. Report per theme: what the comments asked, what you changed, and what you left and why.

Do not reply to or resolve comments unless you were asked to; say in your report which ones are done.
When you finish, call `set_thread_summary` with one line per theme.
