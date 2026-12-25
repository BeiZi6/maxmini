@preconcurrency import AVFoundation
import Accelerate
import Observation
@preconcurrency import Speech
import SwiftUI
import UIKit

/// Real-time audio spectrum & Speech-to-Text engine powering the B-version dot-matrix mountain wave.
@MainActor
@Observable
final class VoiceSpectrumRecorder {
    var isRecording = false
    var transcript = ""
    var settledPrefix = ""
    var emergingTail = ""
    var emergingGeneration: Int = 0
    var elapsedSeconds: Int = 0
    var audioLevel: Double = 0.0
    var spectrumBands: [Double] = Array(repeating: 0.08, count: 24)
    var errorMessage: String?

    private var audioEngine: AVAudioEngine?
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var timerTask: Task<Void, Never>?
    private var settleTask: Task<Void, Never>?

    var formattedElapsed: String {
        let mins = elapsedSeconds / 60
        let secs = elapsedSeconds % 60
        return String(format: "%02d:%02d", mins, secs)
    }

    func applyAuditPreviewState() {
        isRecording = true
        elapsedSeconds = 4
        settledPrefix = "Remind me to call Maya tomorrow morning, then book a quiet table "
        emergingTail = "for two"
        transcript = settledPrefix + emergingTail
        audioLevel = 0.56
        spectrumBands = [
            0.10, 0.14, 0.18, 0.25, 0.34, 0.42, 0.54, 0.68,
            0.80, 0.90, 0.98, 1.00, 0.94, 0.85, 0.74, 0.62,
            0.50, 0.40, 0.31, 0.24, 0.18, 0.14, 0.11, 0.08
        ]
        errorMessage = nil
    }

    func startRecording(isAuditMode: Bool) {
        stopRecording(keepTranscript: false)
        errorMessage = nil
        transcript = ""
        settledPrefix = ""
        emergingTail = ""
        elapsedSeconds = 0

        if isAuditMode {
            applyAuditPreviewState()
            return
        }

        SFSpeechRecognizer.requestAuthorization { [weak self] authStatus in
            Task { @MainActor [weak self] in
                guard let self else { return }
                guard authStatus == .authorized else {
                    self.errorMessage = "请在系统设置中允许语音识别权限"
                    self.isRecording = false
                    return
                }
                self.beginAudioCapture()
            }
        }
    }

    private func beginAudioCapture() {
        let audioSession = AVAudioSession.sharedInstance()
        do {
            try audioSession.setCategory(.record, mode: .measurement, options: [.duckOthers])
            try audioSession.setActive(true, options: .notifyOthersOnDeactivation)
        } catch {
            errorMessage = error.localizedDescription
            return
        }

        let engine = AVAudioEngine()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true

        let inputNode = engine.inputNode
        let recordingFormat = inputNode.outputFormat(forBus: 0)
        guard recordingFormat.sampleRate > 0, recordingFormat.channelCount > 0 else {
            errorMessage = "未检测到可用麦克风输入"
            return
        }

        Self.installAudioTap(on: inputNode, format: recordingFormat, request: request) { [weak self] bands, rms in
            Task { @MainActor [weak self] in
                self?.ingestSpectrum(bands, rms: rms)
            }
        }

        engine.prepare()
        do {
            try engine.start()
        } catch {
            inputNode.removeTap(onBus: 0)
            errorMessage = error.localizedDescription
            return
        }

        audioEngine = engine
        recognitionRequest = request
        isRecording = true
        startElapsedTimer()

        if let recognizer = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")) {
            recognitionTask = Self.startRecognitionTask(recognizer: recognizer, request: request) { [weak self] text, isFinal, errText in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    if let text {
                        self.updateTranscript(text)
                    }
                    if errText != nil || isFinal {
                        self.stopRecording(keepTranscript: true)
                    }
                }
            }
        }
    }

    func stopRecording(keepTranscript: Bool = true) {
        timerTask?.cancel()
        timerTask = nil
        settleTask?.cancel()
        settleTask = nil

        if let engine = audioEngine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            audioEngine = nil
        }
        recognitionRequest?.endAudio()
        recognitionRequest = nil
        recognitionTask?.cancel()
        recognitionTask = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)

        isRecording = false
        audioLevel = 0.0
        spectrumBands = Array(repeating: 0.05, count: 24)

        if keepTranscript {
            settledPrefix = transcript
            emergingTail = ""
        } else {
            transcript = ""
            settledPrefix = ""
            emergingTail = ""
            elapsedSeconds = 0
        }
    }

    private func startElapsedTimer() {
        timerTask?.cancel()
        timerTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard let self, self.isRecording else { break }
                self.elapsedSeconds += 1
            }
        }
    }

    private func ingestSpectrum(_ bands: [Double], rms: Double) {
        guard isRecording else { return }
        let smoothedLevel = audioLevel * 0.62 + rms * 0.38
        audioLevel = min(max(smoothedLevel, 0.0), 1.0)
        if bands.count == spectrumBands.count {
            for i in 0..<bands.count {
                let target = bands[i]
                let cur = spectrumBands[i]
                // Fast attack, smooth release for crisp mountain wave dynamics
                let alpha = target > cur ? 0.52 : 0.22
                spectrumBands[i] = cur + (target - cur) * alpha
            }
        }
    }

    private func updateTranscript(_ newText: String) {
        let trimmed = newText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed != transcript else { return }
        let old = transcript
        transcript = trimmed

        // Split newest arriving suffix so particles visually coalesce into emerging words
        if trimmed.count > old.count && trimmed.hasPrefix(old) {
            let tailCount = min(max(trimmed.count - old.count, 2), 18)
            let splitIdx = trimmed.index(trimmed.endIndex, offsetBy: -tailCount)
            settledPrefix = String(trimmed[..<splitIdx])
            emergingTail = String(trimmed[splitIdx...])
        } else if trimmed.count > 6 {
            let tailCount = min(10, trimmed.count / 3)
            let splitIdx = trimmed.index(trimmed.endIndex, offsetBy: -tailCount)
            settledPrefix = String(trimmed[..<splitIdx])
            emergingTail = String(trimmed[splitIdx...])
        } else {
            settledPrefix = ""
            emergingTail = trimmed
        }
        emergingGeneration &+= 1

        settleTask?.cancel()
        settleTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(460))
            guard !Task.isCancelled, let self, self.isRecording else { return }
            self.settledPrefix = self.transcript
            self.emergingTail = ""
        }
    }

    /// Installs the CoreAudio tap outside `@MainActor` isolation so Swift 6 never asserts main-queue on the audio thread.
    private nonisolated static func installAudioTap(
        on inputNode: AVAudioInputNode,
        format: AVAudioFormat,
        request: SFSpeechAudioBufferRecognitionRequest,
        onSpectrum: @escaping @Sendable ([Double], Double) -> Void
    ) {
        inputNode.removeTap(onBus: 0)
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            request.append(buffer)
            let (bands, rms) = extractSpectrumBands(from: buffer)
            onSpectrum(bands, rms)
        }
    }

    /// Starts Speech recognition outside `@MainActor` isolation and forwards only `Sendable` values.
    private nonisolated static func startRecognitionTask(
        recognizer: SFSpeechRecognizer,
        request: SFSpeechAudioBufferRecognitionRequest,
        onUpdate: @escaping @Sendable (_ transcript: String?, _ isFinal: Bool, _ errorMessage: String?) -> Void
    ) -> SFSpeechRecognitionTask {
        recognizer.recognitionTask(with: request) { result, error in
            let text = result?.bestTranscription.formattedString
            let isFinal = result?.isFinal ?? false
            let errText = error?.localizedDescription
            onUpdate(text, isFinal, errText)
        }
    }

    /// Computes 24 symmetric frequency/energy bands and normalized RMS level directly on the audio thread.
    private nonisolated static func extractSpectrumBands(from buffer: AVAudioPCMBuffer) -> ([Double], Double) {
        guard let channelData = buffer.floatChannelData?[0] else {
            return (Array(repeating: 0.08, count: 24), 0.0)
        }
        let frameCount = Int(buffer.frameLength)
        guard frameCount > 16 else {
            return (Array(repeating: 0.08, count: 24), 0.0)
        }

        var rms: Float = 0
        vDSP_rmsqv(channelData, 1, &rms, vDSP_Length(frameCount))
        let normRMS = min(max(Double(rms) * 8.5, 0.0), 1.0)

        let bandCount = 24
        let chunk = max(1, frameCount / bandCount)
        var rawBands = Array(repeating: 0.08, count: bandCount)
        for b in 0..<bandCount {
            let start = b * chunk
            let len = min(chunk, frameCount - start)
            guard len > 0 else { continue }
            var bandRms: Float = 0
            vDSP_rmsqv(channelData.advanced(by: start), 1, &bandRms, vDSP_Length(len))
            let energy = min(max(Double(bandRms) * 10.5, 0.06), 1.0)
            rawBands[b] = energy
        }

        // Fold into center-peaked symmetrical profile so mountain crest swells naturally at the center
        var symmetric = Array(repeating: 0.08, count: bandCount)
        let mid = Double(bandCount - 1) * 0.5
        for i in 0..<bandCount {
            let mirror = bandCount - 1 - i
            let avg = (rawBands[i] + rawBands[mirror]) * 0.5
            let dist = abs(Double(i) - mid) / max(mid, 1.0)
            let bell = exp(-dist * dist * 2.8)
            symmetric[i] = min(1.0, max(0.06, avg * (0.35 + 0.85 * bell))) 
        }
        return (symmetric, normRMS)
    }
}

/// B-Version Inline Dark-Graphite Voice Recording Capsule:
/// - Expands in-place inside the bottom composer slot (zero heavy full-screen sheet)
/// - Top-left live word-by-word transcript with misty particle-to-text condensation
/// - Top-right white dot + tabular MM:SS timer
/// - Bottom monochrome dot-matrix mountain wave driven by live AVAudioEngine spectrum
/// - Glowing circular micro-particles flying along smooth Bezier arcs from wave crests to text tip
/// - Bottom-right circular dark-charcoal Stop button; smooth post-stop Polish / Insert / Send handoff
/// - Strictly gated by `store.marqueeOnVoiceListening`, zero GPU wakeup when idle, and Reduce Motion fallback
struct VoiceDotWaveCapsuleView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let onInsertText: (String) -> Void
    let onSendText: (String) -> Void
    let onDismiss: () -> Void

    @State private var recorder = VoiceSpectrumRecorder()
    @State private var isPolishing = false
    @State private var emergingClarity: Double = 1.0

    private let capsuleShape = RoundedRectangle(cornerRadius: 22, style: .continuous)
    private let graphiteFill = Color(red: 0.098, green: 0.098, blue: 0.112)
    private let graphiteStroke = Color.white.opacity(0.11)

    private var isVoiceMarqueeActive: Bool {
        recorder.isRecording && store.marqueeOnVoiceListening
    }

    private var shouldAnimateCanvas: Bool {
        recorder.isRecording && !reduceMotion && !store.isUIAuditFixtureMode
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if recorder.isRecording {
                recordingBody
            } else {
                reviewBody
            }
        }
        .background(graphiteFill, in: capsuleShape)
        .overlay(capsuleShape.strokeBorder(graphiteStroke, lineWidth: 0.5))
        .clipShape(capsuleShape)
        .contentShape(capsuleShape)
        .maxminiMarqueeGlow(
            activity: recorder.isRecording ? .listening : .idle,
            isEnabled: store.marqueeOnVoiceListening,
            cornerRadius: 22,
            lineWidth: 1.5,
            glowFalloff: 6.0,
            audioLevel: recorder.isRecording ? max(0.40, recorder.audioLevel) : 0.0
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("voice.transcript.card")
        .accessibilityValue(isVoiceMarqueeActive ? "marquee:active" : "marquee:idle")
        .onAppear {
            recorder.startRecording(isAuditMode: store.isUIAuditFixtureMode || store.auditVoiceListeningActive)
        }
        .onDisappear {
            recorder.stopRecording(keepTranscript: false)
        }
        .onChange(of: recorder.emergingGeneration) { _, _ in
            guard !reduceMotion, !store.isUIAuditFixtureMode else {
                emergingClarity = 1.0
                return
            }
            emergingClarity = 0.0
            withAnimation(.easeOut(duration: 0.34)) {
                emergingClarity = 1.0
            }
        }
    }

    // MARK: - Active Recording State (B-Version Dot-Matrix Mountain + Arc Particles)

    private var recordingBody: some View {
        ZStack(alignment: .bottom) {
            // Dot-matrix mountain wave + flying particle arc canvas
            if reduceMotion {
                reducedMotionWaveBar
            } else if shouldAnimateCanvas {
                TimelineView(.animation(paused: !shouldAnimateCanvas)) { timeline in
                    dotWaveAndParticlesCanvas(time: timeline.date.timeIntervalSinceReferenceDate)
                }
            } else {
                // Deterministic crisp B-version snapshot for UI audit mode (zero XCUITest quiescence stall)
                dotWaveAndParticlesCanvas(time: 4.25)
            }

            // Foreground overlay: top-left live transcript, top-right dot+timer, bottom-right Stop button
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 12) {
                    liveTranscriptView
                        .frame(maxWidth: .infinity, alignment: .leading)

                    HStack(spacing: 6) {
                        Circle()
                            .fill(Color.white.opacity(0.95))
                            .frame(width: 5.5, height: 5.5)
                        Text(recorder.formattedElapsed)
                            .font(.caption.monospacedDigit().weight(.medium))
                            .foregroundStyle(Color.white.opacity(0.56))
                    }
                    .padding(.top, 3)
                }

                Spacer(minLength: 42)

                HStack(alignment: .bottom) {
                    if let err = recorder.errorMessage {
                        Text(err)
                            .font(.caption2)
                            .foregroundStyle(Theme.Status.failed)
                            .lineLimit(1)
                    }
                    Spacer()
                    Button {
                        handleStopTapped()
                    } label: {
                        ZStack {
                            Circle()
                                .fill(Color.white.opacity(0.14))
                                .frame(width: 40, height: 40)
                            RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                                .fill(Color.white)
                                .frame(width: 12, height: 12)
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("voice.toggleRecord")
                    .accessibilityLabel("Stop Recording")
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 14)
            .padding(.bottom, 12)
        }
        .frame(height: 142)
    }

    @ViewBuilder
    private var liveTranscriptView: some View {
        if recorder.transcript.isEmpty {
            Text("Listening…")
                .font(.system(size: 16, weight: .regular))
                .foregroundStyle(Color.white.opacity(0.50))
        } else {
            let blurRadius = store.isUIAuditFixtureMode ? 1.6 : (1.0 - emergingClarity) * 2.8
            let tailOpacity = store.isUIAuditFixtureMode ? 0.68 : (0.42 + 0.58 * emergingClarity)

            HStack(spacing: 0) {
                if recorder.emergingTail.isEmpty {
                    Text(recorder.settledPrefix)
                        .font(.system(size: 16, weight: .regular))
                        .foregroundStyle(Color.white.opacity(0.94))
                        .lineLimit(2)
                        .lineSpacing(3)
                } else {
                    // Combine settled crisp text with misty emerging suffix
                    let settled: Text = Text(recorder.settledPrefix)
                        .font(.system(size: 16, weight: .regular))
                        .foregroundStyle(Color.white.opacity(0.94))
                    let emerging: Text = Text(recorder.emergingTail)
                        .font(.system(size: 16, weight: .regular))
                        .foregroundStyle(Color.white.opacity(tailOpacity))
                    Text("\(settled)\(emerging)")
                        .lineLimit(2)
                        .lineSpacing(3)
                        .shadow(color: Color.white.opacity(min(0.32, blurRadius * 0.12)), radius: blurRadius * 1.4)
                }
            }
        }
    }

    private func dotWaveAndParticlesCanvas(time: TimeInterval) -> some View {
        let bands = recorder.spectrumBands
        let textLen = recorder.transcript.count
        let energy = max(recorder.audioLevel, 0.24)

        return Canvas(rendersAsynchronously: false) { ctx, size in
            let cols = 44
            let rows = 10
            let leftPad: CGFloat = 18
            let rightPad: CGFloat = 68 // clear zone for circular Stop button
            let usableWidth = max(size.width - leftPad - rightPad, 120)
            let colStep = usableWidth / CGFloat(max(cols - 1, 1))
            let rowStep: CGFloat = 6.2
            let baseY = size.height - 9.0

            var peakPoint = CGPoint(x: leftPad + usableWidth * 0.50, y: baseY - 36)
            var maxPeakHeight: CGFloat = 0

            // 1. Monochrome Dot-Matrix Mountain Wave (B-version quantized circular dots)
            for c in 0..<cols {
                let u = Double(c) / Double(max(cols - 1, 1))
                let centered = (u - 0.5) * 2.0 // -1 ... +1
                let mountainEnvelope = exp(-centered * centered * 4.2)

                let bandIdx = min(bands.count - 1, Int(u * Double(bands.count - 1))) 
                let bandVal = bands[bandIdx]
                let waveMod = 0.5 + 0.5 * sin(time * 4.4 + u * 11.5) * 0.35 + 0.5 * cos(time * 6.8 - u * 17.0) * 0.22
                let normalizedHeight = min(1.0, max(0.05, mountainEnvelope * (0.28 + 0.72 * bandVal) * (0.72 + 0.34 * waveMod))) 

                let activeRows = max(1, Int((normalizedHeight * Double(rows)).rounded()))
                let x = leftPad + CGFloat(c) * colStep
                let topY = baseY - CGFloat(activeRows - 1) * rowStep
                if CGFloat(activeRows) * rowStep > maxPeakHeight {
                    maxPeakHeight = CGFloat(activeRows) * rowStep
                    peakPoint = CGPoint(x: x, y: topY)
                }

                for r in 0..<activeRows {
                    let y = baseY - CGFloat(r) * rowStep
                    let rowNorm = Double(r) / Double(max(rows - 1, 1))
                    let coreIntensity = mountainEnvelope * (0.55 + 0.45 * (1.0 - rowNorm * 0.35))
                    let radius = CGFloat(0.95 + 1.35 * min(1.0, coreIntensity + bandVal * 0.25))
                    let alpha = min(0.98, max(0.14, 0.20 + 0.80 * coreIntensity * (r == activeRows - 1 ? 0.92 : 1.0)))

                    // Soft white halo behind brightest mountain core dots
                    if coreIntensity > 0.62 && r >= max(1, activeRows - 4) {
                        let haloR = radius * 2.2
                        let haloRect = CGRect(x: x - haloR, y: y - haloR, width: haloR * 2, height: haloR * 2)
                        ctx.fill(Path(ellipseIn: haloRect), with: .color(.white.opacity(alpha * 0.14)))
                    }

                    let dotRect = CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2)
                    ctx.fill(Path(ellipseIn: dotRect), with: .color(.white.opacity(alpha)))
                }
            }

            // 2. Glowing Circular Particles flying along graceful Bezier arcs from wave crest to text tip
            let approxCharsPerLine = max(18, Int((size.width - 110) / 8.8))
            let lineIndex = textLen > approxCharsPerLine ? 1 : 0
            let colChars = lineIndex == 0 ? textLen : min(approxCharsPerLine, textLen - approxCharsPerLine)
            let targetX = min(size.width - 92, max(36, 18 + CGFloat(colChars) * 8.4 + 6))
            let targetY: CGFloat = lineIndex == 0 ? 23 : 43
            let target = CGPoint(x: targetX, y: targetY)

            let particleCount = 24
            for p in 0..<particleCount {
                let seed = Double(p) * 1.6180339887
                let speed = 0.44 + (seed.truncatingRemainder(dividingBy: 0.28))
                let progress = (time * speed + seed).truncatingRemainder(dividingBy: 1.0)

                let spreadX = CGFloat(sin(seed * 7.3) * 24.0)
                let start = CGPoint(x: peakPoint.x + spreadX, y: peakPoint.y + CGFloat(abs(cos(seed * 5.1)) * 12.0))

                let ctrl1 = CGPoint(
                    x: start.x - 10 + CGFloat(sin(seed * 3.7) * 18),
                    y: start.y - 26 - CGFloat(energy * 14)
                )
                let ctrl2 = CGPoint(
                    x: target.x + 28 + CGFloat(cos(seed * 4.1) * 16),
                    y: target.y + 10 + CGFloat(sin(seed * 6.2) * 10)
                )

                let pt = Self.cubicBezier(p0: start, p1: ctrl1, p2: ctrl2, p3: target, t: CGFloat(progress))
                let flutter = CGFloat(sin(progress * .pi * 3.0 + seed * 9.0) * 3.2 * (1.0 - progress))
                let px = pt.x + flutter
                let py = pt.y + flutter * 0.5

                // Fade in quickly at crest, brighten mid-arc, condense cleanly at word tip
                let fadeIn = min(1.0, progress / 0.15)
                let fadeOut = min(1.0, (1.0 - progress) / 0.22)
                let alpha = fadeIn * fadeOut * (0.45 + 0.52 * energy)
                let radius = CGFloat((1.1 + 1.15 * (1.0 - progress * 0.55)) * (0.85 + 0.35 * sin(seed * 11.0)))

                if alpha > 0.04 {
                    let glowR = radius * 2.3
                    ctx.fill(
                        Path(ellipseIn: CGRect(x: px - glowR, y: py - glowR, width: glowR * 2, height: glowR * 2)),
                        with: .color(.white.opacity(alpha * 0.18))
                    )
                    ctx.fill(
                        Path(ellipseIn: CGRect(x: px - radius, y: py - radius, width: radius * 2, height: radius * 2)),
                        with: .color(.white.opacity(alpha))
                    )
                }
            }
        }
        .allowsHitTesting(false)
    }

    private var reducedMotionWaveBar: some View {
        HStack(spacing: 4) {
            ForEach(0..<16, id: \.self) { idx in
                let band = recorder.spectrumBands[min(recorder.spectrumBands.count - 1, idx)]
                Capsule()
                    .fill(Color.white.opacity(0.28 + 0.62 * band))
                    .frame(width: 3, height: max(4, CGFloat(band * 26)))
            }
        }
        .padding(.bottom, 16)
        .padding(.trailing, 48)
        .allowsHitTesting(false)
    }

    // MARK: - Post-Stop Smooth Polish / Insert / Send State

    private var reviewBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 8) {
                Text(recorder.transcript.isEmpty ? "未识别到语音内容" : recorder.transcript)
                    .font(.system(size: 15, weight: .regular))
                    .foregroundStyle(Color.white.opacity(recorder.transcript.isEmpty ? 0.50 : 0.94))
                    .lineLimit(4)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .textSelection(.enabled)

                Button {
                    onDismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Color.white.opacity(0.62))
                        .frame(width: 26, height: 26)
                        .background(Color.white.opacity(0.10), in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss Voice Input")
            }

            HStack(spacing: 8) {
                Button {
                    recorder.startRecording(isAuditMode: store.isUIAuditFixtureMode)
                } label: {
                    Image(systemName: "mic")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(Color.white.opacity(0.84))
                        .frame(width: 34, height: 34)
                        .background(Color.white.opacity(0.12), in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("voice.toggleRecord")
                .accessibilityLabel("Record Again")

                if store.utilityConfig.features.dictationPolish {
                    Button {
                        Task { await polishTranscript() }
                    } label: {
                        HStack(spacing: 5) {
                            if isPolishing {
                                ProgressView().controlSize(.mini).tint(.white)
                            } else {
                                Image(systemName: "wand.and.stars")
                                    .font(.system(size: 12, weight: .medium))
                            }
                            Text(isPolishing ? "Polishing…" : "Polish")
                                .font(.caption.weight(.medium))
                        }
                        .foregroundStyle(Color.white.opacity(0.92))
                        .padding(.horizontal, 11)
                        .frame(height: 34)
                        .background(Color.white.opacity(0.14), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(recorder.transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isPolishing)
                    .accessibilityIdentifier("voice.polish")
                }

                Spacer()

                Button {
                    let cleaned = recorder.transcript.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !cleaned.isEmpty { onInsertText(cleaned) }
                    onDismiss()
                } label: {
                    Text("Insert")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Color.white.opacity(0.90))
                        .padding(.horizontal, 12)
                        .frame(height: 34)
                        .background(Color.white.opacity(0.14), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(recorder.transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityIdentifier("voice.insert")

                Button {
                    let cleaned = recorder.transcript.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !cleaned.isEmpty { onSendText(cleaned) }
                    onDismiss()
                } label: {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 14, weight: .bold))
                        .foregroundStyle(Color.black)
                        .frame(width: 34, height: 34)
                        .background(Color.white, in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(recorder.transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityIdentifier("voice.send")
                .accessibilityLabel("Send Voice Message")
            }
        }
        .padding(.horizontal, 15)
        .padding(.vertical, 13)
    }

    private func handleStopTapped() {
        recorder.stopRecording(keepTranscript: true)
        if recorder.transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !store.isUIAuditFixtureMode {
            onDismiss()
        }
    }

    private func polishTranscript() async {
        let raw = recorder.transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty else { return }
        isPolishing = true
        defer { isPolishing = false }

        if store.routeKind == .disconnected || store.isUIAuditFixtureMode {
            let cleaned = raw
                .replacingOccurrences(of: "嗯", with: "")
                .replacingOccurrences(of: "那个", with: "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            recorder.transcript = cleaned.isEmpty ? raw : cleaned
            return
        }
        if let res = try? await store.client.polishDictation(transcript: raw) {
            recorder.transcript = res.polishedText
        }
    }

    private static func cubicBezier(p0: CGPoint, p1: CGPoint, p2: CGPoint, p3: CGPoint, t: CGFloat) -> CGPoint {
        let u = 1 - t
        let tt = t * t
        let uu = u * u
        let uuu = uu * u
        let ttt = tt * t
        let x = uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x
        let y = uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y
        return CGPoint(x: x, y: y)
    }
}
