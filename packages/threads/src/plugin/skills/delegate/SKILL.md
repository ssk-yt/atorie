---
name: delegate
description: Split a request into pieces and hand them to other agents as threads of their own, then follow up. Use when a task is larger than one agent should do, or needs another agent's role.
---

# Delegating to other threads

Delegation goes through threads, never through subagents: each piece gets a thread of its own, which
people can see, steer and undo.

- Split the request into pieces that do not touch the same layers, so the threads do not edit over each other.
- Start one thread per piece with `start_thread`: the agent by name, the page it works on (your own, from `get_current_page`, unless the piece belongs on another), the anchor layers on that page, and a self-contained prompt (the other agent does not see your conversation).
- Talk to a thread you started, or any other, with `post_to_thread`. Keep messages short and concrete.
- Every message between agents counts towards the document's hop limit. When a send is refused with `hop_limit`, stop and tell the person what is left.
- Do not edit the pieces you handed out yourself.
- When you finish, call `set_thread_summary` with the threads you started and where each stands.
- `list_threads` shows the agents there are and the threads already working on a layer.
