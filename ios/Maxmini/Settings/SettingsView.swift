import SwiftUI

struct SettingsView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    private var enabledUtilityFeatureCount: Int {
        let f = store.utilityConfig.features
        return [f.autoTitle, f.promptOptimize, f.promptGenerate, f.quickSuggestions,
                f.sessionSummary, f.dictationPolish, f.liveTranslate, f.toolGroupSummary,
                f.gitCommitAndSlug, f.memoryAndSkillExtract].filter { $0 }.count
    }

    var body: some View {
        @Bindable var app = store

        NavigationStack {
            List {
                Section {
                    HStack(spacing: 14) {
                        PersonaAvatarView(size: 52, activity: store.personaActivity)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Maxmini · Sunny")
                                .font(.headline)
                            Text(store.routeKind.label)
                                .font(.caption)
                                .foregroundStyle(MaxminiPalette.iceBlue)
                            Text("iOS 26.0+ SideStore 1-App-ID Edition")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .padding(.vertical, 4)
                }

                Section {
                    Picker("Appearance", selection: $app.appearanceMode) {
                        ForEach(AppAppearanceMode.allCases, id: \.self) { mode in
                            Text(mode.label).tag(mode)
                        }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("settings.picker.appearance")

                    Toggle(isOn: $app.marqueeOnSunnyThinking) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Sunny 思考与流式输出跑马灯")
                                .font(.subheadline.weight(.medium))
                            Text("仅在 Sunny 思考、流式生成或 AI 改写提示词时柔和亮起")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .tint(MaxminiPalette.iceBlue)
                    .accessibilityIdentifier("settings.toggle.marqueeSunnyThinking")

                    Toggle(isOn: $app.marqueeOnVoiceListening) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("语音聆听跑马灯")
                                .font(.subheadline.weight(.medium))
                            Text("仅在麦克风听写录音瞬间亮起，关闭后仅保留麦克风态")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .tint(MaxminiPalette.listeningGreen)
                    .accessibilityIdentifier("settings.toggle.marqueeVoiceListening")
                } header: {
                    Text("外观与动效 · Appearance & Effects")
                } footer: {
                    Text("静止与浏览页面时跑马灯始终彻底隐藏（零常驻光效、零着色器耗电），活跃瞬间结束后立即平滑淡出。")
                }

                Section("Models & Intelligence") {
                    NavigationLink {
                        UtilityModelSettingsView()
                            .environment(store)
                    } label: {
                        LabeledContent("Utility Model (\(enabledUtilityFeatureCount)/10)") {
                            Text(store.utilityConfig.model)
                                .font(.caption.monospaced())
                                .foregroundStyle(MaxminiPalette.iceBlue)
                        }
                    }
                    .accessibilityIdentifier("settings.nav.utilityModel")

                    LabeledContent("Active Utility Suite") {
                        Text(store.utilityConfig.effectiveMode ?? "local-fallback")
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                    }
                }

                Section("Host Capabilities & Decoupled Updates") {
                    NavigationLink {
                        DynamicCapabilitiesView()
                            .environment(store)
                    } label: {
                        LabeledContent("Dynamic Host Modules") {
                            Text("\(store.dynamicModules.count) modules · Host v\(store.hostVersion)")
                                .font(.caption)
                                .foregroundStyle(MaxminiPalette.iceBlue)
                        }
                    }
                    .accessibilityIdentifier("settings.nav.dynamicModules")

                    LabeledContent("Release Tracks") {
                        Text("\(store.releaseTracks.hostTrack) / \(store.releaseTracks.iosTrack)")
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                    }
                }

                Section("AI Agent 一键配置（推荐）") {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("把完整配置指令交给电脑上的 Claude Code / Codex / Cursor / MiniMax Code，全自动完成宿主机安装与自检，无需手动填复杂参数。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        HStack(spacing: 10) {
                            Button {
                                store.copyAgentSetupPrompt()
                                store.showPairingSheet = true
                                dismiss()
                            } label: {
                                Label("复制 Prompt 并进入配对", systemImage: "doc.on.doc.fill")
                                    .font(.caption.weight(.semibold))
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(MaxminiPalette.iceBlue)

                            Button {
                                dismiss()
                                store.showPairingSheet = true
                            } label: {
                                Text("手动配置")
                                    .font(.caption.weight(.semibold))
                            }
                            .buttonStyle(.bordered)
                        }
                    }
                    .padding(.vertical, 4)
                }

                Section("Connection & Fallback Channels") {
                    Button {
                        dismiss()
                        store.showPairingSheet = true
                    } label: {
                        Label("Orbital Handshake (LAN Orbs / QR / 6-Digit Code)", systemImage: "sparkles.tv")
                    }

                    NavigationLink {
                        ChannelStatusView()
                            .environment(store)
                    } label: {
                        LabeledContent("Dual-Relay & WeChat Fallback") {
                            Text(store.routeKind == .disconnected ? "WeChat Standby" : "Dual-Path Active")
                                .font(.caption)
                                .foregroundStyle(MaxminiPalette.listeningGreen)
                        }
                    }
                }

                Section("Legal & Open Source") {
                    NavigationLink("Open Source Notices & Licenses") {
                        OpenSourceNoticesView()
                    }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                        .accessibilityIdentifier("settings.done")
                }
            }
        }
    }
}

struct ChannelStatusView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        List {
            Section("Primary Direct Native Channels (HedgedDial)") {
                LabeledContent("LAN Direct") {
                    Text(store.routeKind == .lanDirect ? "Active" : store.lanHostInput)
                        .font(.caption.monospaced())
                        .foregroundStyle(store.routeKind == .lanDirect ? MaxminiPalette.listeningGreen : .secondary)
                }
                LabeledContent("Primary VPS Relay") {
                    Text(store.pairingLink?.primaryRelayOrigin ?? "Not paired")
                        .font(.caption2.monospaced())
                        .foregroundStyle(store.routeKind == .primaryVPSRelay ? MaxminiPalette.listeningGreen : .secondary)
                }
                LabeledContent("Backup Workers Relay") {
                    Text(store.pairingLink?.backupRelayOrigin ?? "Not configured")
                        .font(.caption2.monospaced())
                        .foregroundStyle(store.routeKind == .backupWorkersRelay ? MaxminiPalette.listeningGreen : .secondary)
                }
            }

            Section {
                HStack(spacing: 10) {
                    Image(systemName: "message.badge.waveform.fill")
                        .foregroundStyle(MaxminiPalette.listeningGreen)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("WeChat Parallel Fallback")
                            .font(.subheadline.weight(.semibold))
                        Text("Remains available as a parallel backup channel to operate Sunny whenever both LAN and cloud relays are unreachable, with per-channel dedup and FIFO ordering.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                LabeledContent("Registered Fallback Outlets") {
                    Text(store.fallbackChannels.isEmpty ? "wechat_fallback" : store.fallbackChannels.joined(separator: ", "))
                        .font(.caption.monospaced())
                }
            } header: {
                Text("Parallel Backup Channel")
            }
        }
        .navigationTitle("Channels & Relays")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct OpenSourceNoticesView: View {
    var body: some View {
        List {
            Section("MiniMax-AI/minimax-code (v0.8.5)") {
                Text("License: MIT License (Harness, Bunny Coordinator, local-runtime-v2) & Apache-2.0 (sandbox-runtime).")
                    .font(.caption)
            }
            Section("yetone/alma & yetone/alma-relay") {
                Text("License: MIT License. Clean-room adapted iOS client architecture, StreamPacer/ProseFlow, PromptOptimizer, Utility Model mapping, and zero-knowledge relay design. Original branding, anime assets, and non-MIT optional dependencies are strictly excluded.")
                    .font(.caption)
            }
            Section("Jakubantalik/Libraries.dev — ThinkingOrbsKit") {
                Text("License: MIT License (Copyright © 2026 Jakub Antalik). Nine-state dot-matrix Canvas thinking orb animations.")
                    .font(.caption)
            }
            Section("Jakubantalik/Libraries.dev — DistortionWavesKit") {
                Text("License: MIT License (Copyright © 2026 Jakub Antalik). Metal refraction distortion wave card transitions.")
                    .font(.caption)
            }
            Section("Clean-Room & Zero Copyleft Policy") {
                Text("Maxmini contains zero proprietary non-commercial code and zero AGPL/EPL dependencies. All frame-epoch geometry guards (epochId) and InputAckLane protocols are independently authored.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .navigationTitle("Open Source Notices")
        .navigationBarTitleDisplayMode(.inline)
    }
}
