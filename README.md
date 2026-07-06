# tavily-bridge-skill

A **web-search skill for [Google AI Edge Gallery](https://github.com/google-ai-edge/gallery)** — lets an on-device model (e.g. Gemma) search the live web through the [Tavily](https://tavily.com) API, with an optional desktop fallback bridge.

## Contents
- **`SKILL.md`** — skill manifest (name `query-web`; prompts for a Tavily API key via `require-secret`).
- **`scripts/index.html`** — the skill logic (`window['ai_edge_gallery_get_result']`). Tries Tavily directly, then falls back to the desktop bridge.
- **`bridge-server.js`** — optional desktop Node.js proxy (used only when the phone can't reach Tavily directly).

## Import into AI Edge Gallery (URL)
Skill Manager → **(+)** → **Load skill from URL**, and paste this repo's raw base URL:

```
https://raw.githubusercontent.com/anillaksu/tavily-bridge-skill/main
```

When the app asks, enter your Tavily API key (`tvly-…`, free at tavily.com). It is stored on the device and passed to the skill as the `secret` argument.

## Optional desktop bridge
Run only if the phone's network blocks direct Tavily calls:

```powershell
$env:TAVILY_API_KEY = "tvly-xxxx"
node bridge-server.js
```

It listens on `0.0.0.0:5000` and is reachable from the phone at `http://<desktop-ip>:5000/search` (Tailscale recommended). Update `BRIDGE_ENDPOINT` in `scripts/index.html` if your desktop IP changes.
