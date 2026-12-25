@preconcurrency import AVFoundation
import SwiftUI
import UIKit

/// Pairing & QR Scanner View.
/// Enforces DistortionWavesKit UIKit isolation: camera AVCaptureVideoPreviewLayer is
/// torn down completely before displaying PairingHandoffWaveCard (.horizontal, .ocean).
struct PairingView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    @State private var manualURI = ""
    @State private var isShowingScanner = false
    @State private var errorMessage: String?

    var body: some View {
        @Bindable var app = store
        NavigationStack {
            ScrollView {
                VStack(spacing: 18) {
                    if isShowingScanner {
                        QRScannerRepresentable { scanned in
                            isShowingScanner = false
                            handleScannedString(scanned)
                        }
                        .frame(height: 280)
                        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                        .overlay(alignment: .topTrailing) {
                            Button("Close Camera") {
                                isShowingScanner = false
                            }
                            .buttonStyle(.glass)
                            .padding(12)
                        }
                    } else {
                        PairingHandoffWaveCard(
                            isPaired: store.routeKind != .disconnected,
                            hostLabel: store.hostDisplayName,
                            transportSummary: store.routeKind.label
                        )
                    }

                    VStack(alignment: .leading, spacing: 12) {
                        Text("Pair via QR Code or maxmini://connect URI")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(MaxminiPalette.primaryText)

                        Button {
                            isShowingScanner.toggle()
                        } label: {
                            Label(
                                isShowingScanner ? "Stop Camera Scanner" : "Scan Pairing QR Code",
                                systemImage: "qrcode.viewfinder"
                            )
                            .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.glassProminent)
                        .tint(MaxminiPalette.iceBlue)

                        TextField("maxmini://connect?r=…&r2=…&d=…&k=…&lan=…", text: $manualURI)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .font(.caption.monospaced())
                            .padding(12)
                            .background(MaxminiPalette.innerRecessedSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                        Button("Apply Pairing Link") {
                            handleScannedString(manualURI)
                        }
                        .buttonStyle(.glass)
                        .disabled(manualURI.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                        Divider().overlay(Color.white.opacity(0.08))

                        Text("Direct LAN Host Address")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(MaxminiPalette.secondaryText)

                        TextField("http://192.168.1.x:18788", text: $app.lanHostInput)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .font(.caption.monospaced())
                            .padding(12)
                            .background(MaxminiPalette.innerRecessedSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                        Button("Connect & Sync Now") {
                            Task { await store.connectAndSync() }
                        }
                        .buttonStyle(.glass)

                        if let errorMessage {
                            Text(errorMessage)
                                .font(.caption)
                                .foregroundStyle(MaxminiPalette.awaitingCoral)
                        }
                    }
                    .padding(18)
                    .background(MaxminiPalette.cardSurface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                }
                .padding(16)
            }
            .background(MaxminiPalette.canvasBackground.ignoresSafeArea())
            .navigationTitle("Pair Maxmini Host")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }

    private func handleScannedString(_ raw: String) {
        if let parsed = MaxminiPairingLink.parse(raw) {
            errorMessage = nil
            store.applyPairingLink(parsed, rawURI: raw)
        } else {
            errorMessage = "Expected a valid maxmini://connect?r=...&d=...&k=... URI."
        }
    }
}

private struct QRScannerRepresentable: UIViewControllerRepresentable {
    let onCode: (String) -> Void

    func makeUIViewController(context: Context) -> QRScannerController {
        let vc = QRScannerController()
        vc.onCode = onCode
        return vc
    }

    func updateUIViewController(_ uiViewController: QRScannerController, context: Context) {}
}

private final class QRScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onCode: ((String) -> Void)?
    private let session = AVCaptureSession()
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var delivered = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device),
              session.canAddInput(input) else { return }
        session.addInput(input)

        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]

        let preview = AVCaptureVideoPreviewLayer(session: session)
        preview.videoGravity = .resizeAspectFill
        preview.frame = view.bounds
        view.layer.addSublayer(preview)
        previewLayer = preview

        let captureSession = session
        DispatchQueue.global(qos: .userInitiated).async {
            captureSession.startRunning()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        let captureSession = session
        DispatchQueue.global(qos: .userInitiated).async {
            if captureSession.isRunning { captureSession.stopRunning() }
        }
    }

    nonisolated func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard let obj = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              let value = obj.stringValue else { return }
        Task { @MainActor in
            guard !self.delivered else { return }
            self.delivered = true
            self.onCode?(value)
        }
    }
}
