import ActivityKit
import SwiftUI
import WidgetKit

/// Lock Screen Live Activity, Dynamic Island, and StandBy widget.
/// Strictly uses SpringBoard-native animations (`.symbolEffect(.variableColor...)` + `Text(timerInterval:)`)
/// with ZERO Metal shaders or TimelineView(.animation) so it runs at native 120Hz without freezing.
struct SunnyTaskLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: SunnyTaskActivityAttributes.self) { context in
            SunnyLiveActivityBannerView(context: context)
                .widgetURL(deepLinkURL(for: context.attributes))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HStack(spacing: 6) {
                        Image("SunnyIslandIcon")
                            .renderingMode(.template)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 20, height: 20)
                            .foregroundStyle(Color.white)
                        Text(context.attributes.itemName)
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(Color.white)
                            .lineLimit(1)
                    }
                }
                DynamicIslandExpandedRegion(.trailing) {
                    HStack(spacing: 6) {
                        if let badge = context.state.effortBadge, !badge.isEmpty {
                            Text(badge)
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundStyle(Color(red: 0.89, green: 0.77, blue: 0.59))
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Color.white.opacity(0.10), in: Capsule())
                        }
                        Text(timerInterval: context.attributes.startedAt...Date.distantFuture, countsDown: false)
                            .font(.system(size: 12.5, weight: .medium))
                            .monospacedDigit()
                            .foregroundStyle(Color.white.opacity(0.76))
                            .contentTransition(.numericText())
                            .frame(minWidth: 36, alignment: .trailing)
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    HStack(alignment: .center, spacing: 10) {
                        statusIndicator(for: context.state.phase, size: 18)
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(context.state.statusTitle)
                                    .font(.system(size: 13, weight: .semibold))
                                    .foregroundStyle(Color.white)
                                if context.state.activeSubtaskCount > 0 {
                                    Text("\(context.state.activeSubtaskCount) 项并行")
                                        .font(.system(size: 11, weight: .medium))
                                        .foregroundStyle(Color.white.opacity(0.65))
                                }
                            }
                            Text(context.state.latestSummary)
                                .font(.system(size: 12))
                                .foregroundStyle(Color.white.opacity(0.74))
                                .lineLimit(1)
                                .contentTransition(.interpolate)
                        }
                        Spacer(minLength: 4)
                        if context.state.phase == .awaitingApproval {
                            Text("前往审批")
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundStyle(Color(red: 0.11, green: 0.11, blue: 0.13))
                                .padding(.horizontal, 9)
                                .padding(.vertical, 5)
                                .background(Color(red: 0.89, green: 0.77, blue: 0.59), in: Capsule())
                        }
                    }
                    .padding(.top, 4)
                }
            } compactLeading: {
                Image("SunnyIslandIcon")
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 18, height: 18)
                    .foregroundStyle(Color.white)
            } compactTrailing: {
                statusIndicator(for: context.state.phase, size: 16)
            } minimal: {
                Image("SunnyIslandIcon")
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 16, height: 16)
                    .foregroundStyle(Color.white)
            }
            .widgetURL(deepLinkURL(for: context.attributes))
            .keylineTint(Color(red: 0.89, green: 0.77, blue: 0.59))
        }
        .supplementalActivityFamilies([.small])
    }

    @ViewBuilder
    private func statusIndicator(for phase: SunnyTaskActivityAttributes.ContentState.Phase, size: CGFloat) -> some View {
        switch phase {
        case .thinking, .executingTool, .runningSubtasks:
            Image("sunny.orb.dots")
                .symbolRenderingMode(.hierarchical)
                .font(.system(size: size, weight: .medium))
                .foregroundStyle(Color(red: 0.89, green: 0.77, blue: 0.59))
                .symbolEffect(
                    .variableColor.iterative.dimInactiveLayers.reversing,
                    options: .repeating,
                    isActive: true
                )
        case .awaitingApproval:
            Image(systemName: "exclamationmark.circle.fill")
                .font(.system(size: size, weight: .medium))
                .foregroundStyle(Color(red: 0.80, green: 0.66, blue: 0.53))
                .symbolEffect(.pulse, options: .repeating, isActive: true)
        case .completed:
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: size, weight: .medium))
                .foregroundStyle(Color(red: 0.48, green: 0.65, blue: 0.57))
                .symbolEffect(.bounce, value: phase)
        }
    }

    private func deepLinkURL(for attr: SunnyTaskActivityAttributes) -> URL? {
        if let spaceId = attr.spaceId, !spaceId.isEmpty {
            return URL(string: "maxmini://space/\(spaceId)")
        }
        return URL(string: "maxmini://session/\(attr.sessionId)")
    }
}

private struct SunnyLiveActivityBannerView: View {
    let context: ActivityViewContext<SunnyTaskActivityAttributes>
    @Environment(\.activityFamily) private var activityFamily
    @Environment(\.isLuminanceReduced) private var luminanceReduced

    private var phaseTint: Color {
        switch context.state.phase {
        case .thinking, .executingTool, .runningSubtasks:
            return Color(red: 0.89, green: 0.77, blue: 0.59)
        case .awaitingApproval:
            return Color(red: 0.80, green: 0.66, blue: 0.53)
        case .completed:
            return Color(red: 0.48, green: 0.65, blue: 0.57)
        }
    }

    var body: some View {
        let isStandBy = (activityFamily == .medium)
        VStack(alignment: .leading, spacing: isStandBy ? 12 : 8) {
            HStack(spacing: 8) {
                Image("SunnyIslandIcon")
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: isStandBy ? 24 : 20, height: isStandBy ? 24 : 20)
                    .foregroundStyle(Color.white)

                Text(context.attributes.itemName)
                    .font(.system(size: isStandBy ? 17 : 13.5, weight: .semibold))
                    .foregroundStyle(Color.white)
                    .lineLimit(1)

                if let badge = context.state.effortBadge, !badge.isEmpty {
                    Text(badge)
                        .font(.system(size: isStandBy ? 12 : 10.5, weight: .medium))
                        .foregroundStyle(phaseTint)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color.white.opacity(0.10), in: Capsule())
                }

                Spacer(minLength: 4)

                Text(timerInterval: context.attributes.startedAt...Date.distantFuture, countsDown: false)
                    .font(.system(size: isStandBy ? 26 : 13, weight: .semibold))
                    .monospacedDigit()
                    .foregroundStyle(Color.white.opacity(luminanceReduced ? 0.92 : 0.78))
                    .contentTransition(.numericText())
            }

            HStack(alignment: .center, spacing: 8) {
                Circle()
                    .fill(phaseTint)
                    .frame(width: isStandBy ? 8 : 6.5, height: isStandBy ? 8 : 6.5)

                VStack(alignment: .leading, spacing: 2) {
                    Text(context.state.statusTitle)
                        .font(.system(size: isStandBy ? 21 : 14, weight: .semibold))
                        .foregroundStyle(Color.white)
                    Text(context.state.latestSummary)
                        .font(.system(size: isStandBy ? 15.5 : 12.5))
                        .foregroundStyle(Color.white.opacity(0.75))
                        .lineLimit(isStandBy ? 2 : 1)
                        .contentTransition(.interpolate)
                }

                Spacer(minLength: 4)

                if context.state.phase == .awaitingApproval {
                    Text("前往审批 ›")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Color(red: 0.11, green: 0.11, blue: 0.13))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(phaseTint, in: Capsule())
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, isStandBy ? 16 : 13)
        .activityBackgroundTint(luminanceReduced ? Color.black : Color(red: 0.094, green: 0.094, blue: 0.110))
        .activitySystemActionForegroundColor(Color.white)
    }
}
