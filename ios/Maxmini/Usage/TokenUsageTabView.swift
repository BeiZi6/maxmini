import SwiftUI

/// Dedicated iOS 「用量」 Tab (5-Tab symmetrical dock): VoiceDotWave-heritage Particle Hero,
/// real-time sanitized Magpie Quota Pools, 5-dim Token Breakdown, Model/Provider ranking, and Context Fill.
struct TokenUsageTabView: View {
    @Environment(AppStore.self) private var store
    @State private var selectedWindow: Int = 0
    @State private var rankByProvider: Bool = false
    @State private var pulseToken: Int = 0

    private var isActiveTab: Bool { store.selectedTab == .usage }

    private var activeExtendedWindow: ExtendedUsageWindowDTO {
        if let dash = store.usageDashboard {
            switch selectedWindow {
            case 0: return dash.windows.today
            case 1: return dash.windows.week
            default: return dash.windows.days30
            }
        }
        let fallback: UsageWindowAggregateDTO?
        switch selectedWindow {
        case 0: fallback = store.usageSummary?.windows.today
        case 1: fallback = store.usageSummary?.windows.week
        default: fallback = store.usageSummary?.windows.days30
        }
        let f = fallback ?? UsageWindowAggregateDTO(inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, estimatedCostUsd: 0, turns: 0)
        let denom = max(1, f.inputTokens + f.cacheReadTokens)
        let hit = f.cacheReadTokens > 0 ? (Double(f.cacheReadTokens) / Double(denom)) * 100.0 : 0.0
        return ExtendedUsageWindowDTO(
            inputTokens: f.inputTokens,
            outputTokens: f.outputTokens,
            cacheReadTokens: f.cacheReadTokens,
            cacheWriteTokens: f.cacheWriteTokens,
            totalTokens: f.totalTokens,
            estimatedCostUsd: f.estimatedCostUsd,
            turns: f.turns,
            reasoningTokens: 0,
            decisionTokens: 0,
            cacheHitRatePercent: hit
        )
    }

    private var quotaPools: [QuotaPoolSummaryDTO] {
        store.usageDashboard?.quotaPools ?? store.usageSummary?.quotaPools ?? []
    }

    private var dailySeries: [UsageDailyPointDTO] {
        store.usageDashboard?.dailySeries ?? []
    }

    private var contextFill: SessionContextFillDTO {
        store.usageDashboard?.sessionContext
            ?? store.usageSummary?.sessionContext
            ?? SessionContextFillDTO(sessionId: store.mainSessionId, usedTokens: 0, limitTokens: 0, fillPercent: 0)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(alignment: .center, spacing: 8) {
                            Text(selectedWindow == 0 ? "今日总消耗 Token" : (selectedWindow == 1 ? "本周总消耗 Token" : "近 30 天总消耗 Token"))
                                .font(.caption.weight(.medium))
                                .foregroundStyle(Color.white.opacity(0.68))
                            Spacer()
                            HStack(spacing: 2) {
                                ForEach([(0, "今日"), (1, "本周"), (2, "30天")], id: \.0) { idx, lbl in
                                    Button {
                                        guard selectedWindow != idx else { return }
                                        SunnyHaptics.crystallineTick()
                                        selectedWindow = idx
                                        pulseToken &+= 1
                                    } label: {
                                        Text(lbl)
                                            .font(.caption2.weight(selectedWindow == idx ? .semibold : .medium))
                                            .foregroundStyle(selectedWindow == idx ? Color.white : Color.white.opacity(0.55))
                                            .padding(.horizontal, 8)
                                            .padding(.vertical, 4)
                                            .background(
                                                selectedWindow == idx ? Color.white.opacity(0.14) : Color.clear,
                                                in: Capsule()
                                            )
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                            .padding(2)
                            .background(Color.white.opacity(0.06), in: Capsule())
                        }

                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text(formatCompact(activeExtendedWindow.totalTokens))
                                .font(.system(size: 32, weight: .bold, design: .rounded))
                                .monospacedDigit()
                                .foregroundStyle(Color.white)
                            HStack(spacing: 5) {
                                Image(systemName: "arrow.trianglehead.2.counterclockwise")
                                    .font(.system(size: 10, weight: .semibold))
                                Text(String(format: "缓存命中 %.1f%%", activeExtendedWindow.cacheHitRatePercent))
                                    .font(.caption2.weight(.semibold))
                                    .monospacedDigit()
                            }
                            .foregroundStyle(Color(red: 0.482, green: 0.655, blue: 0.569))
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3.5)
                            .background(Color(red: 0.482, green: 0.655, blue: 0.569).opacity(0.16), in: Capsule())

                            Text("\(activeExtendedWindow.turns) 轮")
                                .font(.caption2.weight(.medium))
                                .monospacedDigit()
                                .foregroundStyle(Color.white.opacity(0.58))
                        }

                        TokenParticleFieldView(
                            dailyPoints: dailySeries,
                            cacheHitRatePercent: activeExtendedWindow.cacheHitRatePercent,
                            windowPulseToken: pulseToken,
                            isActiveTab: isActiveTab
                        )
                    }
                    .padding(16)
                    .background(
                        LinearGradient(
                            colors: [Color(red: 0.095, green: 0.095, blue: 0.112), Color(red: 0.125, green: 0.125, blue: 0.145)],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        ),
                        in: RoundedRectangle(cornerRadius: 20, style: .continuous)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 20, style: .continuous)
                            .strokeBorder(Color.white.opacity(0.10), lineWidth: 0.5)
                    )
                    .accessibilityIdentifier("usage.particle.hero")

                    VStack(alignment: .leading, spacing: 11) {
                        HStack {
                            Text("实时额度池")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Theme.Text.primary)
                            Spacer()
                            Text(store.magpieStatus?.online == true ? "本机脱敏同步" : "等待宿主机")
                                .font(.caption2)
                                .foregroundStyle(Theme.Text.secondary)
                        }
                        if quotaPools.isEmpty {
                            Text("暂未探测到本机 Magpie 实时额度池。")
                                .font(.caption)
                                .foregroundStyle(Theme.Text.secondary)
                        } else {
                            ForEach(quotaPools) { pool in
                                VStack(alignment: .leading, spacing: 5) {
                                    HStack {
                                        Text(pool.label)
                                            .font(.footnote.weight(.medium))
                                            .foregroundStyle(Theme.Text.primary)
                                            .lineLimit(1)
                                        Spacer()
                                        Text(String(format: "剩余 %.0f%%", pool.remainingPercent))
                                            .font(.footnote.weight(.semibold))
                                            .monospacedDigit()
                                            .foregroundStyle(quotaColor(pool.remainingPercent))
                                    }
                                    GeometryReader { geo in
                                        ZStack(alignment: .leading) {
                                            Capsule().fill(Theme.Personal.well)
                                            Capsule()
                                                .fill(quotaColor(pool.remainingPercent))
                                                .frame(width: max(3, geo.size.width * CGFloat(min(100, max(0, pool.remainingPercent)) / 100.0)))
                                        }
                                    }
                                    .frame(height: 4.5)
                                    if let sec = pool.resetInSeconds, sec > 0 {
                                        Text(formatResetCountdown(sec))
                                            .font(.caption2)
                                            .foregroundStyle(Theme.Text.secondary)
                                    }
                                }
                            }
                        }
                    }
                    .padding(16)
                    .almaCard(RoundedRectangle(cornerRadius: 16, style: .continuous))

                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text("消耗构成拆解")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Theme.Text.primary)
                            Spacer()
                            Text(formatCompact(activeExtendedWindow.totalTokens))
                                .font(.caption.weight(.semibold))
                                .monospacedDigit()
                                .foregroundStyle(Theme.Text.secondary)
                        }
                        LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 9) {
                            metricPill("缓存命中", formatCompact(activeExtendedWindow.cacheReadTokens), Theme.Status.done)
                            metricPill("新增输入", formatCompact(activeExtendedWindow.inputTokens), Color(red: 0.847, green: 0.725, blue: 0.557))
                            metricPill("模型输出", formatCompact(activeExtendedWindow.outputTokens), Theme.Text.primary)
                            metricPill("思维链推理", formatCompact(activeExtendedWindow.reasoningTokens), Theme.Palette.foreground2)
                            metricPill("自动思考判档", formatCompact(activeExtendedWindow.decisionTokens), Theme.Status.waiting)
                            metricPill("当前上下文", String(format: "%.1f%%", contextFill.fillPercent), Theme.Palette.primary)
                        }
                    }
                    .padding(16)
                    .almaCard(RoundedRectangle(cornerRadius: 16, style: .continuous))

                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text("消耗排行")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Theme.Text.primary)
                            Spacer()
                            Picker("", selection: $rankByProvider) {
                                Text("按模型").tag(false)
                                Text("按渠道").tag(true)
                            }
                            .pickerStyle(.segmented)
                            .frame(width: 132)
                        }
                        if rankByProvider {
                            let provs = store.usageDashboard?.byProvider ?? []
                            if provs.isEmpty {
                                Text("暂无渠道统计记录").font(.caption).foregroundStyle(Theme.Text.secondary)
                            } else {
                                ForEach(provs) { pv in
                                    HStack {
                                        Text(pv.providerName).font(.footnote).foregroundStyle(Theme.Text.primary).lineLimit(1)
                                        Spacer()
                                        Text("\(formatCompact(pv.totalTokens)) · \(String(format: "%.0f%%", pv.sharePercent))")
                                            .font(.caption.weight(.medium)).monospacedDigit().foregroundStyle(Theme.Text.secondary)
                                    }
                                }
                            }
                        } else {
                            let mods = store.usageDashboard?.byModel ?? store.usageSummary?.byModel ?? []
                            if mods.isEmpty {
                                Text("暂无模型统计记录").font(.caption).foregroundStyle(Theme.Text.secondary)
                            } else {
                                ForEach(mods) { m in
                                    HStack {
                                        Text(m.model).font(.footnote).foregroundStyle(Theme.Text.primary).lineLimit(1)
                                        Spacer()
                                        Text("\(formatCompact(m.totalTokens)) · \(String(format: "%.0f%%", m.sharePercent))")
                                            .font(.caption.weight(.medium)).monospacedDigit().foregroundStyle(Theme.Text.secondary)
                                    }
                                }
                            }
                        }
                    }
                    .padding(16)
                    .almaCard(RoundedRectangle(cornerRadius: 16, style: .continuous))

                    Spacer(minLength: 92)
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.top, 8)
            }
            .background(Theme.Surface.grouped.ignoresSafeArea())
            .navigationTitle("用量")
            .navigationBarTitleDisplayMode(.inline)
            .refreshable {
                await store.refreshUsageDashboard()
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        SunnyHaptics.crystallineTick()
                        store.showStewardStatusCard = true
                    } label: {
                        PersonaAvatarView(size: 28, activity: store.personaActivity, showRing: true)
                    }
                }
            }
        }
    }

    private func metricPill(_ label: String, _ value: String, _ accent: Color) -> some View {
        HStack(spacing: 6) {
            Circle().fill(accent).frame(width: 6, height: 6)
            Text(label).font(.caption2).foregroundStyle(Theme.Text.secondary).lineLimit(1)
            Spacer(minLength: 4)
            Text(value).font(.caption.weight(.semibold)).monospacedDigit().foregroundStyle(Theme.Text.primary)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func quotaColor(_ pct: Double) -> Color {
        if pct > 25 { return Theme.Status.done }
        if pct >= 10 { return Theme.Status.waiting }
        return Theme.Status.failed
    }

    private func formatCompact(_ n: Int64) -> String {
        if n >= 1_000_000 { return String(format: "%.2fM", Double(n) / 1_000_000.0) }
        if n >= 1_000 { return String(format: "%.1fk", Double(n) / 1_000.0) }
        return "\(n)"
    }

    private func formatResetCountdown(_ sec: Int64) -> String {
        let d = sec / 86400
        let h = (sec % 86400) / 3600
        let m = (sec % 3600) / 60
        if d > 0 { return "\(d)天 \(h)小时后重置" }
        if h > 0 { return "\(h)小时 \(m)分后重置" }
        return "\(max(1, m))分钟后重置"
    }
}
