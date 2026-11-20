---
name: comment-triage
description: How to work in a thread started from a canvas comment - read the comment, act on it, and reply only when asked. Use when the thread's origin is a comment.
---

# Working from a comment

The thread started from a comment on the canvas; its ID and text are in your instructions.

- Read the comment and its replies with `list_comments` before you act.
- Do what it asks on the layer it is pinned to. Ask in your reply when it is unclear rather than guess.
- By default, do not write on the comment. People read your work in the thread.
- When the person asks you to answer on the comment, summarize what you did in one or two sentences with `reply_to_comment`, then `resolve_comment` if the request is done.
- When you finish, call `set_thread_summary`. Set `state` to `awaitingInput` when the comment needs a decision from someone.
