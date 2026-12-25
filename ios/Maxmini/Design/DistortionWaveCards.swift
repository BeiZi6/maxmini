import DistortionWavesKit
import SwiftUI

/// Scene 1: Steward Status & Agreements Card styled with Alma's monochrome hairline cards.
/// Opaque faces inside DistortionWave; glass close control strictly on outer overlay.
struct StewardStatusWaveCard: View {
    let connectionLabel: String
    let activeModels: [String]
    let utilityModelSummary: String
    let workingState: [WorkingStateItemDTO]
    let wechatFallbackReady: Bool
    var onClose: () -> Void

    @Environment(\.colorScheme) private var colorScheme
    @State private var isExpanded = false
    @State private var avatarRect: CGRect = CGRect(x: 24, y: 24, width: 56, height: 56)

    private var waveStyle: DistortionWaveStyle {
        var style = DistortionWaveStyle(type: .center)
        style.palette = .ocean
        style.cornerRadius = 24
        return style
    }

    var body: some View {
        DistortionWave(
            isRevealed: isExpanded,
            source: avatarRect,
            style: waveStyle,
            appearance: colorScheme == .dark ? .dark : .light
        ) {
            compactFace
        } revealed: {
            detailFace
        }
        .coordinateSpace(name: "stewardCardSpace")
        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5)
        )
        .overlay(alignment: .topTrailing) {
            Button {
                onClose()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.Text.secondary)
                    .frame(width: 30, height: 30)
                    .background(Circle().fill(Theme.Palette.muted))
            }
            .buttonStyle(.plain)
            .padding(16)
        }
    }

    private var compactFace: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 14) {
                Button {
                    isExpanded.toggle()
                } label: {
                    PersonaAvatarView(size: 56, activity: .idle)
                }
                .buttonStyle(.plain)
                .onGeometryChange(for: CGRect.self) { proxy in
                    proxy.frame(in: .named("stewardCardSpace"))
                } action: { rect in
                    if rect.width > 0 { avatarRect = rect }
                }

                VStack(alignment: .leading, spacing: 3) {
                    Text("Sunny")
                        .font(.title3.weight(.bold))
                        .foregroundStyle(Theme.Text.primary)
                    HStack(spacing: 5) {
                        Circle()
                            .fill(Theme.Status.done)
                            .frame(width: 6, height: 6)
                        Text(connectionLabel)
                            .font(.footnote)
                            .foregroundStyle(Theme.Palette.foreground2)
                    }
                }
            }

            VStack(alignment: .leading, spacing: 8) {
                Label("Utility: \(utilityModelSummary)", systemImage: "wand.and.stars")
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.primary)
                Label(
                    wechatFallbackReady ? "WeChat Parallel Fallback · Standby" : "WeChat Fallback · Not Linked",
                    systemImage: "message"
                )
                .font(.footnote)
                .foregroundStyle(Theme.Text.secondary)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

            Button {
                isExpanded = true
            } label: {
                Text("Inspect Agreements & Models")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Palette.primaryForeground)
                    .frame(maxWidth: .infinity)
                    .frame(height: 44)
                    .background(Theme.Palette.primary, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.Personal.glass)
    }

    private var detailFace: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                Button {
                    isExpanded = false
                } label: {
                    PersonaAvatarView(size: 40, activity: .idle)
                }
                .buttonStyle(.plain)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Sunny Steward Profile")
                        .font(.headline)
                        .foregroundStyle(Theme.Text.primary)
                    Text(activeModels.joined(separator: " · "))
                        .font(.caption.monospaced())
                        .foregroundStyle(Theme.Text.secondary)
                }
            }

            Rectangle().fill(Theme.Surface.separator).frame(height: 0.5)

            Text("Active Working-State Agreements")
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.Text.secondary)

            if workingState.isEmpty {
                Text("No active constraints recorded yet.")
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.secondary)
            } else {
                ForEach(workingState.prefix(4)) { entry in
                    HStack(alignment: .top, spacing: 8) {
                        Text(entry.kind.uppercased())
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(Theme.Palette.foreground2)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Theme.Palette.muted, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                        Text(entry.content)
                            .font(.footnote)
                            .foregroundStyle(Theme.Text.primary)
                            .lineLimit(2)
                    }
                }
            }

            Button("Collapse") {
                isExpanded = false
            }
            .font(.footnote.weight(.medium))
            .foregroundStyle(Theme.Text.secondary)
            .frame(maxWidth: .infinity)
            .padding(.top, 4)
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.Personal.glass)
    }
}

/// Scene 2: Native Permission Approval Card modeled directly on Alma's `ApprovalCard.swift`.
/// Opaque faces inside DistortionWave; monochrome graphite action buttons sit strictly on the outer overlay.
struct ApprovalWaveCard: View {
    let request: PendingPermissionDTO
    let onDecide: (String) -> Void

    @Environment(\.colorScheme) private var colorScheme
    @State private var isApprovedReceipt = false
    @State private var decisionLabel = "Approved"
    @State private var buttonRect: CGRect = CGRect(x: 20, y: 180, width: 300, height: 44)

    private var waveStyle: DistortionWaveStyle {
        var style = DistortionWaveStyle(type: .vertical)
        style.palette = .green
        style.cornerRadius = 20
        return style
    }

    var body: some View {
        DistortionWave(
            isRevealed: isApprovedReceipt,
            source: buttonRect,
            style: waveStyle,
            appearance: colorScheme == .dark ? .dark : .light
        ) {
            opaqueApprovalBody
        } revealed: {
            opaqueReceiptBody
        }
        .coordinateSpace(name: "approvalWaveSpace")
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(
                    isApprovedReceipt ? Theme.Personal.glassEdge : Theme.Status.waiting.opacity(0.32),
                    lineWidth: 0.5
                )
        )
        .overlay(alignment: .bottom) {
            if !isApprovedReceipt {
                HStack(spacing: 8) {
                    Button {
                        SunnyHaptics.rigidLatch(intensity: 0.72)
                        decisionLabel = "Denied"
                        onDecide("deny")
                        isApprovedReceipt = true
                    } label: {
                        Text("Deny")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(Theme.Status.failed)
                            .frame(maxWidth: .infinity)
                            .frame(height: 40)
                            .background(Theme.Status.failed.opacity(0.08), in: Capsule())
                            .overlay(
                                Capsule()
                                    .strokeBorder(Theme.Status.failed.opacity(0.32), lineWidth: 0.5)
                            )
                    }
                    .buttonStyle(TactilePressableStyle(pressedScale: 0.96))
                    .accessibilityIdentifier("approval.button.deny")

                    Button {
                        SunnyHaptics.rigidLatch(intensity: 0.80)
                        decisionLabel = "Always Allowed"
                        onDecide("allowAlways")
                        isApprovedReceipt = true
                    } label: {
                        Text("Always")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(Theme.Text.primary)
                            .frame(maxWidth: .infinity)
                            .frame(height: 40)
                            .background(Theme.Palette.secondary, in: Capsule())
                            .overlay(
                                Capsule()
                                    .strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5)
                            )
                    }
                    .buttonStyle(TactilePressableStyle(pressedScale: 0.96))
                    .accessibilityIdentifier("approval.button.always")

                    Button {
                        SunnyHaptics.rigidLatch(intensity: 0.90)
                        decisionLabel = "Approved Once"
                        onDecide("allowOnce")
                        isApprovedReceipt = true
                    } label: {
                        Text("Allow Once")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.Palette.primaryForeground)
                            .frame(maxWidth: .infinity)
                            .frame(height: 40)
                            .background(Theme.Palette.primary, in: Capsule())
                    }
                    .buttonStyle(TactilePressableStyle(pressedScale: 0.96))
                    .accessibilityIdentifier("approval.button.allowOnce")
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 16)
                .onGeometryChange(for: CGRect.self) { proxy in
                    proxy.frame(in: .named("approvalWaveSpace"))
                } action: { rect in
                    if rect.width > 0 { buttonRect = rect }
                }
            }
        }
    }

    private var opaqueApprovalBody: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Image(systemName: "hand.raised.fill")
                    .font(.subheadline)
                    .foregroundStyle(request.riskLevel == "high" ? Theme.Status.failed : Theme.Status.waiting)
                Text("Permission Request")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                Spacer()
                Text(request.riskLevel.uppercased())
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(request.riskLevel == "high" ? Theme.Status.failed : Theme.Status.waiting)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Theme.Text.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
            }

            Text(request.toolName)
                .font(.system(.footnote, design: .monospaced).weight(.medium))
                .foregroundStyle(Theme.Text.primary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(10)
                .background(Theme.Text.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

            Text(request.summary)
                .font(.footnote)
                .foregroundStyle(Theme.Palette.foreground2)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)

            Color.clear.frame(height: 50)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background(Theme.Personal.glass)
    }

    private var opaqueReceiptBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.title3)
                    .foregroundStyle(Theme.Status.done)
                Text("\(decisionLabel) · Resuming")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
            }
            Text("Sunny has received your decision for \(request.toolName) and continued execution.")
                .font(.footnote)
                .foregroundStyle(Theme.Text.secondary)
        }
        .padding(20)
        .frame(maxWidth: .infinity, minHeight: 168, alignment: .leading)
        .background(Theme.Personal.glass)
    }
}

/// Scene 3: First-time Pairing Handoff Card (.horizontal, .ocean).
struct PairingHandoffWaveCard: View {
    let isPaired: Bool
    let hostLabel: String
    let transportSummary: String

    @Environment(\.colorScheme) private var colorScheme

    private var waveStyle: DistortionWaveStyle {
        var style = DistortionWaveStyle(type: .horizontal)
        style.palette = .ocean
        style.cornerRadius = 20
        return style
    }

    var body: some View {
        DistortionWave(
            isRevealed: isPaired,
            source: CGRect(x: 0, y: 12, width: 24, height: 140),
            style: waveStyle,
            appearance: colorScheme == .dark ? .dark : .light
        ) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    SunnyOrbView(orbState: .connecting, size: .px20, displaySize: 16)
                    Text("Waiting for Sunny Host")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.Text.primary)
                }
                Text("Scan the pairing QR code or enter a 6-digit code to connect directly to Sunny Host.")
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.secondary)
            }
            .padding(18)
            .frame(maxWidth: .infinity, minHeight: 132, alignment: .leading)
            .background(Theme.Personal.glass)
        } revealed: {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 12) {
                    PersonaAvatarView(size: 40, activity: .completed)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Paired with \(hostLabel)")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.Text.primary)
                        Text("Sunny Online · \(transportSummary)")
                            .font(.caption)
                            .foregroundStyle(Theme.Status.done)
                    }
                }
                Text("Direct LAN + dual-relay connection is active.")
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.secondary)
            }
            .padding(18)
            .frame(maxWidth: .infinity, minHeight: 132, alignment: .leading)
            .background(Theme.Personal.glass)
        }
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5)
        )
    }
}
