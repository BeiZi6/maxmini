import SwiftUI

struct UsageSummarySheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var selectedWindow: Int = 0

    private var summary: UsageSummaryDTO? { store.usageSummary }

    private var activeWindow: UsageWindowAggregateDTO? {
        guard let w = summary?.windows else { return nil }
        switch selectedWindow {
        case 1: return w.week
        case 2: return w.days30
        default: return w.today
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 18) {
                    if let summary {
                        quotaPoolsSection(summary.quotaPools)
                        contextFillSection(summary.sessionContext)
                        windowAndModelsSection(summary: summary)
                    } else {
                        VStack(spacing: 10) {
                            Image(systemName: "chart.bar.xaxis")
                                .font(.system(size: 28, weight: .light))
                                .foregroundStyle(Theme.Text.secondary)
                            Text("暂无用量数据")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(Theme.Text.primary)
                            Text("连接宿主机并开始对话后，这里会实时统计本机额度与 Token 用量。")
                                .font(.caption)
                                .foregroundStyle(Theme.Text.secondary)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 48)
                    }
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 14)
            }
            .background(Theme.Surface.grouped)
            .navigationTitle("额度与用量")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("完成") {
                        SunnyHaptics.crystallineTick()
                        dismiss()
                    }
                    .fontWeight(.medium)
                }
            }
            .task {
                await store.refreshUsageSummary()
            }
        }
        .accessibilityIdentifier("usage.summary.sheet")
    }

    @ViewBuilder
    private func quotaPoolsSection(_ pools: [QuotaPoolSummaryDTO]) -> some View {
        if !pools.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Text("实时额度池")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(Theme.Text.secondary)

                VStack(spacing: 12) {
                    ForEach(pools) { pool in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(alignment: .firstTextBaseline) {
                                Text(pool.label)
                                    .font(.system(size: 13.5, weight: .medium))
                                    .foregroundStyle(Theme.Text.primary)
                                    .lineLimit(1)
                                Spacer(minLength: 8)
                                Text(String(format: "剩余 %.1f%%", pool.remainingPercent))
                                    .font(.system(size: 13, weight: .semibold))
                                    .monospacedDigit()
                                    .foregroundStyle(poolTint(pool.remainingPercent))
                            }

                            GeometryReader { geo in
                                ZStack(alignment: .leading) {
                                    Capsule().fill(Theme.Palette.secondary)
                                    Capsule()
                                        .fill(poolTint(pool.remainingPercent))
                                        .frame(width: max(4, geo.size.width * CGFloat(min(max(pool.remainingPercent / 100.0, 0), 1))))
                                }
                            }
                            .frame(height: 4)

                            if let resetText = UsageFormatters.resetCountdown(pool.resetInSeconds) {
                                HStack {
                                    Spacer()
                                    Text(resetText)
                                        .font(.system(size: 11))
                                        .monospacedDigit()
                                        .foregroundStyle(Theme.Text.secondary)
                                }
                            }
                        }
                        if pool.id != pools.last?.id {
                            Divider().overlay(Theme.Palette.line2)
                        }
                    }
                }
                .padding(14)
                .background(Theme.Surface.cell, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .stroke(Theme.Palette.border, lineWidth: 0.5)
                )
            }
        }
    }

    private func contextFillSection(_ ctx: SessionContextFillDTO) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("当前会话上下文")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(Theme.Text.secondary)
                Spacer()
                Text("\(UsageFormatters.compactTokens(ctx.usedTokens)) / \(UsageFormatters.compactTokens(ctx.limitTokens)) (\(String(format: "%.1f%%", ctx.fillPercent)))")
                    .font(.system(size: 12, weight: .medium))
                    .monospacedDigit()
                    .foregroundStyle(Theme.Palette.foreground2)
            }
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Theme.Palette.secondary)
                    Capsule()
                        .fill(ctx.fillPercent >= 80 ? Theme.Status.waiting : Theme.Palette.primary)
                        .frame(width: max(4, geo.size.width * CGFloat(min(max(ctx.fillPercent / 100.0, 0), 1))))
                }
            }
            .frame(height: 4)
        }
        .padding(14)
        .background(Theme.Surface.cell, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(Theme.Palette.border, lineWidth: 0.5)
        )
    }

    private func windowAndModelsSection(summary: UsageSummaryDTO) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Picker("时间范围", selection: $selectedWindow) {
                Text("今日").tag(0)
                Text("本周").tag(1)
                Text("近 30 天").tag(2)
            }
            .pickerStyle(.segmented)
            .onChange(of: selectedWindow) { _, _ in SunnyHaptics.crystallineTick() }

            if let win = activeWindow {
                HStack(spacing: 8) {
                    statTile(title: "总计", value: UsageFormatters.compactTokens(win.totalTokens))
                    statTile(title: "输入", value: UsageFormatters.compactTokens(win.inputTokens))
                    statTile(title: "输出", value: UsageFormatters.compactTokens(win.outputTokens))
                    statTile(title: "缓存命中", value: UsageFormatters.compactTokens(win.cacheReadTokens))
                }
            }

            if !summary.byModel.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    Text("模型占比")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.Text.secondary)
                    ForEach(summary.byModel) { item in
                        VStack(alignment: .leading, spacing: 5) {
                            HStack {
                                Text(item.model)
                                    .font(.system(size: 12.5, weight: .medium))
                                    .foregroundStyle(Theme.Text.primary)
                                    .lineLimit(1)
                                Spacer(minLength: 8)
                                Text(UsageFormatters.compactTokens(item.totalTokens))
                                    .font(.system(size: 12, weight: .semibold))
                                    .monospacedDigit()
                                    .foregroundStyle(Theme.Palette.foreground2)
                            }
                            GeometryReader { geo in
                                ZStack(alignment: .leading) {
                                    Capsule().fill(Theme.Palette.secondary)
                                    Capsule()
                                        .fill(Theme.Palette.primary.opacity(0.75))
                                        .frame(width: max(4, geo.size.width * CGFloat(min(max(item.sharePercent / 100.0, 0), 1))))
                                }
                            }
                            .frame(height: 3.5)
                        }
                    }
                }
                .padding(14)
                .background(Theme.Surface.cell, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .stroke(Theme.Palette.border, lineWidth: 0.5)
                )
            }
        }
    }

    private func statTile(title: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.system(size: 10.5))
                .foregroundStyle(Theme.Text.secondary)
            Text(value)
                .font(.system(size: 14, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(Theme.Text.primary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 10)
        .padding(.vertical, 10)
        .background(Theme.Surface.cell, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(Theme.Palette.border, lineWidth: 0.5)
        )
    }

    private func poolTint(_ remainingPercent: Double) -> Color {
        if remainingPercent > 25 { return Theme.Status.done }
        if remainingPercent >= 10 { return Theme.Status.waiting }
        return Theme.Status.failed
    }
}

struct ComposerUsageMicroRing: View {
    let fillFraction: Double
    let isWarning: Bool

    var body: some View {
        ZStack {
            Circle()
                .stroke(Theme.Palette.border, lineWidth: 2)
            Circle()
                .trim(from: 0, to: CGFloat(min(max(fillFraction, 0.05), 1.0)))
                .stroke(
                    isWarning ? Theme.Status.waiting : Theme.Palette.primary,
                    style: StrokeStyle(lineWidth: 2, lineCap: .round)
                )
                .rotationEffect(.degrees(-90))
        }
        .frame(width: 18, height: 18)
    }
}
