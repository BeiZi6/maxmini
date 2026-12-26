import SwiftUI
import QuickLook
import UIKit

private struct ArtifactExport: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        UIDocumentPickerViewController(forExporting: [url], asCopy: true)
    }
    func updateUIViewController(_ controller: UIDocumentPickerViewController, context: Context) {}
}

struct SunnyArtifactRow: View {
    @Environment(AppStore.self) private var store
    let file: ArtifactRecordDTO
    @State private var busy = false
    @State private var preview: URL?
    @State private var exportURL: URL?
    @State private var pending: String?
    @State private var grantID: String?
    @State private var failure: String?

    private var status: String {
        if file.superseded == true { return "旧版 · 已替换" }
        if file.revoked == true { return "已撤回" }
        if !file.available { return "旧记录 · 请重新交付" }
        return ["active": "已授权", "revoked": "链接已撤销", "expired": "授权已过期"][file.grantState ?? ""] ?? "未授权"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(file.name, systemImage: file.mimeType.hasPrefix("image/") ? "photo" : "doc.text").font(.subheadline.weight(.medium))
            Text("\(file.role == "deliverable" ? "交付物" : "证据") · \(status) · \(ByteCountFormatter.string(fromByteCount: Int64(file.size), countStyle: .file))")
                .font(.caption).foregroundStyle(Theme.Text.secondary)
            if let version = file.version { Text(version + (file.readVersion == version ? " · 已读" : "")).font(.caption2.monospaced()).foregroundStyle(.secondary) }
            if let failure { Text(failure).font(.caption).foregroundStyle(Theme.Status.failed) }
            if file.available {
                HStack {
                    Button("预览") { run("content") }
                    Button("下载") { run("download") }
                    Menu("管理") {
                        if (file.grants ?? []).isEmpty { Button("授权配对设备 1 小时") { run("grant") } }
                        Button("撤回文件", role: .destructive) { grantID = nil; pending = "revoke" }
                    }
                    if busy { ProgressView() }
                }
                ForEach(file.grants ?? []) { grant in
                    HStack {
                        Text(Date(timeIntervalSince1970: Double(grant.expiresAtMs) / 1000), style: .time).font(.caption)
                        Text("到期").font(.caption)
                        Button("按授权取件") { run("download", grant.id) }
                        Button("撤销授权", role: .destructive) { grantID = grant.id; pending = "revoke-link" }
                    }
                }
            }
        }
        .buttonStyle(.borderless)
        .disabled(busy || store.routeKind == .disconnected)
        .quickLookPreview($preview)
        .sheet(isPresented: Binding(get: { exportURL != nil }, set: { if !$0 { exportURL = nil } })) {
            if let exportURL { ArtifactExport(url: exportURL) }
        }
        .confirmationDialog(pending == "revoke" ? "撤回文件及全部链接？" : "撤销这条授权？", isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }), titleVisibility: .visible, presenting: pending) { action in
            Button("确认", role: .destructive) { run(action, grantID) }
        }
        .onChange(of: store.connectionGeneration) { _, _ in preview = nil; exportURL = nil; pending = nil }
        .onChange(of: file.available) { _, valid in if !valid { preview = nil; exportURL = nil; pending = nil } }
        .task(id: file.grants?.map(\.expiresAtMs).min()) {
            guard let expiry = file.grants?.map(\.expiresAtMs).min() else { return }
            let delay = Double(expiry) / 1000 - Date.now.timeIntervalSince1970
            guard delay > 0 && delay < 86401 else { return }
            do { try await Task.sleep(for: .seconds(delay + 0.2)); await store.refreshArtifacts() } catch {}
        }
    }

    private func run(_ action: String, _ id: String? = nil) {
        guard !busy, file.available, !store.isUIAuditFixtureMode else { return }
        busy = true
        failure = nil
        SunnyHaptics.crystallineTick()
        Task {
            defer { busy = false }
            do {
                switch action {
                case "content": preview = try await store.artifactPreviewURL(file)
                case "download": exportURL = try await store.artifactPreviewURL(file, grantID: id, download: true)
                default: try await store.client.changeArtifact(file, action: action, grantID: id)
                }
            } catch { failure = error.localizedDescription }
            await store.refreshArtifacts()
        }
    }
}
