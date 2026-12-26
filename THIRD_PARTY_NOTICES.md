# Third-Party Notices and License Attributions

Maxmini incorporates, integrates with, or derives compatible open-source components from the following projects. All upstream copyright notices and license conditions are preserved below.

---

## 1. MiniMax-AI/minimax-code (v0.8.5)
- **Repository**: https://github.com/MiniMax-AI/minimax-code
- **Pinned Release Tag & Commit**: `v0.8.5` (`bafeb38276f881d152fbb17848f81f3b063cdc9a`; architecture review commit `83d6ef829e`)
- **License**: MIT License (`third_party/pi-mono/packages/{agent,ai}`, `packages/local-runtime-v2`, `packages/local-runtime`, `packages/harness`, `packages/agent-core`, `packages/agent-tools`, `packages/shared`); Apache License 2.0 (`third_party/sandbox-runtime`)
- **Direct port**: `packages/harness/src/engine/kernel/in-flight-calls.ts` (MIT, Copyright (c) 2026 MiniMax Code), used for admission and drain of live runs.
- **Adaptations**: Pi event stream, agent types and loop (MIT, Copyright (c) 2025 Mario Zechner), and the MiniMax Code send-to-user contract. The event stream is modified, not an unchanged upstream file. Sunny also adapts the MiniMax Code MIT space context parser and revision handling (`governance/space-context.ts`), ledger prioritization and CJK token estimates (`governance/ledger-render.ts`), and assignment routing, review and reopening rules (`bunny/assignment-rules.ts`). Copyright (c) 2026 MiniMax Code. These use Sunny stores, message types and HTTP adapters.
- **Turn steering** (MIT, Copyright (c) 2026 MiniMax Code): adapted `packages/agent-core/src/pi-turn-runner/llm-preemption.ts`, Harness wake-reason predicates and the local-runtime-v2 `bunny-steer-timing.ts` outcome mapping. Sunny supplies its own durable queue and stream bindings; see `turn-wake.ts`, `turn-wake-reasons.ts` and `llm-preemption.ts`.
- **Sunny implementations**: embedded host, runtime assembly, HTTP/WS entry, native clients and coordination adapters. A local factory name does not imply that the upstream Harness or Desktop was imported. See `packages/maxmini-host/src/vendor-upstream/minimax-code/UPSTREAM_MANIFEST.json` for source-level scope. The same directory contains the full MIT licenses, NOTICE and Pi modification ledger. Sandbox Runtime, Mediabunny and mcode-tools are not part of these ports.

## 2. yetone/alma
- **Repository**: https://github.com/yetone/alma
- **Reference Commit**: `2cdc8866e5`
- **License**: MIT License
- **Usage in Maxmini**: Clean-room-adapted remote desktop architecture, E2E cryptographic model, and iOS 26.0+ native client base (fully rebranded as Maxmini; original avatars, anime assets, and non-MIT optional dependencies excluded).
- **Excluded Dependencies**: `Strudel` (AGPL-3.0) and `elkjs` (EPL-2.0) are strictly excluded and verified absent by automated compliance gates.

## 3. yetone/alma-relay
- **Repository**: https://github.com/yetone/alma-relay
- **License**: MIT License
- **Usage in Maxmini**: Dual-deployment zero-knowledge E2E relay design (`services/maxmini-relay`), supporting both self-hosted Docker and Cloudflare Workers Durable Objects with WebSocket Hibernation.

## 4. Jakubantalik/Libraries.dev — ThinkingOrbsKit
- **Repository**: https://github.com/Jakubantalik/Libraries.dev
- **Reference Commit**: `3ea7a872c6`
- **License**: MIT License
- **Usage in Maxmini**: Nine-state dot-matrix thinking orb animation system (`ThinkingOrbsKit`) for Sunny status headers and active workbench sub-task rows in the iOS 26.0+ client.

## 5. Jakubantalik/Libraries.dev — DistortionWavesKit
- **Repository**: https://github.com/Jakubantalik/Libraries.dev
- **Reference Commit**: `3ea7a872c6`
- **License**: MIT License
- **Usage in Maxmini**: Metal distortion wave transition effect (`DistortionWavesKit`) for iOS 26.0+ transitions and opaque approval card surfaces.

---

## 6. github.com/egoist/mygo (v0.7.4, MIT) & Windows Desktop Runtime
- **Repository**: https://github.com/egoist/mygo (synced via `yetone/alma@2cdc8866e5/desktop-native/third_party/mygo`)
- **License**: MIT License (`Copyright (c) 2026 MyGo contributors`)
- **Permissive Transitive Dependencies**: `github.com/ebitengine/purego` (Apache-2.0), `github.com/go-text/typesetting` (BSD-3-Clause / Unlicense), `golang.org/x/*` (BSD-3-Clause), `github.com/hajimehoshi/go-mp3` (Apache-2.0), `github.com/jfreymuth/oggvorbis` (MIT), `github.com/tc-hib/winres` (MIT).
- **Usage in Maxmini**: Pure-Go `CGO_ENABLED=0` Direct3D 11 + DirectComposition native desktop shell (`apps/maxmini-desktop`, zero WebView2 processes), `ui/markdown` streaming fade engine, tray lifecycle, and atomic in-place update primitives.
- **Physically Stripped Components**: `gwlive_strudel` (AGPL-3.0), `m2_bm.js.gz` / `elkjs` (EPL-2.0), `github.com/dop251/goja`, `pol_twemoji` (CC-BY 4.0), `mascot*`, and all Alma branding/telemetry assets are physically excluded and enforced by `scripts/compliance-check.mjs`.

---

## 7. nicobailon/pi-web-access (MIT — Design Reference for Pluggable Search & SSRF Guard)
- **Repository**: https://github.com/nicobailon/pi-web-access
- **License**: MIT License
- **Usage in Maxmini**: Architectural design reference for Maxmini's pluggable `pi`-style `SearchPluginRegistry`, multi-provider fallback chains, structured search citation contracts, and SSRF-protected `web_fetch` (`packages/maxmini-host/src/search/`), defaulting to Option 1 zero-fee local MCP/Magpie search to bypass hosted 402 limits.

---

## 8. yetone/magpie (MIT — Model Catalog, Provider Sheet & Routing Group Architecture)
- **Upstream**: https://github.com/yetone/magpie
- **License**: MIT License
- **Copyright**: Copyright (c) 2026 yetone
- **Source port**: v0.1.7612 `internal/catalog/catalog.go:3367-3414` → `packages/maxmini-host/src/vendor-upstream/magpie/effort.ts` (Go to TypeScript, with Sunny off/none normalization). Full MIT text: `dist/licenses/MAGPIE-LICENSE`; source and archive digests in `UPSTREAM_MANIFEST.json`.
- **Usage in Sunny**: Architectural & interaction design for model catalog normalization, provider model-selection sheets, per-model capability overrides, and `group/*` failover routing groups (implemented in pure TypeScript / Go / SwiftUI with zero embedded JS VM dependencies).

---

## Clean-Room & Exclusion Policy
- **Zero Proprietary Code**: Maxmini contains **zero source code, binaries, schemas, or assets** from proprietary or non-commercial repositories (including `challmy/Sharkode`, licensed under Personal Non-Commercial License v1.0). All frame-epoch geometry guards (`epochId`), ordered non-replayable input acknowledgments (`InputAckLane`), and IME pre-edit protocols in Maxmini are independently designed and implemented from scratch.
- **Zero Copyleft Contamination**: No AGPL-3.0 (`Strudel`) or EPL-2.0 (`elkjs`) packages or source files are included.
