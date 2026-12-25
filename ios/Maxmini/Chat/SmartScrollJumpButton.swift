import SwiftUI
import UIKit

/// Scroll position metrics sampled via iOS 26 `onScrollGeometryChange`.
struct SmartScrollMetrics: Equatable, Sendable {
    let offsetY: CGFloat
    let contentHeight: CGFloat
    let containerHeight: CGFloat

    static let initial = SmartScrollMetrics(offsetY: 0, contentHeight: 0, containerHeight: 0)

    var distanceFromBottom: CGFloat {
        max(0, contentHeight - containerHeight - offsetY)
    }

    var isNearTop: Bool {
        offsetY <= 28
    }

    var isNearBottom: Bool {
        distanceFromBottom <= 44
    }

    var isScrollable: Bool {
        contentHeight > containerHeight + 60
    }
}

/// MiniMax Code style floating Liquid Glass smart scroll jump control (Alma monochrome styling).
struct SmartScrollJumpButton: View {
    let metrics: SmartScrollMetrics
    let latestReplyOverflowsViewport: Bool
    let hasAssistantReply: Bool
    let onJumpToAnswerStart: () -> Void
    let onJumpToTop: () -> Void
    let onJumpToBottom: () -> Void

    @State private var pendingSingleTapTask: Task<Void, Never>?
    @State private var activeHint: String?
    @State private var hintDismissTask: Task<Void, Never>?

    private var showUpButton: Bool {
        guard metrics.isScrollable else { return false }
        if metrics.isNearTop { return false }
        if metrics.isNearBottom {
            return hasAssistantReply && latestReplyOverflowsViewport
        }
        return true
    }

    private var showDownButton: Bool {
        guard metrics.isScrollable else { return false }
        return !metrics.isNearBottom
    }

    private var shouldRender: Bool {
        showUpButton || showDownButton
    }

    var body: some View {
        if shouldRender {
            VStack(spacing: 6) {
                if let hint = activeHint {
                    Text(hint)
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(Theme.Text.primary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .almaCard(RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .transition(.opacity.combined(with: .scale(scale: 0.94)))
                }

                GlassEffectContainer(spacing: 8) {
                    HStack(spacing: 8) {
                        if showUpButton {
                            Button {
                                handleUpTap()
                            } label: {
                                Image(systemName: "arrow.up")
                                    .font(.system(size: 14, weight: .semibold))
                                    .foregroundStyle(Theme.Text.primary)
                                    .frame(width: 34, height: 34)
                            }
                            .buttonStyle(.plain)
                            .maxminiFloatingGlass(in: Circle(), interactive: true)
                            .accessibilityIdentifier("chat.scrollJump.up")
                            .accessibilityLabel("单击跳到回答开头，双击回到顶部")
                            .accessibilityHint("Click to jump to start of answer, double-click to jump to top")
                            .simultaneousGesture(
                                LongPressGesture(minimumDuration: 0.35).onEnded { _ in
                                    showTransientHint("单击跳到回答开头，双击回到顶部")
                                }
                            )
                        }

                        if showDownButton {
                            Button {
                                handleDownTap()
                            } label: {
                                Image(systemName: "arrow.down")
                                    .font(.system(size: 14, weight: .semibold))
                                    .foregroundStyle(Theme.Text.primary)
                                    .frame(width: 34, height: 34)
                            }
                            .buttonStyle(.plain)
                            .maxminiFloatingGlass(in: Circle(), interactive: true)
                            .accessibilityIdentifier("chat.scrollJump.down")
                            .accessibilityLabel("单击直达底部")
                            .accessibilityHint("Click to jump to bottom")
                            .simultaneousGesture(
                                LongPressGesture(minimumDuration: 0.35).onEnded { _ in
                                    showTransientHint("单击直达底部")
                                }
                            )
                        }
                    }
                }
            }
            .transition(.opacity.combined(with: .scale(scale: 0.88)))
            .animation(.snappy(duration: 0.2), value: showUpButton)
            .animation(.snappy(duration: 0.2), value: showDownButton)
        }
    }

    private func handleUpTap() {
        if let existing = pendingSingleTapTask {
            existing.cancel()
            pendingSingleTapTask = nil
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            onJumpToTop()
            return
        }
        pendingSingleTapTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 230_000_000)
            guard !Task.isCancelled else { return }
            pendingSingleTapTask = nil
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            onJumpToAnswerStart()
        }
    }

    private func handleDownTap() {
        pendingSingleTapTask?.cancel()
        pendingSingleTapTask = nil
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onJumpToBottom()
    }

    private func showTransientHint(_ text: String) {
        hintDismissTask?.cancel()
        withAnimation(.easeOut(duration: 0.16)) {
            activeHint = text
        }
        hintDismissTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            guard !Task.isCancelled else { return }
            withAnimation(.easeIn(duration: 0.2)) {
                activeHint = nil
            }
        }
    }
}
