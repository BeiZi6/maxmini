# Maxmini iOS 26.0+ Native Client (SideStore 1-App-ID Edition)

Clean-room / cleanly forked iOS 26.0+ SwiftUI native client for **Maxmini** (steward: **Sunny**), built for free personal Apple ID SideStore installation (single App ID `app.maxmini`, empty `MaxminiSideStore.entitlements`).

## Architecture & Key Modules
- `project.yml`: XcodeGen manifest targeting `iOS 26.0+`, linking MIT `ThinkingOrbsKit` & `DistortionWavesKit` from `Jakubantalik/Libraries.dev`.
- `Maxmini/Shaders/MarqueeGlow.metal` & `Design/MarqueeBorderModifier.swift`: 120Hz SDF marquee border shader (zero smoothstep UB, outset non-empty pixel canvas, thermal & `ReduceMotion` guards).
- `Maxmini/Design/`: Pure iOS 26 Liquid Glass floating Chrome (`GlassEffectContainer`, `.glassEffect`, `ConcentricRectangle`, `ReduceTransparency` fallback), `PersonaAvatarView` (silver-haired blue-eyed `PersonaPrimaryAvatar`), `SunnyOrbBridge` (9-state `ThinkingOrbsKit`), and `DistortionWaveCards` (3 opaque non-UIKit scenes with outer `.overlay` glass controls).
- `Maxmini/Workbench/WorkbenchView.swift`: "My items" two-group (`In progress` / `No recent activity`) 4-layer opaque card hierarchy with recessed 1pt curved subtask tree trunk & deliverable previews.
- `Maxmini/Chat/`: Direct Sunny chat over LAN / `__maxmini_e2e__` dual relay, `ProseFlowView` + `StreamPacer` 120Hz soft streaming fade, `PromptOptimizer` (optimize + 1-click Undo + generate), auto/regenerate title, quick suggestions, session summarize/compact, live translate, and `VoiceInputSheet` with dictation polish.
- `Maxmini/Workspace/WorkspaceHubView.swift`: Deliverables, host files, AI Git commit & branch slug generator, memory/skill extraction & bash risk check, and host terminal.
- `Maxmini/Desktop/RemoteDesktopView.swift`: `WS /ws/screen` remote desktop surface with `epochId` guard, `InputAckLane`, `secdesk` indicator, and floating Liquid Glass `ScreenPIPCard`.
- `Maxmini/Settings/`: QR / `maxmini://connect` pairing, independent `UtilityModelSettingsView`, `ChannelStatusView` (LAN / VPS Relay / Cloudflare Relay / WeChat parallel fallback), and `OpenSourceNoticesView`.
