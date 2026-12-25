import SwiftUI
import UIKit

/// Rich bilingual UI audit fixture activated STRICTLY by `--ui-audit-fixture` launch argument.
/// Production app launches never execute this code path.
@MainActor
enum UIAuditFixture {
    static func apply(to store: AppStore, arguments: [String]) {
        store.isUIAuditFixtureMode = true
        store.routeKind = .lanDirect
        store.hostDisplayName = "Windows 11 Studio"
        store.lanHostInput = "http://192.168.1.42:18788"
        store.hostVersion = "0.3.0"
        store.hostProtocolVersion = 2
        store.hostMinClientProtocolVersion = 1
        store.compatibilityStatus = .compatible(hostVersion: "0.3.0")
        store.hostCapabilities = [
            "bunny.workbench.v2",
            "utility.suite.10",
            "screen.h265.epoch",
            "screen.curtain.watchdog",
            "relay.dual.e2e",
            "wechat.fallback.parallel",
            "dynamic.modules.v1"
        ]
        store.activeModels = ["gemini-4-neon", "gemini-4-carbon"]
        store.fallbackChannels = ["wechat_fallback"]
        store.personaActivity = .idle
        store.hasCompletedOnboarding = true
        store.conversationTitle = "Maxmini iOS 26 视觉审计与远程桌面"

        if let link = MaxminiPairingLink.parse("maxmini://connect?u=https%3A%2F%2Frelay.maxmini.example&b=https%3A%2F%2Fbackup-relay.maxmini.example&id=studio-win11&k=dGVzdGtleTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ1Ng&lan=http%3A%2F%2F192.168.1.42%3A18788") {
            store.pairingLink = link
        }

        // Marquee switch launch overrides (default both ON unless explicitly overridden)
        if let val = argValue(after: "--ui-audit-marquee-thinking", in: arguments) {
            store.marqueeOnSunnyThinking = (val != "off")
        } else {
            store.marqueeOnSunnyThinking = true
        }
        if let val = argValue(after: "--ui-audit-marquee-voice", in: arguments) {
            store.marqueeOnVoiceListening = (val != "off")
        } else {
            store.marqueeOnVoiceListening = true
        }

        // Appearance override
        if let mode = argValue(after: "--ui-audit-appearance", in: arguments) {
            switch mode.lowercased() {
            case "light": store.appearanceMode = .light
            case "system": store.appearanceMode = .system
            default: store.appearanceMode = .dark
            }
        } else {
            store.appearanceMode = .dark
        }

        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)

        // 1. Rich Workbench matching reference screenshot hierarchy
        store.workbench = WorkbenchSnapshotDTO(
            inProgressSpaces: [
                SpaceWorkbenchCardDTO(
                    spaceId: "audit_space_learning",
                    name: "数学和英语学习系统",
                    goal: "将本地旧版题库与 AI 教练在 main 分支合并联调。",
                    uiColor: "#38BDF8",
                    latestProgress: "两科正在本地 main 合并旧版与 AI 教练并联调。",
                    suggestedNextSteps: "核验英语听力评分接口\n合并数学错题本索引",
                    totalTaskCount: 12,
                    runningCount: 2,
                    awaitingCount: 0,
                    endedCount: 10,
                    activeTasks: [
                        ActiveTaskNodeDTO(
                            sessionId: "audit_task_en_merge",
                            assignerSessionId: "bunny_main_session",
                            title: "英语学习系统 main 分支合并",
                            state: "running",
                            orbState: .weaving,
                            model: "gemini-4-neon",
                            workspaceDir: "D:/Projects/study-en",
                            latestDeliverableName: nil,
                            updatedAtMs: nowMs
                        ),
                        ActiveTaskNodeDTO(
                            sessionId: "audit_task_math_merge",
                            assignerSessionId: "bunny_main_session",
                            title: "数学学习系统 main 分支合并",
                            state: "running",
                            orbState: .working,
                            model: "gemini-4-neon",
                            workspaceDir: "D:/Projects/study-math",
                            latestDeliverableName: nil,
                            updatedAtMs: nowMs
                        )
                    ],
                    lastActivityAtMs: nowMs
                ),
                SpaceWorkbenchCardDTO(
                    spaceId: "audit_space_maxmini",
                    name: "Maxmini 与远程桌面 iOS 应用",
                    goal: "完成 iOS 26 真模拟器全页渲染测试、克制跑马灯开关与 Liquid Glass 细节打磨。",
                    uiColor: "#818CF8",
                    latestProgress: "六项决策与跑马灯独立开关已并入，真实 iOS 26 模拟器复截核验中。",
                    suggestedNextSteps: "审查 12 张高清真机截图\n确认亮暗双模式对比度",
                    totalTaskCount: 8,
                    runningCount: 1,
                    awaitingCount: 0,
                    endedCount: 6,
                    activeTasks: [
                        ActiveTaskNodeDTO(
                            sessionId: "audit_task_ios_ui",
                            assignerSessionId: "bunny_main_session",
                            title: "Maxmini 远程桌面 iOS 架构方案",
                            state: "running",
                            orbState: .composing,
                            model: "gemini-4-carbon",
                            workspaceDir: "D:/Projects/maxmini/ios",
                            latestDeliverableName: "Maxmini 完整技术架构与 Neon... .md",
                            updatedAtMs: nowMs
                        )
                    ],
                    lastActivityAtMs: nowMs - 600_000
                )
            ],
            inactiveSpaces: [
                SpaceCompactItemDTO(
                    spaceId: "audit_idle_wechat",
                    name: "Sunny 微信消息延迟",
                    uiColor: nil,
                    latestProgress: "send_to_user 即时推送与去重已完成验证。",
                    totalTaskCount: 1,
                    endedCount: 1,
                    lastActivityAtMs: nowMs - 180_000
                ),
                SpaceCompactItemDTO(
                    spaceId: "audit_idle_magpie",
                    name: "Sunny 与 Magpie 模型路由",
                    uiColor: nil,
                    latestProgress: "自动切换白名单与 429 回退已上线。",
                    totalTaskCount: 1,
                    endedCount: 1,
                    lastActivityAtMs: nowMs - 21_600_000
                ),
                SpaceCompactItemDTO(
                    spaceId: "audit_idle_voice",
                    name: "电脑录音与微信语音接收",
                    uiColor: nil,
                    latestProgress: "本地转写与语音润色链路通过回归测试。",
                    totalTaskCount: 1,
                    endedCount: 1,
                    lastActivityAtMs: nowMs - 21_600_000
                )
            ],
            asOfSeq: 42
        )

        // 2. Pending Permission Approval & ask_user Questionnaire
        let samplePermission = PendingPermissionDTO(
            requestId: "perm_audit_push",
            sessionId: "audit_task_ios_ui",
            spaceId: "audit_space_maxmini",
            fingerprint: "git.push.feat-ios-ui-visual-audit",
            toolName: "bash.execute (git push)",
            summary: "推送 feat/ios-ui-visual-audit 分支至 GitHub 远程并触发 macos-26 iOS 26 模拟器全页截图工作流（不触碰 main 分支）。",
            riskLevel: "high",
            createdAtMs: nowMs - 15_000
        )
        let sampleQuestionnaire = PendingQuestionnaireDTO(
            requestId: "ask_audit_visual_gate",
            agentName: "Sunny",
            sessionId: "audit_task_ios_ui",
            spaceId: "audit_space_maxmini",
            title: "视觉打磨与跑马灯策略确认",
            steps: [
                QuestionnaireStepDTO(
                    id: "step_marquee_policy",
                    question: "请选择 Sunny 思考与语音聆听时的跑马灯动效默认策略：",
                    selectionMode: "single",
                    options: [
                        QuestionnaireOptionDTO(
                            id: "opt_transient_both",
                            label: "静止态彻底隐藏，仅短暂活跃瞬间柔和亮起",
                            description: "支持在设置中分别关闭「Sunny 思考/流式」与「语音聆听」跑马灯。",
                            recommended: true
                        ),
                        QuestionnaireOptionDTO(
                            id: "opt_voice_only",
                            label: "仅语音聆听时显示微光，文字对话完全关闭",
                            description: "追求极致朴素的文字阅读体验，仅听写时提示麦克风活跃。",
                            recommended: false
                        ),
                        QuestionnaireOptionDTO(
                            id: "opt_all_off",
                            label: "默认全部关闭跑马灯流光",
                            description: "仅保留 ThinkingOrb 与系统原生交互反馈。",
                            recommended: false
                        )
                    ]
                )
            ],
            createdAtMs: nowMs - 10_000
        )
        store.pendingPermissions = [samplePermission]
        store.pendingQuestionnaires = [sampleQuestionnaire]

        // 3. Long bilingual Sunny Chat (triggers SmartScrollJumpButton cleanly)
        let chatState = argValue(after: "--ui-audit-chat-state", in: arguments) ?? "idle"
        store.messages = buildAuditMessages(nowMs: nowMs, streamingLast: chatState == "streaming")
        if chatState == "streaming" {
            store.personaActivity = .thinking
        } else if chatState == "optimizer" {
            store.auditPromptOptimizerPreview = true
        }

        // 4. All 10 Utility Model capabilities configured
        store.utilityConfig = UtilityModelConfigDTO(
            provider: "openai-compatible",
            model: "gpt-4o-mini",
            baseUrl: "https://api.example.com/v1",
            apiKeyEnvVar: "MAXMINI_UTILITY_API_KEY",
            thinkingMode: "minimal",
            timeoutMs: 12_000,
            translationOverride: .init(
                enabled: true,
                provider: "openai-compatible",
                model: "qwen-mt-turbo",
                baseUrl: "https://api.example.com/v1",
                apiKeyEnvVar: "MAXMINI_TRANSLATE_API_KEY"
            ),
            features: .allEnabled,
            updatedAtMs: nowMs,
            apiKeyConfigured: true,
            translationApiKeyConfigured: true,
            effectiveMode: "remote-model"
        )

        // 5. 3 Dynamic Capability Modules
        store.dynamicModules = AppStore.previewDynamicModules + [
            DynamicModuleDTO(
                moduleId: "desktop-screen-tuning",
                title: "Remote Desktop Encoder & Curtain",
                subtitle: "Tune H.265/H.264 target bitrate, single-cursor mode, and privacy curtain watchdog.",
                category: "Remote Desktop",
                icon: "display",
                version: "1.1.0",
                fields: [
                    DynamicFieldDTO(key: "hideHostCursor", label: "Unified Single Cursor (Hide Host Cursor)", kind: .boolean, value: .bool(true)),
                    DynamicFieldDTO(
                        key: "preferredCodec",
                        label: "Preferred Video Codec",
                        kind: .enumField,
                        value: .string("video/H265"),
                        options: [
                            DynamicFieldOptionDTO(value: "video/H265", label: "HEVC (H.265)"),
                            DynamicFieldOptionDTO(value: "video/H264", label: "AVC (H.264)"),
                            DynamicFieldOptionDTO(value: "image/jpeg", label: "Low-Latency JPEG")
                        ]
                    )
                ],
                actions: [
                    DynamicActionDTO(actionId: "recalibrate-dpi", label: "Recalibrate Display DPI", icon: "viewfinder", style: .secondary)
                ]
            )
        ]

        // 6. Workspace Deliverables & Host Files
        store.artifacts = [
            ArtifactRecordDTO(
                id: "art_arch",
                spaceId: "audit_space_maxmini",
                sessionId: "audit_task_ios_ui",
                turnId: "turn_10",
                name: "ARCHITECTURE_PLAN.md",
                path: "docs/ARCHITECTURE_PLAN.md",
                role: "deliverable",
                mimeType: "text/markdown",
                size: 45_517,
                deliveredAtMs: nowMs - 300_000
            ),
            ArtifactRecordDTO(
                id: "art_util",
                spaceId: "audit_space_maxmini",
                sessionId: "audit_task_ios_ui",
                turnId: "turn_11",
                name: "ALMA_UTILITY_MODELS_INVENTORY.md",
                path: "docs/ALMA_UTILITY_MODELS_INVENTORY.md",
                role: "deliverable",
                mimeType: "text/markdown",
                size: 8_420,
                deliveredAtMs: nowMs - 120_000
            ),
            ArtifactRecordDTO(
                id: "art_ipa",
                spaceId: "audit_space_maxmini",
                sessionId: "audit_task_ios_ui",
                turnId: "turn_12",
                name: "Maxmini-SideStore.ipa",
                path: "build/Maxmini-SideStore.ipa",
                role: "deliverable",
                mimeType: "application/octet-stream",
                size: 6_840_210,
                deliveredAtMs: nowMs - 30_000
            )
        ]
        store.hostFiles = [
            HostFileEntryDTO(name: "ios", kind: "dir"),
            HostFileEntryDTO(name: "packages", kind: "dir"),
            HostFileEntryDTO(name: "services", kind: "dir"),
            HostFileEntryDTO(name: "protocol", kind: "dir"),
            HostFileEntryDTO(name: "README.md", kind: "file"),
            HostFileEntryDTO(name: "package.json", kind: "file")
        ]

        // 7. Simulated LAN floating host orbs for Orbital Pairing
        store.auditSimulatedLanHosts = [
            DiscoveredLanHost(
                id: "lan_studio_win11",
                name: "Studio-Win11",
                hostAddress: "192.168.1.42",
                port: 18788,
                hostVersion: "0.3.0",
                protocolVersion: 2,
                deviceId: "studio-win11"
            ),
            DiscoveredLanHost(
                id: "lan_thinkpad",
                name: "Workstation-X1",
                hostAddress: "192.168.1.88",
                port: 18788,
                hostVersion: "0.3.0",
                protocolVersion: 2,
                deviceId: "workstation-x1"
            )
        ]

        // 8. Synthetic crisp 1920x1080 Windows 11 Desktop frame (zero black screen)
        store.screenStatus = ScreenStatusDTO(
            type: "status",
            epochId: 4,
            target: .init(kind: "display", id: 0, appName: "Windows 11 Studio", title: "Primary Display · 1920×1080"),
            sourceSize: .init(w: 1920, h: 1080, scale: 1.0),
            secureDesktop: false,
            cursorHiddenInStream: true,
            codecs: ["video/H265", "video/H264", "image/jpeg"],
            curtainActive: false,
            transport: "LAN Direct · H.265",
            fps: 60,
            quality: 92,
            rttMs: 12,
            secdeskReady: true
        )
        store.screenController.isConnected = true
        store.screenController.measuredFPS = 60
        store.screenController.rttMs = 12
        store.screenController.transportLabel = "LAN · H.265"
        store.screenController.frameEpochId = 4
        store.screenController.availableDisplays = [
            .init(kind: "display", id: 0, appName: "Display 1", title: "Primary Display · 1920×1080"),
            .init(kind: "display", id: 1, appName: "Display 2", title: "Studio Monitor · 2560×1440")
        ]
        store.screenController.availableWindows = [
            .init(kind: "window", id: 101, appName: "VS Code", title: "maxmini — MarqueeBorderModifier.swift"),
            .init(kind: "window", id: 102, appName: "Windows Terminal", title: "pwsh — pnpm run compliance")
        ]
        store.screenController.currentFrame = renderSyntheticDesktopFrame()

        // 9. Optional tab / sheet / overlay direct scenario routing for clean screenshots
        if let tab = argValue(after: "--ui-audit-tab", in: arguments) {
            switch tab {
            case "sunny": store.selectedTab = .sunny
            case "workspace": store.selectedTab = .workspace
            case "desktop": store.selectedTab = .desktop
            default: store.selectedTab = .workbench
            }
        }

        if let overlay = argValue(after: "--ui-audit-desktop-overlay", in: arguments), overlay == "magnifier-ime" {
            store.selectedTab = .desktop
            store.auditDesktopMagnifierDemo = true
            store.auditDesktopIMEDemo = true
        }

        if let sheet = argValue(after: "--ui-audit-sheet", in: arguments) {
            switch sheet {
            case "approval":
                store.activeApprovalSheet = samplePermission
            case "questionnaire":
                store.activeQuestionnaireSheet = sampleQuestionnaire
            case "pairing-idle":
                store.showPairingSheet = true
            case "pairing-shortcode":
                store.auditInitialShortCode = "4829"
                store.auditExpandManualPairing = true
                store.showPairingSheet = true
            case "voice-listening":
                store.selectedTab = .sunny
                store.auditVoiceListeningActive = true
                store.showVoiceInputSheet = true
            case "settings":
                store.showSettingsSheet = true
            default:
                break
            }
        }
    }

    private static func argValue(after flag: String, in args: [String]) -> String? {
        guard let idx = args.firstIndex(of: flag), idx + 1 < args.count else { return nil }
        return args[idx + 1]
    }

    private static func buildAuditMessages(nowMs: Int64, streamingLast: Bool) -> [ChatMessageItem] {
        var list: [ChatMessageItem] = [
            ChatMessageItem(
                id: "audit_msg_1",
                role: "user",
                stewardName: "Maxmini",
                markdown: "Sunny，请帮我核对 Maxmini iOS 26 端的视觉层级与跑马灯克制规范，确保静止阅读态绝对干净无常驻光效。",
                isStreaming: false,
                thinkingSummary: nil,
                toolGroupLabel: nil,
                translatedMarkdown: nil,
                suggestions: [],
                createdAtMs: nowMs - 420_000
            ),
            ChatMessageItem(
                id: "audit_msg_2",
                role: "assistant",
                stewardName: "Sunny",
                markdown: """
                已完成全仓 `ios/Maxmini/` 逐文件审计，核心收敛项如下：

                1. **静止态零常驻跑马灯**：`MarqueeBorderModifier` 在非活跃态彻底卸载 `TimelineView` 与 Metal 着色器（`opacity == 0`），避免空闲页面挂着发光边框。
                2. **独立动效开关**：在设置页「外观与动效」新增「Sunny 思考与流式输出跑马灯」与「语音聆听跑马灯」两项持久化开关，关闭后即使处于思考或语音聆听状态也保持零跑马灯光效。
                3. **亮暗双模式自适应色板**：`MaxminiPalette` 改为动态语义色，暗色还原深炭灰参考图，亮色采用苹果原生中性白/浅灰层级与高对比度强调色。

                ```swift
                .maxminiMarqueeGlow(
                    activity: isStreaming ? .thinking : .idle,
                    isEnabled: store.marqueeOnSunnyThinking,
                    cornerRadius: 24
                )
                ```
                """,
                isStreaming: false,
                thinkingSummary: "Audited 6 MarqueeGlow call sites, LiquidGlassChrome contrast ratios, and WorkbenchView card spacing.",
                toolGroupLabel: "Inspected 14 SwiftUI views & 1 Metal shader",
                translatedMarkdown: nil,
                suggestions: [],
                createdAtMs: nowMs - 360_000
            ),
            ChatMessageItem(
                id: "audit_msg_3",
                role: "user",
                stewardName: "Maxmini",
                markdown: "很好，请把远程桌面帧同步（epochId）与长对话智能滚动按钮（SmartScrollJumpButton）的验收要点也汇总成一份检查清单。",
                isStreaming: false,
                thinkingSummary: nil,
                toolGroupLabel: nil,
                translatedMarkdown: nil,
                suggestions: [],
                createdAtMs: nowMs - 180_000
            ),
            ChatMessageItem(
                id: "audit_msg_4",
                role: "assistant",
                stewardName: "Sunny",
                markdown: """
                ### 端到端真模拟器验收清单（iOS 26 Simulator）

                - **工作台（My items）**：逐像素对标四层卡片、`1pt` 左侧树干线与 `Ended · N ›` 折叠条，无多余噪音按钮。
                - **智能滚动按钮（`↑` / `↓`）**：长回复溢出视口时于输入框正上方浮现；单击 `↑` 精准跳回当前回复开头，双击 `↑` 一键回顶，单击 `↓` 直达底部并恢复自动跟随。
                - **远程桌面高精控制**：
                  - 单光标模式隐藏宿主机原生光标，杜绝双光标重影；
                  - 长按唤出 `2.6×` 十字准星放大镜，支持双指捏合缩放 `1×–4×`；
                  - 软键盘中文预编辑槽按整词提交 Unicode，避免逐键拼音乱码。

                ```json
                {
                  "type": "input_ack",
                  "seq": 42,
                  "ok": true,
                  "currentEpochId": 4,
                  "rttMs": 12
                }
                ```

                接下来可在真模拟器运行 `MaxminiUITests`，自动导出全部 12+ 张高清 PNG 截图并进行逐张视觉复核。
                """,
                isStreaming: streamingLast,
                thinkingSummary: streamingLast
                    ? "Streaming verification checklist & verifying MarqueeGlow unclipped outer halo on iOS 26 Metal renderer…"
                    : "Verified SmartScrollJumpButton thresholds and ScreenSessionController epochId guards.",
                toolGroupLabel: streamingLast ? "Generating iOS 26 Visual Audit Checklist…" : "Verified 10 utility tools & 3 dynamic host modules",
                translatedMarkdown: nil,
                suggestions: streamingLast ? [] : ["立即运行 iOS 26 模拟器截图", "检查暗色与亮色对比度", "打开远程桌面控制"],
                createdAtMs: nowMs - 30_000
            )
        ]
        return list
    }

    /// Renders a sharp, realistic 1920x1080 Windows 11 developer desktop frame for visual audit.
    static func renderSyntheticDesktopFrame() -> UIImage {
        let size = CGSize(width: 1920, height: 1080)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1.0
        format.opaque = true
        let renderer = UIGraphicsImageRenderer(size: size, format: format)
        return renderer.image { ctx in
            let cg = ctx.cgContext
            // Deep slate-blue Windows 11 Bloom-inspired backdrop
            let colors = [
                UIColor(red: 0.055, green: 0.095, blue: 0.175, alpha: 1.0).cgColor,
                UIColor(red: 0.085, green: 0.145, blue: 0.255, alpha: 1.0).cgColor,
                UIColor(red: 0.045, green: 0.070, blue: 0.125, alpha: 1.0).cgColor
            ] as CFArray
            if let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 0.5, 1]) {
                cg.drawLinearGradient(grad, start: .zero, end: CGPoint(x: size.width, y: size.height), options: [])
            }

            // Soft decorative wallpaper arc
            cg.setFillColor(UIColor(red: 0.22, green: 0.56, blue: 0.94, alpha: 0.16).cgColor)
            cg.fillEllipse(in: CGRect(x: 980, y: 120, width: 760, height: 760))
            cg.setFillColor(UIColor(red: 0.45, green: 0.38, blue: 0.95, alpha: 0.12).cgColor)
            cg.fillEllipse(in: CGRect(x: 1180, y: 260, width: 540, height: 540))

            // Primary IDE Window (VS Code / Maxmini Workspace)
            let winRect = CGRect(x: 96, y: 64, width: 1360, height: 860)
            let winPath = UIBezierPath(roundedRect: winRect, cornerRadius: 18)
            UIColor(red: 0.094, green: 0.102, blue: 0.125, alpha: 0.97).setFill()
            winPath.fill()
            UIColor.white.withAlphaComponent(0.14).setStroke()
            winPath.lineWidth = 2
            winPath.stroke()

            // Window Titlebar
            let titleBar = CGRect(x: winRect.minX, y: winRect.minY, width: winRect.width, height: 52)
            UIColor(red: 0.125, green: 0.135, blue: 0.165, alpha: 1.0).setFill()
            UIBezierPath(roundedRect: titleBar, byRoundingCorners: [.topLeft, .topRight], cornerRadii: CGSize(width: 18, height: 18)).fill()

            let titleAttrs: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: 21, weight: .semibold),
                .foregroundColor: UIColor.white.withAlphaComponent(0.90)
            ]
            "Maxmini Studio — MarqueeBorderModifier.swift (Windows 11 Host)".draw(at: CGPoint(x: winRect.minX + 28, y: winRect.minY + 13), withAttributes: titleAttrs)

            // Sidebar Explorer
            let sideRect = CGRect(x: winRect.minX, y: winRect.minY + 52, width: 290, height: winRect.height - 52)
            UIColor(red: 0.078, green: 0.085, blue: 0.105, alpha: 1.0).setFill()
            cg.fill(sideRect)

            let sideItems = [
                "EXPLORER · MAXMINI",
                "  ▾ ios/Maxmini",
                "      AppStore.swift",
                "      WorkbenchView.swift",
                "    ▸ Design/",
                "      MarqueeBorderModifier.swift",
                "      LiquidGlassChrome.swift",
                "    ▸ Chat/",
                "      SunnyChatView.swift",
                "      SmartScrollJumpButton.swift",
                "    ▸ Desktop/",
                "      RemoteDesktopView.swift"
            ]
            for (idx, line) in sideItems.enumerated() {
                let isSelected = line.contains("MarqueeBorderModifier")
                if isSelected {
                    UIColor(red: 0.22, green: 0.74, blue: 0.97, alpha: 0.18).setFill()
                    cg.fill(CGRect(x: sideRect.minX + 8, y: sideRect.minY + 22 + CGFloat(idx) * 38 - 4, width: sideRect.width - 16, height: 34))
                }
                let attrs: [NSAttributedString.Key: Any] = [
                    .font: UIFont.monospacedSystemFont(ofSize: idx == 0 ? 15 : 17, weight: isSelected ? .bold : .regular),
                    .foregroundColor: isSelected ? UIColor(red: 0.45, green: 0.85, blue: 1.0, alpha: 1.0) : UIColor.white.withAlphaComponent(idx == 0 ? 0.48 : 0.78)
                ]
                line.draw(at: CGPoint(x: sideRect.minX + 18, y: sideRect.minY + 22 + CGFloat(idx) * 38), withAttributes: attrs)
            }

            // Editor Code Lines
            let codeLines: [(String, UIColor)] = [
                ("01  import SwiftUI", UIColor(red: 0.65, green: 0.56, blue: 0.98, alpha: 1)),
                ("02  ", .clear),
                ("03  /// Restrained 120Hz SDF Marquee — zero glow when idle", UIColor(red: 0.48, green: 0.62, blue: 0.54, alpha: 1)),
                ("04  struct MarqueeBorderModifier: ViewModifier {", UIColor.white.withAlphaComponent(0.92)),
                ("05      let activity: PersonaActivityState", UIColor(red: 0.45, green: 0.83, blue: 0.99, alpha: 1)),
                ("06      let isEnabled: Bool", UIColor(red: 0.45, green: 0.83, blue: 0.99, alpha: 1)),
                ("07      var isEffectivelyActive: Bool {", UIColor.white.withAlphaComponent(0.90)),
                ("08          isEnabled && activity.isMarqueeActive", UIColor(red: 0.98, green: 0.78, blue: 0.38, alpha: 1)),
                ("09      }", UIColor.white.withAlphaComponent(0.90)),
                ("10  }", UIColor.white.withAlphaComponent(0.90)),
                ("11  ", .clear),
                ("12  // Maxmini Screen Stream: 1920x1080 @ 60fps · epochId #4", UIColor(red: 0.30, green: 0.85, blue: 0.66, alpha: 1)),
                ("13  // Unified Single Cursor · 2.6x Precision Lens Ready", UIColor(red: 0.30, green: 0.85, blue: 0.66, alpha: 1))
            ]
            let codeStartX = sideRect.maxX + 36
            let codeStartY = winRect.minY + 86
            for (i, pair) in codeLines.enumerated() {
                let attrs: [NSAttributedString.Key: Any] = [
                    .font: UIFont.monospacedSystemFont(ofSize: 22, weight: .medium),
                    .foregroundColor: pair.1
                ]
                pair.0.draw(at: CGPoint(x: codeStartX, y: codeStartY + CGFloat(i) * 38), withAttributes: attrs)
            }

            // Embedded Terminal Panel inside IDE
            let termRect = CGRect(x: sideRect.maxX + 20, y: winRect.maxY - 240, width: winRect.width - sideRect.width - 40, height: 218)
            UIColor(red: 0.055, green: 0.060, blue: 0.075, alpha: 1.0).setFill()
            UIBezierPath(roundedRect: termRect, cornerRadius: 12).fill()
            let termLines = [
                "PS D:\\Projects\\maxmini> pnpm run compliance",
                "[OK] 0 forbidden branding patterns · 0 secrets · 0 public IPs",
                "[OK] maxmini-host LAN _maxmini._tcp active · 60fps H.265 · 12ms RTT",
                "[OK] Waiting for Sunny remote instruction or Chinese IME input..."
            ]
            for (i, line) in termLines.enumerated() {
                let attrs: [NSAttributedString.Key: Any] = [
                    .font: UIFont.monospacedSystemFont(ofSize: 19, weight: .regular),
                    .foregroundColor: i == 0 ? UIColor.white : UIColor(red: 0.35, green: 0.86, blue: 0.68, alpha: 1)
                ]
                line.draw(at: CGPoint(x: termRect.minX + 20, y: termRect.minY + 22 + CGFloat(i) * 40), withAttributes: attrs)
            }

            // Secondary Floating Status Card on Right
            let cardRect = CGRect(x: 1500, y: 110, width: 340, height: 320)
            UIColor(red: 0.11, green: 0.12, blue: 0.15, alpha: 0.94).setFill()
            UIBezierPath(roundedRect: cardRect, cornerRadius: 18).fill()
            let cardTitle: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: 22, weight: .bold),
                .foregroundColor: UIColor.white
            ]
            "Sunny Host Monitor".draw(at: CGPoint(x: cardRect.minX + 24, y: cardRect.minY + 24), withAttributes: cardTitle)
            let stats = ["CPU: 14% · GPU: 9%", "Memory: 64 MB", "Relay: Tokyo + Workers", "Epoch: #4 (Synced)", "WeChat Fallback: Ready"]
            for (i, s) in stats.enumerated() {
                let attrs: [NSAttributedString.Key: Any] = [
                    .font: UIFont.monospacedSystemFont(ofSize: 18, weight: .medium),
                    .foregroundColor: UIColor.white.withAlphaComponent(0.78)
                ]
                s.draw(at: CGPoint(x: cardRect.minX + 24, y: cardRect.minY + 80 + CGFloat(i) * 42), withAttributes: attrs)
            }

            // Windows 11 Taskbar
            let barRect = CGRect(x: 0, y: size.height - 64, width: size.width, height: 64)
            UIColor(red: 0.08, green: 0.09, blue: 0.12, alpha: 0.96).setFill()
            cg.fill(barRect)
            for idx in 0..<6 {
                let iconRect = CGRect(x: 780 + idx * 62, y: Int(size.height) - 48, width: 34, height: 34)
                let col: UIColor = idx == 0 ? UIColor(red: 0.22, green: 0.74, blue: 0.97, alpha: 1) : UIColor.white.withAlphaComponent(0.24)
                col.setFill()
                UIBezierPath(roundedRect: iconRect, cornerRadius: 8).fill()
            }
            "07:55  2026/12/25".draw(
                at: CGPoint(x: size.width - 210, y: size.height - 42),
                withAttributes: [.font: UIFont.systemFont(ofSize: 18, weight: .medium), .foregroundColor: UIColor.white.withAlphaComponent(0.85)]
            )
        }
    }
}
