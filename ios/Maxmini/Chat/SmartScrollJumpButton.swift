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

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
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
            VStack(alignment: .trailing, spacing: 6) {
                if let hint = activeHint {
                    Text(hint)
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(Theme.Text.primary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .almaCard(RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .transition(
                            .asymmetric(
                                insertion: .opacity.combined(with: .scale(scale: 0.94, anchor: .bottomTrailing)),
                                removal: .opacity
                            )
                        )
                }

                HStack(spacing: 8) {
                    if showUpButton {
                        Button {
                            handleUpTap()
                        } label: {
                            Image(systemName: "arrow.up")
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(Theme.Text.primary)
                                .frame(width: 34, height: 34)
                                .background(Theme.Personal.glass, in: Circle())
                                .overlay(
                                    Circle()
                                        .strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5)
                                )
                                .shadow(color: .black.opacity(0.22), radius: 8, x: 0, y: 3)
                        }
                        .buttonStyle(TactilePressableStyle(pressedScale: 0.92))
                        .contentShape(Circle())
                        .accessibilityIdentifier("chat.scrollJump.up")
                        .accessibilityLabel("单击跳到回答开头，双击回到顶部")
                        .accessibilityHint("Click to jump to start of answer, double-click to jump to top")
                        .transition(
                            .asymmetric(
                                insertion: .scale(scale: 0.86).combined(with: .opacity),
                                removal: .scale(scale: 0.88).combined(with: .opacity)
                            )
                        )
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
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(Theme.Text.primary)
                                .frame(width: 34, height: 34)
                                .background(Theme.Personal.glass, in: Circle())
                                .overlay(
                                    Circle()
                                        .strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5)
                                )
                                .shadow(color: .black.opacity(0.22), radius: 8, x: 0, y: 3)
                        }
                        .buttonStyle(TactilePressableStyle(pressedScale: 0.92))
                        .contentShape(Circle())
                        .accessibilityIdentifier("chat.scrollJump.down")
                        .accessibilityLabel("单击直达底部")
                        .accessibilityHint("Click to jump to bottom")
                        .transition(
                            .asymmetric(
                                insertion: .scale(scale: 0.86).combined(with: .opacity),
                                removal: .scale(scale: 0.88).combined(with: .opacity)
                            )
                        )
                        .simultaneousGesture(
                            LongPressGesture(minimumDuration: 0.35).onEnded { _ in
                                showTransientHint("单击直达底部")
                            }
                        )
                    }
                }
            }
            .transition(
                .asymmetric(
                    insertion: .opacity.combined(with: .scale(scale: 0.88, anchor: .bottomTrailing)),
                    removal: .opacity.combined(with: .scale(scale: 0.92, anchor: .bottomTrailing))
                )
            )
            .animation(
                MotionTokens.resolve(showUpButton ? MotionTokens.snappySpring : MotionTokens.exitFast, reduceMotion: reduceMotion),
                value: showUpButton
            )
            .animation(
                MotionTokens.resolve(showDownButton ? MotionTokens.snappySpring : MotionTokens.exitFast, reduceMotion: reduceMotion),
                value: showDownButton
            )
        }
    }

    private func handleUpTap() {
        if let existing = pendingSingleTapTask {
            existing.cancel()
            pendingSingleTapTask = nil
            SunnyHaptics.rigidLatch(intensity: 0.78)
            onJumpToTop()
            return
        }
        pendingSingleTapTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 230_000_000)
            guard !Task.isCancelled else { return }
            pendingSingleTapTask = nil
            SunnyHaptics.lightTap()
            onJumpToAnswerStart()
        }
    }

    private func handleDownTap() {
        pendingSingleTapTask?.cancel()
        pendingSingleTapTask = nil
        SunnyHaptics.lightTap()
        onJumpToBottom()
    }

    private func showTransientHint(_ text: String) {
        hintDismissTask?.cancel()
        withAnimation(MotionTokens.resolve(MotionTokens.decelerate, reduceMotion: reduceMotion)) {
            activeHint = text
        }
        hintDismissTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            guard !Task.isCancelled else { return }
            withAnimation(MotionTokens.resolve(MotionTokens.exitFast, reduceMotion: reduceMotion)) {
                activeHint = nil
            }
        }
    }
}
