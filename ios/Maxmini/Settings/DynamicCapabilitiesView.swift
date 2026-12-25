import SwiftUI

/// Server-driven Dynamic Capabilities Renderer (Alma monochrome grouped list styling).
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
                        .foregroundStyle(Theme.Text.primary)
                }
                LabeledContent("Protocol Negotiation") {
                    Text("Host v\(store.hostProtocolVersion) · iOS v\(MaxminiProtocolConstants.clientProtocolVersion)")
                        .font(.caption.monospaced())
                        .foregroundStyle(Theme.Text.secondary)
                }
                LabeledContent("Compatibility") {
                    compatibilityBadge
                }
                LabeledContent("Release Tracks") {
                    Text("\(store.releaseTracks.hostTrack)  /  \(store.releaseTracks.iosTrack)")
                        .font(.caption2.monospaced())
                        .foregroundStyle(Theme.Text.secondary)
                }
                if !store.hostCapabilities.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Negotiated Capabilities (\(store.hostCapabilities.count))")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Theme.Text.secondary)
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                ForEach(store.hostCapabilities, id: \.self) { cap in
                                    Text(cap)
                                        .font(.caption2.monospaced())
                                        .foregroundStyle(Theme.Palette.foreground2)
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 4)
                                        .background(Theme.Palette.muted, in: Capsule())
                                }
                            }
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
            .listRowBackground(Theme.Surface.cell)

            if store.dynamicModules.isEmpty {
                Section("Server-Driven Modules") {
                    ContentUnavailableView(
                        "No Dynamic Modules Loaded",
                        systemImage: "puzzlepiece.extension",
                        description: Text("Pair with maxmini-host to automatically load host-defined controls.")
                    )
                }
                .listRowBackground(Theme.Surface.cell)
            } else {
                ForEach(store.dynamicModules) { module in
                    Section {
                        if let subtitle = module.subtitle, !subtitle.isEmpty {
                            Text(subtitle)
                                .font(.caption)
                                .foregroundStyle(Theme.Text.secondary)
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
                                .foregroundStyle(Theme.Palette.control)
                            Text(module.title)
                            Spacer()
                            Text("v\(module.version)")
                                .font(.caption2.monospaced())
                                .foregroundStyle(Theme.Text.secondary)
                        }
                    }
                    .listRowBackground(Theme.Surface.cell)
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.grouped)
        .navigationTitle("Host Dynamic Modules")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await store.refreshDynamicModules() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .foregroundStyle(Theme.Text.primary)
                }
                .accessibilityLabel("Refresh Dynamic Modules")
            }
        }
    }

    @ViewBuilder
    private var compatibilityBadge: some View {
        switch store.compatibilityStatus {
        case .compatible:
            Text("Compatible")
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.Status.done)
        case .forwardCompatibleNewerHost(let hostProto, _):
            Text("Forward-Compat (p\(hostProto))")
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.Palette.primary)
        case .upgradeRequired(let minProto, _):
            Text("Upgrade Needed (min p\(minProto))")
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.Status.failed)
        case .unknown:
            Text("Offline Preview")
                .font(.caption)
                .foregroundStyle(Theme.Text.secondary)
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
                    Text(field.label).font(.subheadline)
                    if let desc = field.description {
                        Text(desc).font(.caption2).foregroundStyle(Theme.Text.secondary)
                    }
                }
            }
            .tint(Theme.Status.done)

        case .enumField:
            let options = field.options ?? []
            Picker(field.label, selection: Binding(
                get: { field.value.stringValue },
                set: { newVal in
                    Task { await store.updateDynamicField(moduleId: module.moduleId, key: field.key, value: .string(newVal)) }
                }
            )) {
                ForEach(options) { opt in Text(opt.label).tag(opt.value) }
            }

        case .string:
            let draftKey = "\(module.moduleId)::\(field.key)"
            VStack(alignment: .leading, spacing: 6) {
                Text(field.label).font(.subheadline)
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
                    .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 8, style: .continuous))

                    Button("Save") {
                        let val = textDrafts[draftKey] ?? field.value.stringValue
                        Task { await store.updateDynamicField(moduleId: module.moduleId, key: field.key, value: .string(val)) }
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
            }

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
                Text("\(field.label): \(String(format: "%.0f", field.value.doubleValue))")
                    .font(.subheadline)
            }

        case .unknown(let rawKind):
            HStack {
                Text(field.label).font(.subheadline)
                Spacer()
                Text("\(field.value.stringValue) (\(rawKind))")
                    .font(.caption.monospaced())
                    .foregroundStyle(Theme.Text.secondary)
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
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: action.icon ?? "bolt")
                            .foregroundStyle(actionTint(action.style))
                    }
                    Text(action.label)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(actionTint(action.style))
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.caption2)
                        .foregroundStyle(Theme.Text.tertiary)
                }
            }
            .buttonStyle(.plain)
            .disabled(runningActionId != nil)

            if let result = actionFeedback[action.actionId] {
                HStack(spacing: 6) {
                    Image(systemName: result.ok ? "checkmark.circle" : "exclamationmark.triangle")
                        .font(.caption)
                        .foregroundStyle(result.ok ? Theme.Status.done : Theme.Status.failed)
                    Text(result.message)
                        .font(.caption)
                        .foregroundStyle(Theme.Text.secondary)
                }
            }
        }
    }

    private func actionTint(_ style: DynamicActionStyleDTO) -> Color {
        switch style {
        case .primary: return Theme.Text.primary
        case .destructive: return Theme.Status.failed
        case .secondary, .unknown: return Theme.Palette.foreground2
        }
    }
}
