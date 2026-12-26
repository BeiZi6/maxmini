import DistortionWavesKit
import SwiftUI

/// Fixed-height (308pt) full-bleed Chinese Sunny Status Card inside its matching rounded sheet.
/// Both overview and working-state faces share identical full-height geometry (zero white-box gap,
/// zero height jump on DistortionWave flip, zero hardcoded English debug jargon).
struct StewardStatusWaveCard: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var onClose: (() -> Void)? = nil
    var onOpenUsage: (() -> Void)? = nil
    @State private var showAgreements = false
    @State private var waveTrigger = false

    private var connectionSubtitle: String {
        if store.routeKind == .disconnected {
            return "未连接宿主机"
        }
        let host = store.hostDisplayName.trimmingCharacters(in: .whitespacesAndNewlines)
        return host.isEmpty ? store.routeKind.label : "\(store.routeKind.label) · \(host)"
    }

    private var primaryModelSummary: String {
        if let m = store.runtimeConfig?.model, !m.isEmpty {
            return m
        }
        if let m = store.magpieStatus?.routedPrimaryModel, !m.isEmpty {
            return m
        }
        if let first = store.activeModels.first, !first.isEmpty {
            return first
        }
        return store.routeKind == .disconnected ? "未连接" : "宿主机自动托管"
    }

    private var magpieSummary: String {
        guard let mag = store.magpieStatus else {
            return store.routeKind == .disconnected ? "待连接" : "宿主机托管"
        }
        return mag.online ? "本机 Magpie 已接入" : (mag.detected ? "Magpie 未启动" : "宿主机直连")
    }

    private var quotaSummary: String {
        if let pool = store.usageSummary?.quotaPools.first {
            return String(format: "剩余 %.0f%%", pool.remainingPercent)
        }
        if let today = store.usageSummary?.windows.today, today.totalTokens > 0 {
            return "今日 \(UsageFormatters.compactTokens(today.totalTokens))"
        }
        return "查看明细"
    }

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Group {
                if reduceMotion {
                    ZStack {
                        if showAgreements {
                            agreementsFace
                        } else {
                            overviewFace
                        }
                    }
                    .animation(MotionTokens.reducedFade, value: showAgreements)
                } else {
                    DistortionWave(
                        toggle: $waveTrigger,
                        config: WaveConfig(
                            duration: 0.72,
                            displacement: 18,
                            bandWidth: 0.16,
                            chromatic: 0.35
                        )
                    ) {
                        overviewFace
                    } second: {
                        agreementsFace
                    }
                    .onChange(of: showAgreements) { _, newValue in
                        if waveTrigger != newValue {
                            waveTrigger = newValue
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            if let onClose {
                Button {
                    SunnyHaptics.cardMorphClose()
                    onClose()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.Palette.foreground2)
                        .frame(width: 28, height: 28)
                        .background(Theme.Palette.secondary, in: Circle())
                }
                .buttonStyle(TactilePressableStyle(pressedScale: 0.92))
                .padding(.top, 18)
                .padding(.trailing, 18)
                .accessibilityIdentifier("steward.status.close")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.Personal.glass)
        .accessibilityIdentifier("steward.status.card")
    }

    private var overviewFace: some View {
        VStack(alignment: .leading, spacing: 14) {
            // Header row
            HStack(spacing: 12) {
                Button {
                    flipCard()
                } label: {
                    PersonaAvatarView(size: 48, activity: store.personaActivity)
                }
                .buttonStyle(.plain)

                VStack(alignment: .leading, spacing: 4) {
                    Text("Sunny")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(Theme.Text.primary)
                    HStack(spacing: 6) {
                        Circle()
                            .fill(store.routeKind == .disconnected ? Theme.Status.waiting : Theme.Status.done)
                            .frame(width: 6.5, height: 6.5)
                        Text(connectionSubtitle)
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundStyle(Theme.Palette.foreground2)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 36)
            }

            // Middle 3-column compact metric bay
            HStack(spacing: 8) {
                metricCell(title: "主模型", value: compactModelName(primaryModelSummary))
                metricCell(title: "路由状态", value: magpieSummary)
                Button {
                    SunnyHaptics.crystallineTick()
                    onOpenUsage?()
                } label: {
                    metricCell(title: "额度用量", value: quotaSummary, interactive: true)
                }
                .buttonStyle(TactilePressableStyle(pressedScale: 0.96))
            }

            // Quiet running summary strip
            HStack(spacing: 8) {
                Image(systemName: store.personaActivity.isMarqueeActive ? "sparkles" : "checkmark.circle")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(store.personaActivity.isMarqueeActive ? Theme.Status.waiting : Theme.Status.done)
                Text(statusSummaryLine)
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.Palette.foreground2)
                    .lineLimit(2)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

            Spacer(minLength: 0)

            // Bottom action button (exact 42pt height, matches back face)
            Button {
                flipCard()
            } label: {
                HStack(spacing: 6) {
                    Text("查看当前工作状态约定")
                        .font(.system(size: 13.5, weight: .medium))
                    if !store.workingState.isEmpty {
                        Text("· \(store.workingState.count)")
                            .font(.system(size: 12, weight: .semibold))
                            .monospacedDigit()
                            .foregroundStyle(Theme.Text.secondary)
                    }
                }
                .foregroundStyle(Theme.Text.primary)
                .frame(maxWidth: .infinity)
                .frame(height: 42)
                .background(Theme.Palette.muted, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(TactilePressableStyle(pressedScale: 0.98))
            .accessibilityIdentifier("steward.status.flipToDetails")
        }
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Theme.Personal.glass)
    }

    private var agreementsFace: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                PersonaAvatarView(size: 36, activity: store.personaActivity)
                VStack(alignment: .leading, spacing: 2) {
                    Text("当前工作状态约定")
                        .font(.system(size: 15.5, weight: .semibold))
                        .foregroundStyle(Theme.Text.primary)
                    Text("主模型与辅助工具均由宿主机统一托管")
                        .font(.system(size: 11.5))
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 36)
            }

            if store.workingState.isEmpty {
                VStack(spacing: 6) {
                    Spacer(minLength: 0)
                    Text("当前会话暂无额外约束约定，Sunny 正按默认工作台规范运行。")
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.Text.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 12)
                    Spacer(minLength: 0)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            } else {
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(store.workingState) { item in
                            HStack(alignment: .top, spacing: 8) {
                                Text(chineseKindLabel(item.kind))
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .foregroundStyle(Theme.Palette.foreground2)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2.5)
                                    .background(Theme.Palette.secondary, in: Capsule())
                                Text(item.content)
                                    .font(.system(size: 12.5))
                                    .foregroundStyle(Theme.Text.primary)
                                    .fixedSize(horizontal: false, vertical: true)
                                Spacer(minLength: 0)
                            }
                        }
                    }
                    .padding(12)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }

            Button {
                flipCard()
            } label: {
                Text("返回状态概览")
                    .font(.system(size: 13.5, weight: .medium))
                    .foregroundStyle(Theme.Text.primary)
                    .frame(maxWidth: .infinity)
                    .frame(height: 42)
                    .background(Theme.Palette.muted, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(TactilePressableStyle(pressedScale: 0.98))
            .accessibilityIdentifier("steward.status.flipToOverview")
        }
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Theme.Personal.glass)
    }

    private var statusSummaryLine: String {
        let running = store.workbench.inProgressSpaces.reduce(0) { $0 + $1.runningCount }
        if running > 0 {
            return "当前有 \(running) 个后台子任务正在推进 · 支持自动判档思考"
        }
        if store.routeKind == .disconnected {
            return "尚未连接到电脑端宿主机，配对后即可同步真实事项与对话。"
        }
        return "\(store.personaActivity.localizedLabel) · 思考档位：\(store.selectedEffort.chineseLabel)"
    }

    private func metricCell(title: String, value: String, interactive: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 3) {
                Text(title)
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(Theme.Text.secondary)
                if interactive {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 8.5, weight: .semibold))
                        .foregroundStyle(Theme.Text.secondary)
                }
            }
            Text(value)
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
                .minimumScaleFactor(0.82)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 10)
        .padding(.vertical, 9)
        .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
    }

    private func compactModelName(_ raw: String) -> String {
        if let slash = raw.lastIndex(of: "/") {
            return String(raw[raw.index(after: slash)...])
        }
        return raw
    }

    private func chineseKindLabel(_ raw: String) -> String {
        switch raw.lowercased() {
        case "constraint": return "约束"
        case "correction": return "纠偏"
        case "preference": return "偏好"
        case "decision": return "决策"
        case "open_question": return "待办"
        case "context_gap": return "补充"
        default: return "约定"
        }
    }

    private func flipCard() {
        if showAgreements {
            SunnyHaptics.cardMorphClose()
        } else {
            SunnyHaptics.cardMorphOpen()
        }
        showAgreements.toggle()
        if !reduceMotion {
            waveTrigger.toggle()
        }
    }
}

/// Interactive Wave Card for Task Space Detail & Deliverables.
struct SpaceDetailWaveCard: View {
    let space: SpaceWorkbenchCardDTO
    let onOpenChat: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showArtifacts = false
    @State private var waveTrigger = false

    var body: some View {
        Group {
            if reduceMotion {
                if showArtifacts {
                    artifactsFace
                } else {
                    summaryFace
                }
            } else {
                DistortionWave(
                    toggle: $waveTrigger,
                    config: WaveConfig(duration: 0.72, displacement: 20, bandWidth: 0.16, chromatic: 0.35)
                ) {
                    summaryFace
                } second: {
                    artifactsFace
                }
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .stroke(Theme.Personal.glassEdge, lineWidth: 0.5)
        )
    }

    private var summaryFace: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(space.name)
                    .font(.headline)
                    .foregroundStyle(Theme.Text.primary)
                Spacer()
                Text("\(space.runningCount) 运行中")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Theme.Status.done)
            }
            Text(space.latestProgress.isEmpty ? "暂无最新进展" : space.latestProgress)
                .font(.subheadline)
                .foregroundStyle(Theme.Palette.foreground2)
                .lineLimit(3)
            HStack(spacing: 8) {
                Button("进入对话", action: onOpenChat)
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.Palette.primary)
                Button("交付物") {
                    SunnyHaptics.cardMorphOpen()
                    showArtifacts = true
                    if !reduceMotion { waveTrigger.toggle() }
                }
                .buttonStyle(.bordered)
            }
        }
        .padding(16)
        .background(Theme.Personal.glass)
    }

    private var artifactsFace: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("交付物清单")
                    .font(.headline)
                    .foregroundStyle(Theme.Text.primary)
                Spacer()
                Button("返回") {
                    SunnyHaptics.cardMorphClose()
                    showArtifacts = false
                    if !reduceMotion { waveTrigger.toggle() }
                }
                .font(.caption.weight(.medium))
            }
            let deliverables = space.activeTasks.compactMap(\.latestArtifact)
            if deliverables.isEmpty {
                Text("该事项暂未产生交付物。")
                    .font(.caption)
                    .foregroundStyle(Theme.Text.secondary)
            } else {
                ForEach(deliverables, id: \.self) { name in
                    Label(name, systemImage: "doc.text")
                        .font(.caption)
                        .foregroundStyle(Theme.Text.primary)
                }
            }
        }
        .padding(16)
        .background(Theme.Personal.glass)
    }
}
