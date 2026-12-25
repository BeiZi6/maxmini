# Maxmini

**Maxmini** is a unified local-first AI steward (**Sunny**, backed by the open-source `MiniMax-AI/minimax-code` Harness & Bunny coordinator) and low-latency E2E remote desktop system, targeting **Windows 11** first-launch host services and a native **iOS 26.0+ Liquid Glass** client distributed via **SideStore**.

## Monorepo Layout

- `protocol/`: Shared cross-platform JSON Schemas & TypeScript types (`bunny-api.schema.json`, `screen-ws.schema.json`, `e2e-relay.schema.json`, `types.ts`), including the explicit Alma-to-Maxmini mobile feature route mapping.
- `packages/maxmini-host/`: Windows 11-first host daemon (TypeScript / Node >= 22) providing:
  - Isolated `bunny.sqlite` (15-table contract) bridge + dedicated sidecar `maxmini-host.sqlite`.
  - `WorkbenchProjector`: bilingual `context.md` extraction (`Latest Progress` / `最新进展`, `Suggested Next Steps` / `推进建议`), `In progress` nested task tree & `No recent activity` compact list, plus `/ws/bunny/events` incremental deltas.
  - `MaxminiRealtimeOutlet`: per-channel durable tri-state ledger (`pending | sent | failed`), `(sessionId, turnId, channelId)` FIFO `TurnChannelQueue` barrier eliminating mid-turn vs `main_turn_ended` races, and `typing.{start, renew, finally end}` state machine (`endTurn` contract).
  - `im-outlets/wechat.ts`: parallel high-availability WeChat fallback channel with per-`chatId` ordering, 8s `AbortController` CDN timeout + retry, 2.0s image+text short-window merge, and sanitized error passthrough.
  - `__maxmini_e2e__` X25519 + HKDF-SHA256 + AES-256-GCM handshake and dual-relay host agent (`relay-agent.ts`).
- `services/maxmini-relay/`: Zero-knowledge E2E relay supporting both self-hosted Docker (`127.0.0.1:18787` + Caddyfile template) and Cloudflare Workers Durable Objects.
- `scripts/`: Persona asset pipeline (`import-persona-assets.py` exporting `512×512` `PersonaPrimaryAvatar` & `1024×1024` opaque `AppIcon` from the `213,556 bytes` `1166×1167` source), SideStore release updater, and compliance gate (`compliance-check.mjs`).
- `sidestore/`: SideStore distribution source template preserving `appPermissions: { entitlements, privacy }`.
- `.github/workflows/build-sidestore-ipa.yml`: macOS Runner CI pipeline for single-App-ID unsigned SideStore `.ipa` builds.

## Quick Start (Windows 11 Isolated Local Verification)

```powershell
pnpm install
pnpm run typecheck
pnpm run test
pnpm run compliance
```

## M2 Handoff Engineering Guardrails

1. **DistortionWave Approval Card Boundary**: Approval cards entering `DistortionWave` MUST keep an opaque card body; place `.buttonStyle(.glassProminent)` / `.glass` buttons only in an outer `.overlay` outside `DistortionWave` (never nest `.glassEffect` or UIKit views inside `DistortionWave`).
2. **SideStore `source.json` Validation**: Preserve `appPermissions: { entitlements, privacy }`; do not run legacy `sidestore-source-types/schema.json` with `additionalProperties: false` as a blocking gate against `appPermissions`.
3. **Swift Thermal State Comparison**: `ProcessInfo.ThermalState` is not `Comparable`; always use `.rawValue >= ProcessInfo.ThermalState.serious.rawValue` or `switch`.
4. **Field & Asset Conventions**: Outbound turn completion flag is `endTurn` everywhere; primary avatar source specification is `213,556 bytes` (`1166×1167`).
