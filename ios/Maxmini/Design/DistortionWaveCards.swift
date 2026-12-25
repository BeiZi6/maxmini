import DistortionWavesKit
import SwiftUI

/// Scene 1: Tap Sunny's silver-haired avatar to expand the Steward Status & Agreements Card.
/// Follows all 4 DistortionWavesKit rules: opaque backgrounds on both faces, zero nested
/// .glassEffect or UIKit views inside DistortionWave, and source measured in local coordinate space.
struct StewardStatusWaveCard: View {
    let connectionLabel: String
    let activeModels: [String]
    let utilityModelSummary: String
    let workingState: [WorkingStateItemDTO]
    let wechatFallbackReady: Bool
    var onClose: () -> Void

    @State private var isExpanded = false
    @State private var avatarRect: CGRect = CGRect(x: 24, y: 24, width: 64, height: 64)

    private var waveStyle: DistortionWaveStyle {
        var style = DistortionWaveStyle(type: .center)
        style.palette = .ocean
        style.cornerRadius = 36
        return style
    }

    var body: some View {
        DistortionWave(
            isRevealed: isExpanded,
            source: avatarRect,
            style: waveStyle,
            appearance: .dark
        ) {
            compactFace
        } revealed: {
            detailFace
        }
        .coordinateSpace(name: "stewardCardSpace")
        .clipShape(RoundedRectangle(cornerRadius: 36, style: .continuous))
        .overlay(alignment: .topTrailing) {
            Button {
                onClose()
            } label: {
                Image(systemName: "xmark")
                    .font(.subheadline.weight(.semibold))
                    .frame(width: 32, height: 32)
            }
            .buttonStyle(.glass)
            .padding(18)
        }
    }

    private var compactFace: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 16) {
                Button {
                    isExpanded.toggle()
                } label: {
                    PersonaAvatarView(size: 64, activity: .thinking)
                }
                .buttonStyle(.plain)
                .onGeometryChange(for: CGRect.self) { proxy in
                    proxy.frame(in: .named("stewardCardSpace"))
                } action: { rect in
                    if rect.width > 0 { avatarRect = rect }
                }

                VStack(alignment: .leading, spacing: 4) {
                    Text("Sunny")
                        .font(.title2.weight(.bold))
                        .foregroundStyle(MaxminiPalette.primaryText)
                    Text(connectionLabel)
                        .font(.subheadline)
                        .foregroundStyle(MaxminiPalette.iceBlue)
                    Text("Tap avatar to inspect active agreements & models")
                        .font(.caption)
                        .foregroundStyle(MaxminiPalette.secondaryText)
                }
            }

            VStack(alignment: .leading, spacing: 8) {
                Label("Utility Model: \(utilityModelSummary)", systemImage: "wand.and.stars")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(MaxminiPalette.primaryText)
                Label(
                    wechatFallbackReady ? "WeChat Parallel Fallback: Standby Ready" : "WeChat Fallback: Not Linked",
                    systemImage: "message.badge.waveform"
                )
                .font(.caption)
                .foregroundStyle(MaxminiPalette.secondaryText)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MaxminiPalette.innerRecessedSurface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))

            Button("Inspect Agreements & Models") {
                isExpanded = true
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(MaxminiPalette.iceBlue)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 12)
            .background(MaxminiPalette.innerRecessedSurface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .padding(24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MaxminiPalette.cardSurface)
    }

    private var detailFace: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                Button {
                    isExpanded = false
                } label: {
                    PersonaAvatarView(size: 44, activity: .completed)
                }
                .buttonStyle(.plain)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Sunny Steward Profile")
                        .font(.headline)
                        .foregroundStyle(MaxminiPalette.primaryText)
                    Text("Primary Models: \(activeModels.joined(separator: ", "))")
                        .font(.caption2)
                        .foregroundStyle(MaxminiPalette.secondaryText)
                }
            }

            Divider().overlay(Color.white.opacity(0.08))

            Text("Active Working-State Agreements")
                .font(.caption.weight(.semibold))
                .foregroundStyle(MaxminiPalette.secondaryText)

            if workingState.isEmpty {
                Text("No active constraints recorded yet.")
                    .font(.caption)
                    .foregroundStyle(MaxminiPalette.mutedText)
            } else {
                ForEach(workingState.prefix(4)) { entry in
                    HStack(alignment: .top, spacing: 8) {
                        Text(entry.kind.uppercased())
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(MaxminiPalette.iceBlue)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(MaxminiPalette.iceBlue.opacity(0.15), in: Capsule())
                        Text(entry.content)
                            .font(.caption)
                            .foregroundStyle(MaxminiPalette.primaryText)
                            .lineLimit(2)
                    }
                }
            }

            Button("Collapse Back to Summary") {
                isExpanded = false
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(MaxminiPalette.secondaryText)
            .frame(maxWidth: .infinity)
            .padding(.top, 6)
        }
        .padding(24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MaxminiPalette.cardSurface)
    }
}

/// Scene 2: Native Permission Approval Card with DistortionWave (.vertical, .green).
/// STRICT GUARDRAIL: Both faces inside DistortionWave are 100% opaque SwiftUI views;
/// the interactive .glassProminent / .glass buttons sit strictly on the OUTER .overlay!
struct ApprovalWaveCard: View {
    let request: PendingPermissionDTO
    let onDecide: (String) -> Void

    @Environment(\.colorScheme) private var colorScheme
    @State private var isApprovedReceipt = false
    @State private var decisionLabel = "Approved"
    @State private var buttonRect: CGRect = CGRect(x: 24, y: 240, width: 280, height: 48)

    private var waveStyle: DistortionWaveStyle {
        var style = DistortionWaveStyle(type: .vertical)
        style.palette = .green
        style.cornerRadius = 28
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
        .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
        .overlay(alignment: .bottom) {
            if !isApprovedReceipt {
                HStack(spacing: 10) {
                    Button("Deny") {
                        decisionLabel = "Denied"
                        onDecide("deny")
                        isApprovedReceipt = true
                    }
                    .buttonStyle(.glass)
                    .accessibilityIdentifier("approval.button.deny")

                    Button("Allow Once") {
                        decisionLabel = "Approved Once"
                        onDecide("allowOnce")
                        isApprovedReceipt = true
                    }
                    .buttonStyle(.glassProminent)
                    .tint(MaxminiPalette.iceBlue)
                    .accessibilityIdentifier("approval.button.allowOnce")

                    Button("Always") {
                        decisionLabel = "Always Allowed"
                        onDecide("allowAlways")
                        isApprovedReceipt = true
                    }
                    .buttonStyle(.glass)
                    .accessibilityIdentifier("approval.button.always")
                }
                .padding(.horizontal, 18)
                .padding(.bottom, 18)
                .onGeometryChange(for: CGRect.self) { proxy in
                    proxy.frame(in: .named("approvalWaveSpace"))
                } action: { rect in
                    if rect.width > 0 { buttonRect = rect }
                }
            }
        }
    }

    private var opaqueApprovalBody: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 10) {
                SunnyOrbView(orbState: .awaiting, size: .px20)
                Text("Permission Request")
                    .font(.headline)
                    .foregroundStyle(MaxminiPalette.primaryText)
                Spacer()
                Text(request.riskLevel.uppercased())
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(request.riskLevel == "high" ? MaxminiPalette.awaitingCoral : MaxminiPalette.awaitingGold)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(MaxminiPalette.innerRecessedSurface, in: Capsule())
            }

            Text(request.toolName)
                .font(.subheadline.monospaced().weight(.semibold))
                .foregroundStyle(MaxminiPalette.iceBlue)

            Text(request.summary)
                .font(.subheadline)
                .foregroundStyle(MaxminiPalette.secondaryText)
                .fixedSize(horizontal: false, vertical: true)

            Spacer(minLength: 68)
        }
        .padding(22)
        .frame(maxWidth: .infinity, minHeight: 240, alignment: .topLeading)
        .background(MaxminiPalette.cardSurface)
    }

    private var opaqueReceiptBody: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                Image(systemName: "checkmark.seal.fill")
                    .font(.title2)
                    .foregroundStyle(MaxminiPalette.listeningGreen)
                Text("\(decisionLabel) · Continuing in Background")
                    .font(.headline)
                    .foregroundStyle(MaxminiPalette.primaryText)
            }
            Text("Sunny has received your decision for \(request.toolName) and resumed execution.")
                .font(.subheadline)
                .foregroundStyle(MaxminiPalette.secondaryText)
        }
        .padding(24)
        .frame(maxWidth: .infinity, minHeight: 240, alignment: .leading)
        .background(MaxminiPalette.cardSurface)
    }
}

/// Scene 3: First-time QR Pairing Handoff Card (.horizontal, .ocean).
/// Mounted strictly after camera preview UIKit layer is torn down.
struct PairingHandoffWaveCard: View {
    let isPaired: Bool
    let hostLabel: String
    let transportSummary: String

    private var waveStyle: DistortionWaveStyle {
        var style = DistortionWaveStyle(type: .horizontal)
        style.palette = .ocean
        style.cornerRadius = 28
        return style
    }

    var body: some View {
        DistortionWave(
            isRevealed: isPaired,
            source: CGRect(x: 0, y: 12, width: 24, height: 156),
            style: waveStyle,
            appearance: .dark
        ) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 10) {
                    SunnyOrbView(orbState: .connecting, size: .px20)
                    Text("Waiting for Maxmini Host")
                        .font(.headline)
                        .foregroundStyle(MaxminiPalette.primaryText)
                }
                Text("Scan the pairing QR code or paste maxmini://connect?… to establish an end-to-end encrypted __maxmini_e2e__ channel.")
                    .font(.caption)
                    .foregroundStyle(MaxminiPalette.secondaryText)
            }
            .padding(22)
            .frame(maxWidth: .infinity, minHeight: 160, alignment: .leading)
            .background(MaxminiPalette.cardSurface)
        } revealed: {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 12) {
                    PersonaAvatarView(size: 44, activity: .completed)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Paired with \(hostLabel)")
                            .font(.headline)
                            .foregroundStyle(MaxminiPalette.primaryText)
                        Text("Sunny Online · \(transportSummary)")
                            .font(.caption)
                            .foregroundStyle(MaxminiPalette.listeningGreen)
                    }
                }
                Text("Direct LAN + dual-relay __maxmini_e2e__ encryption is active. WeChat remains available as a parallel fallback.")
                    .font(.caption)
                    .foregroundStyle(MaxminiPalette.secondaryText)
            }
            .padding(22)
            .frame(maxWidth: .infinity, minHeight: 160, alignment: .leading)
            .background(MaxminiPalette.cardSurface)
        }
        .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
    }
}
