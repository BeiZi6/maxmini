import SwiftUI

/// Server-driven Dynamic Capabilities Renderer.
/// Automatically renders switches, enums, text inputs, numeric steppers, and executable actions
/// pushed by maxmini-host so host-side feature updates work immediately without rebuilding the iOS .ipa.
struct DynamicCapabilitiesView: View {
    @Environment(AppStore.self) private var store

    @State private var textDrafts: [String: String] = [:]
    @State private var runningActionId: String? = nil
    @State private var actionFeedback: [String: DynamicActionResultDTO] = [:]

    var body: some View {
        List {
            Section("Decoupled Release Tracks & Protocol") {
                LabeledContent("Host Version") {
                    Text("v\(store.hostVersion)")
                        .font(.caption.monospaced())
                        .foregroundStyle(MaxminiPalette.iceBlue)
                }
                LabeledContent("Protocol Negotiation") {
                    Text("Host v\(store.hostProtocolVersion) · iOS v\(MaxminiProtocolConstants.clientProtocolVersion)")
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)
                }
                LabeledContent("Compatibility") {
                    compatibilityBadge
                }
                LabeledContent("Release Tracks") {
                    Text("\(store.releaseTracks.hostTrack)  /  \(store.releaseTracks.iosTrack)")
                        .font(.caption2.monospaced())
                        .foregroundStyle(.secondary)
                }
                if !store.hostCapabilities.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Negotiated Capabilities (\(store.hostCapabilities.count))")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                ForEach(store.hostCapabilities, id: \.self) { cap in
                                    Text(cap)
                                        .font(.caption2.monospaced())
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 4)
                                        .background(MaxminiPalette.innerRecessedSurface, in: Capsule())
                                }
                            }
                        }
                    }
                    .padding(.vertical, 4)
                }
            }

            if store.dynamicModules.isEmpty {
                Section("Server-Driven Modules") {
                    ContentUnavailableView(
                        "No Dynamic Modules Loaded",
                        systemImage: "puzzlepiece.extension",
                        description: Text("Pair with maxmini-host to automatically load host-defined controls and actions without updating iOS.")
                    )
                }
            } else {
                ForEach(store.dynamicModules) { module in
                    Section {
                        if let subtitle = module.subtitle, !subtitle.isEmpty {
                            Text(subtitle)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }

                        ForEach(module.fields) { field in
                            dynamicFieldRow(module: module, field: field)
                        }

                        ForEach(module.actions) { action in
                            dynamicActionRow(action: action)
                        }
                    } header: {
                        HStack(spacing: 6) {
                            Image(systemName: module.icon ?? "slider.horizontal.3")
                                .foregroundStyle(MaxminiPalette.iceBlue)
                            Text(module.title)
                            Spacer()
                            Text("v\(module.version)")
                                .font(.caption2.monospaced())
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .navigationTitle("Host Dynamic Modules")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await store.refreshDynamicModules() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .accessibilityLabel("Refresh Dynamic Modules")
            }
        }
    }

    @ViewBuilder
    private var compatibilityBadge: some View {
        switch store.compatibilityStatus {
        case .compatible:
            Text("Seamless")
                .font(.caption.weight(.semibold))
                .foregroundStyle(MaxminiPalette.listeningGreen)
        case .forwardCompatibleNewerHost(let hostProto, _):
            Text("Forward-Compat (Host p\(hostProto))")
                .font(.caption.weight(.semibold))
                .foregroundStyle(MaxminiPalette.iceBlue)
        case .upgradeRequired(let minProto, _):
            Text("SideStore Upgrade Needed (min p\(minProto))")
                .font(.caption.weight(.semibold))
                .foregroundStyle(MaxminiPalette.awaitingCoral)
        case .unknown:
            Text("Offline Preview")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    @ViewBuilder
    private func dynamicFieldRow(module: DynamicModuleDTO, field: DynamicFieldDTO) -> some View {
        switch field.kind {
        case .boolean:
            Toggle(isOn: Binding(
                get: { field.value.boolValue },
                set: { newVal in
                    Task { await store.updateDynamicField(moduleId: module.moduleId, key: field.key, value: .bool(newVal)) }
                }
            )) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(field.label)
                        .font(.subheadline)
                    if let desc = field.description {
                        Text(desc)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .tint(MaxminiPalette.iceBlue)

        case .enumField:
            let options = field.options ?? []
            VStack(alignment: .leading, spacing: 4) {
                Picker(field.label, selection: Binding(
                    get: { field.value.stringValue },
                    set: { newVal in
                        Task { await store.updateDynamicField(moduleId: module.moduleId, key: field.key, value: .string(newVal)) }
                    }
                )) {
                    ForEach(options) { opt in
                        Text(opt.label).tag(opt.value)
                    }
                }
                if let desc = field.description {
                    Text(desc)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }

        case .string:
            let draftKey = "\(module.moduleId)::\(field.key)"
            VStack(alignment: .leading, spacing: 6) {
                Text(field.label)
                    .font(.subheadline)
                if let desc = field.description {
                    Text(desc)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                HStack(spacing: 8) {
                    TextField(
                        field.placeholder ?? field.label,
                        text: Binding(
                            get: { textDrafts[draftKey] ?? field.value.stringValue },
                            set: { textDrafts[draftKey] = $0 }
                        )
                    )
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.caption.monospaced())
                    .padding(8)
                    .background(MaxminiPalette.innerRecessedSurface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))

                    Button("Save") {
                        let val = textDrafts[draftKey] ?? field.value.stringValue
                        Task { await store.updateDynamicField(moduleId: module.moduleId, key: field.key, value: .string(val)) }
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
            }
            .padding(.vertical, 2)

        case .number:
            let stepVal = field.step ?? 1
            let minVal = field.min ?? 0
            let maxVal = field.max ?? 1000
            Stepper(
                value: Binding(
                    get: { field.value.doubleValue },
                    set: { newVal in
                        Task { await store.updateDynamicField(moduleId: module.moduleId, key: field.key, value: .number(newVal)) }
                    }
                ),
                in: minVal...maxVal,
                step: stepVal
            ) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(field.label): \(String(format: "%.0f", field.value.doubleValue))")
                        .font(.subheadline)
                    if let desc = field.description {
                        Text(desc)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }
            }

        case .unknown(let rawKind):
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text(field.label).font(.subheadline)
                    Spacer()
                    Text(field.value.stringValue)
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)
                }
                Text("Host-defined field type '\(rawKind)' (read-only forward-compatible view)")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder
    private func dynamicActionRow(action: DynamicActionDTO) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                runningActionId = action.actionId
                Task {
                    let res = await store.runDynamicAction(action.actionId)
                    actionFeedback[action.actionId] = res
                    runningActionId = nil
                }
            } label: {
                HStack(spacing: 10) {
                    if runningActionId == action.actionId {
                        ProgressView()
                            .controlSize(.small)
                    } else {
                        Image(systemName: action.icon ?? "bolt.fill")
                            .foregroundStyle(actionTint(action.style))
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(action.label)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(actionTint(action.style))
                        if let desc = action.description {
                            Text(desc)
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    Image(systemName: "play.circle.fill")
                        .foregroundStyle(actionTint(action.style).opacity(0.85))
                }
            }
            .buttonStyle(.plain)
            .disabled(runningActionId != nil)

            if let result = actionFeedback[action.actionId] {
                HStack(spacing: 6) {
                    Image(systemName: result.ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                        .font(.caption)
                        .foregroundStyle(result.ok ? MaxminiPalette.listeningGreen : MaxminiPalette.awaitingCoral)
                    Text(result.message)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .padding(.top, 2)
            }
        }
    }

    private func actionTint(_ style: DynamicActionStyleDTO) -> Color {
        switch style {
        case .primary: return MaxminiPalette.iceBlue
        case .destructive: return MaxminiPalette.awaitingCoral
        case .secondary, .unknown: return MaxminiPalette.primaryText
        }
    }
}
