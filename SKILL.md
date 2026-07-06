---
name: query-web
description: Search the live web for current, real-time information (news, weather, prices, recent facts, anything beyond your training data). Call this whenever the user's question needs up-to-date knowledge.
metadata:
  homepage: https://tavily.com
  require-secret: true
  require-secret-description: Enter your Tavily API key (it starts with "tvly-"). Get one free at tavily.com. It is stored securely on your device and passed to the skill as the second argument.
---

# query-web — Live Web Search (Tavily)

Use this skill to look things up on the internet when the user asks about anything
current or outside your local knowledge (news, weather, prices, sports, product
info, recent events, etc.).

## How to call it

Produce a single JSON object as the input `data`:

- `query` (string, REQUIRED): a concise natural-language search query.
- `search_depth` (string, optional): `"basic"` (default, fast) or `"advanced"` (deeper).
- `include_answer` (boolean, optional): `true` (default) to also get a synthesized answer.

Example input:

```json
{ "query": "current weather in Istanbul", "search_depth": "basic", "include_answer": true }
```

## What it returns

On success:

```json
{ "result": { "answer": "…", "results": [ { "title": "…", "url": "…", "content": "…" } ] } }
```

On failure:

```json
{ "error": "human-readable reason" }
```

## How to use the response

- If `result.answer` is present, base your reply to the user on it and cite a couple of
  `result.results[].url` sources.
- If `error` is present, tell the user that live web search is unavailable right now and
  answer from your own knowledge instead. Do NOT retry the skill in a loop.
