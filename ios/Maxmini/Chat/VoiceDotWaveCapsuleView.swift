@preconcurrency import AVFoundation
import Accelerate
import Observation
@preconcurrency import Speech
import SwiftUI
import UIKit

/// Real-time audio spectrum & Speech-to-Text engine powering the B-version 48-column dot-matrix mountain wave.
@MainActor
@Observable
final class VoiceSpectrumRecorder {
    static let columnCount = 48

    var isRecording = false
    var isPreparing = false
    var permissionDenied = false
    var transcript = ""
    var settledPrefix = ""
    var emergingTail = ""
    var emergingGeneration: Int = 0
    var elapsedSeconds: Int = 0
    var audioLevel: Double = 0.0
    var spectrumBands: [Double] = Array(repeating: 0.08, count: 24)
    var columnHeights: [Double] = Array(repeating: 0.04, count: VoiceSpectrumRecorder.columnCount)
    var errorMessage: String?

    private var hasAudioSession = false
    private var audioEngine: AVAudioEngine?
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var timerTask: Task<Void, Never>?
    private var settleTask: Task<Void, Never>?
    private var phaseClock: Double = 0.0
    private var sessionGeneration: UInt64 = 0
    private var routeObserver: NSObjectProtocol?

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
        audioLevel = 0.58
        spectrumBands = [
            0.10, 0.14, 0.18, 0.25, 0.34, 0.42, 0.54, 0.68,
            0.80, 0.90, 0.98, 1.00, 0.94, 0.85, 0.74, 0.62,
            0.50, 0.40, 0.31, 0.24, 0.18, 0.14, 0.11, 0.08
        ]
        let n = Self.columnCount
        columnHeights = (0..<n).map { c in
            let u = Double(c) / Double(max(n - 1, 1))
            let mainRidge = exp(-4.0 * pow(u - 0.48, 2))
            let sideShoulder = 0.34 * exp(-11.0 * pow(u - 0.65, 2))
            let harmonic = 0.86 + 0.14 * sin(Double(c) * 0.78 + 1.1)
            return min(0.98, max(0.03, (mainRidge + sideShoulder) * 0.86 * harmonic))
        }
        errorMessage = nil
    }

    private nonisolated static func requestSpeechAndMicPermissions() async -> (speech: SFSpeechRecognizerAuthorizationStatus, micGranted: Bool) {
        let speechStatus: SFSpeechRecognizerAuthorizationStatus = await withCheckedContinuation { cont in
            SFSpeechRecognizer.requestAuthorization { status in
                cont.resume(returning: status)
            }
        }
        guard speechStatus == .authorized else {
            return (speechStatus, false)
        }
        let micGranted = await AVAudioApplication.requestRecordPermission()
        return (speechStatus, micGranted)
    }

    func startRecording(isAuditMode: Bool) {
        stopRecording(keepTranscript: false)
        errorMessage = nil
        permissionDenied = false
        transcript = ""
        settledPrefix = ""
        emergingTail = ""
        elapsedSeconds = 0
        phaseClock = 0.0

        if isAuditMode {
            applyAuditPreviewState()
            return
        }

        sessionGeneration &+= 1
        let gen = sessionGeneration
        isPreparing = true

        Task { @MainActor [weak self] in
            let (speechStatus, micGranted) = await Self.requestSpeechAndMicPermissions()
            guard let self, gen == self.sessionGeneration else { return }
            self.isPreparing = false

            guard speechStatus == .authorized else {
                self.permissionDenied = true
                self.errorMessage = "请在系统设置中允许语音识别权限"
                self.isRecording = false
                SunnyHaptics.gentleWarning()
                return
            }
            guard micGranted else {
                self.permissionDenied = true
                self.errorMessage = "请在系统设置中允许麦克风权限"
                self.isRecording = false
                SunnyHaptics.gentleWarning()
                return
            }
            self.beginAudioCapture(generation: gen)
        }
    }

    private func beginAudioCapture(generation: UInt64) {
        guard generation == sessionGeneration else { return }
        SunnyHapticsEngine.shared.isVoiceRecordingActive = true

        let audioSession = AVAudioSession.sharedInstance()
        do {
            try audioSession.setCategory(
                .playAndRecord,
                mode: .measurement,
                options: [.defaultToSpeaker, .allowBluetoothHFP, .duckOthers]
            )
            try audioSession.setActive(true)
            hasAudioSession = true
        } catch {
            SunnyHapticsEngine.shared.isVoiceRecordingActive = false
            errorMessage = "音频会话启动失败：\(error.localizedDescription)"
            return
        }

        guard audioSession.isInputAvailable else {
            stopRecording()
            errorMessage = "未检测到可用麦克风输入"
            return
        }
        let engine = AVAudioEngine()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true

        let inputNode = engine.inputNode
        let hwFormat = inputNode.inputFormat(forBus: 0)
        let output = inputNode.outputFormat(forBus: 0)
        guard hwFormat.sampleRate > 0, hwFormat.channelCount > 0, output.sampleRate > 0, output.channelCount > 0 else {
            stopRecording()
            errorMessage = "未检测到可用麦克风输入"
            return
        }

        Self.installAudioTap(on: inputNode, request: request) { [weak self] bands, rms in
            Task { @MainActor [weak self] in
                guard let self, self.sessionGeneration == generation, self.isRecording else { return }
                self.ingestSpectrum(bands, rms: rms)
            }
        }

        routeObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: engine,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.sessionGeneration == generation, self.isRecording else { return }
                self.stopRecording(keepTranscript: true)
                self.errorMessage = "音频设备已切换，已保留已识别内容"
            }
        }

        engine.prepare()
        do {
            try engine.start()
        } catch {
            inputNode.removeTap(onBus: 0)
            stopRecording()
            errorMessage = "录音引擎启动失败：\(error.localizedDescription)"
            return
        }

        audioEngine = engine
        recognitionRequest = request
        isRecording = true
        startElapsedTimer()

        if let recognizer = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")), recognizer.isAvailable {
            recognitionTask = Self.startRecognitionTask(recognizer: recognizer, request: request) { [weak self] text, isFinal, errText in
                Task { @MainActor [weak self] in
                    guard let self, self.sessionGeneration == generation else { return }
                    if let text {
                        self.updateTranscript(text)
                    }
                    if errText != nil || isFinal {
                        self.stopRecording(keepTranscript: true)
                        if errText != nil && !isFinal { self.errorMessage = "语音识别中断，已保留文字" }
                    }
                }
            }
        } else {
            stopRecording()
            errorMessage = "语音识别暂不可用，请稍后再试"
        }
    }

    func stopRecording(keepTranscript: Bool = true) {
        sessionGeneration &+= 1
        isPreparing = false
        timerTask?.cancel()
        timerTask = nil
        settleTask?.cancel()
        settleTask = nil

        if let obs = routeObserver {
            NotificationCenter.default.removeObserver(obs)
            routeObserver = nil
        }

        if let engine = audioEngine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            audioEngine = nil
        }
        recognitionRequest?.endAudio()
        recognitionRequest = nil
        recognitionTask?.cancel()
        recognitionTask = nil
        isRecording = false
        audioLevel = 0.0
        SunnyHapticsEngine.shared.isVoiceRecordingActive = false
        if hasAudioSession {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            hasAudioSession = false
        }
        if !keepTranscript {
            transcript = ""
            settledPrefix = ""
            emergingTail = ""
        }
    }

    private func startElapsedTimer() {
        timerTask?.cancel()
        timerTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled, let self, self.isRecording else { break }
                self.elapsedSeconds += 1
            }
        }
    }

    private func ingestSpectrum(_ bands: [Double], rms: Double) {
        guard isRecording else { return }
        phaseClock += 0.045
        let smoothedLevel = audioLevel * 0.62 + rms * 0.38
        audioLevel = min(max(smoothedLevel, 0.0), 1.0)

        let n = Self.columnCount
        if columnHeights.count != n {
            columnHeights = Array(repeating: 0.04, count: n)
        }

        let shoulderCenter = 0.64 + 0.05 * sin(1.7 * phaseClock)
        var updated = columnHeights
        for c in 0..<n {
            let u = Double(c) / Double(max(n - 1, 1))
            let envelope = exp(-4.0 * pow(u - 0.48, 2)) + 0.34 * exp(-11.0 * pow(u - shoulderCenter, 2))
            let bandIdx = min(max(bands.count - 1, 0), Int(u * Double(max(bands.count - 1, 1))))
            let bandVal = bands.isEmpty ? rms : bands[bandIdx]
            let target = min(1.0, max(0.03, envelope * (0.20 + 0.80 * bandVal))) 
            let cur = columnHeights[c]
            // Asymmetric fast-attack / slow-release acoustic inertia
            let alpha = target > cur ? 0.56 : 0.16
            updated[c] = cur + (target - cur) * alpha
        }

        // Lateral neighbor wave coupling for organic traveling mountain ripples
        var coupled = updated
        for c in 1..<(n - 1) {
            let ripple = updated[c] + 0.14 * (updated[c - 1] + updated[c + 1] - 2.0 * updated[c])
            coupled[c] = min(1.0, max(0.03, ripple))
        }
        columnHeights = coupled

        if spectrumBands.count == 24 {
            for i in 0..<24 {
                spectrumBands[i] = coupled[min(n - 1, i * 2)]
            }
        }
    }

    private func updateTranscript(_ newText: String) {
        let trimmed = newText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed != transcript else { return }
        let old = transcript
        transcript = trimmed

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

    private nonisolated static func installAudioTap(
        on inputNode: AVAudioInputNode,
        request: SFSpeechAudioBufferRecognitionRequest,
        onSpectrum: @escaping @Sendable ([Double], Double) -> Void
    ) {
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: nil) { buffer, _ in
            guard buffer.frameLength > 0 else { return }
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

    /// Computes 48 asymmetric harmonic energy bands and normalized RMS directly on the audio thread.
    private nonisolated static func extractSpectrumBands(from buffer: AVAudioPCMBuffer) -> ([Double], Double) {
        let bandCount = 48
        guard let channelData = buffer.floatChannelData?[0] else {
            return (Array(repeating: 0.06, count: bandCount), 0.0)
        }
        let frameCount = Int(buffer.frameLength)
        guard frameCount > 16 else {
            return (Array(repeating: 0.06, count: bandCount), 0.0)
        }

        var rms: Float = 0
        vDSP_rmsqv(channelData, 1, &rms, vDSP_Length(frameCount))
        let normRMS = min(max(Double(rms) * 8.5, 0.0), 1.0)

        let chunk = max(1, frameCount / bandCount)
        var rawBands = Array(repeating: 0.06, count: bandCount)
        for b in 0..<bandCount {
            let start = b * chunk
            let len = min(chunk, frameCount - start)
            guard len > 0 else { continue }
            var bandRms: Float = 0
            vDSP_rmsqv(channelData.advanced(by: start), 1, &bandRms, vDSP_Length(len))
            rawBands[b] = min(max(Double(bandRms) * 10.5, 0.05), 1.0)
        }

        // Preserve odd/even harmonic asymmetry instead of strict left-right mirroring
        var asymmetric = Array(repeating: 0.06, count: bandCount)
        for i in 0..<bandCount {
            let partner = bandCount - 1 - i
            let blend = (i % 2 == 0) ? (0.72 * rawBands[i] + 0.28 * rawBands[partner]) : (0.58 * rawBands[i] + 0.42 * rawBands[(i + 7) % bandCount])
            asymmetric[i] = min(1.0, max(0.05, blend))
        }
        return (asymmetric, normRMS)
    }
}

/// B-Version Inline Dark-Graphite Voice Recording Capsule:
/// - Morphs in place in the composer slot
/// - Top-left live word-by-word transcript with misty particle-to-text condensation
/// - Top-right white dot + tabular MM:SS timer
/// - Bottom 48-column asymmetric dot-matrix mountain wave with sub-pixel top growth & 2D shimmer
/// - Fast-launch / viscous-condensation circular micro-particles flying to active word tip
/// - Strictly gated by `store.marqueeOnVoiceListening`, zero GPU wakeup when idle, and Reduce Motion fallback
struct VoiceDotWaveCapsuleView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @Environment(\.scenePhase) private var scenePhase
    let triggerOrigin: MarqueeTriggerOrigin
    let onInsertText: (String) -> Void
    let onSendText: (String) -> Void
    let onDismiss: () -> Void

    @State private var recorder = VoiceSpectrumRecorder()
    @State private var isPolishing = false
    @State private var emergingClarity: Double = 1.0

    private let capsuleShape = RoundedRectangle(cornerRadius: 22, style: .continuous)
    private let graphiteFill = Color(red: 0.098, green: 0.098, blue: 0.112)

    private var isVoiceMarqueeActive: Bool {
        recorder.isRecording && store.marqueeOnVoiceListening
    }

    private var shouldAnimateCanvas: Bool {
        recorder.isRecording && scenePhase == .active && !reduceMotion && !store.isUIAuditFixtureMode
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if recorder.isPreparing {
                HStack {
                    ProgressView().tint(.white)
                    Text("正在准备语音输入…").foregroundStyle(.white)
                    Spacer()
                    Button("取消") { recorder.stopRecording(); onDismiss() }.tint(.white)
                }.padding()
            } else if recorder.isRecording {
                recordingBody
            } else {
                reviewBody
            }
        }
        .background(graphiteFill, in: capsuleShape)
        .overlay(
            capsuleShape.strokeBorder(
                LinearGradient(
                    colors: [Color.white.opacity(0.14), Color.white.opacity(0.06)],
                    startPoint: .top,
                    endPoint: .bottom
                ),
                lineWidth: 0.5
            )
        )
        .clipShape(capsuleShape)
        .contentShape(capsuleShape)
        .maxminiMarqueeGlow(
            activity: recorder.isRecording ? .listening : .idle,
            isEnabled: store.marqueeOnVoiceListening,
            cornerRadius: 22,
            lineWidth: 1.5,
            glowFalloff: 6.0,
            audioLevel: recorder.isRecording ? max(0.40, recorder.audioLevel) : 0.0,
            triggerOrigin: triggerOrigin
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
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { recorder.stopRecording(keepTranscript: true) }
        }
        .onChange(of: recorder.emergingGeneration) { _, _ in
            guard !reduceMotion, !store.isUIAuditFixtureMode else {
                emergingClarity = 1.0
                return
            }
            emergingClarity = 0.0
            withAnimation(MotionTokens.resolve(MotionTokens.decelerate, reduceMotion: reduceMotion)) {
                emergingClarity = 1.0
            }
        }
    }

    // MARK: - Active Recording State (B-Version 48-Column Dot-Matrix Mountain + Arc Particles)

    private var recordingBody: some View {
        ZStack(alignment: .bottom) {
            if reduceMotion {
                reducedMotionWaveBar
            } else if shouldAnimateCanvas {
                TimelineView(.animation(paused: !shouldAnimateCanvas)) { timeline in
                    dotWaveAndParticlesCanvas(time: timeline.date.timeIntervalSinceReferenceDate)
                }
            } else {
                dotWaveAndParticlesCanvas(time: 4.25)
            }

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
                HStack(spacing: 8) {
                    Text(err)
                        .font(.caption2)
                        .foregroundStyle(Theme.Status.waiting)
                        .lineLimit(2)
                    Spacer(minLength: 4)
                    if recorder.permissionDenied, let url = URL(string: UIApplication.openSettingsURLString) {
                        Button("前往设置") {
                            UIApplication.shared.open(url)
                        }
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Color.white)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(Color.white.opacity(0.16), in: Capsule())
                    }
                }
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
                    .buttonStyle(TactilePressableStyle(pressedScale: 0.92))
                    .accessibilityIdentifier("voice.toggleRecord")
                    .accessibilityLabel("停止录音")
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
            Text("正在聆听…")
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
        let cols = VoiceSpectrumRecorder.columnCount
        let heights = recorder.columnHeights
        let textLen = recorder.transcript.count
        let energy = max(recorder.audioLevel, 0.24)
        let silenceGated = recorder.transcript.isEmpty && recorder.audioLevel < 0.12

        return Canvas(rendersAsynchronously: false) { ctx, size in
            let rows = 12
            let leftPad: CGFloat = 14
            let rightPad: CGFloat = 66 // clear zone for circular Stop button
            let usableWidth = max(size.width - leftPad - rightPad, 120)
            let colStep = usableWidth / CGFloat(max(cols - 1, 1))
            let rowStep: CGFloat = 5.4
            let baseY = size.height - 9.0

            var peakPoint = CGPoint(x: leftPad + usableWidth * 0.48, y: baseY - 40)
            var maxPeakHeight: CGFloat = 0

            // 1. 48-Column Asymmetric Dot-Matrix Mountain Wave with sub-pixel top growth & 2D shimmer
            for c in 0..<cols {
                let u = Double(c) / Double(max(cols - 1, 1))
                let shoulderCenter = 0.64 + 0.05 * sin(1.7 * time)
                let mountainEnvelope = exp(-4.0 * pow(u - 0.48, 2)) + 0.34 * exp(-11.0 * pow(u - shoulderCenter, 2))
                let colVal = c < heights.count ? heights[c] : 0.04
                let waveMod = 0.84 + 0.16 * sin(time * 4.2 + u * 12.5) + 0.10 * cos(time * 6.5 - u * 18.0)
                let normalizedHeight = min(1.0, max(0.03, colVal * waveMod))

                let exactRows = max(0.35, normalizedHeight * 12.2)
                let fullRows = min(rows - 1, Int(floor(exactRows)))
                let frac = min(1.0, max(0.0, exactRows - Double(fullRows)))

                let x = leftPad + CGFloat(c) * colStep
                let visualHeight = CGFloat(exactRows) * rowStep
                let topY = baseY - CGFloat(max(0, fullRows)) * rowStep
                if visualHeight > maxPeakHeight {
                    maxPeakHeight = visualHeight
                    peakPoint = CGPoint(x: x, y: topY)
                }

                // Subtle baseline horizon dots along the quiet outer flanks
                if exactRows < 1.05 {
                    let rDot: CGFloat = 0.85
                    let rect = CGRect(x: x - rDot, y: baseY - rDot, width: rDot * 2, height: rDot * 2)
                    ctx.fill(Path(ellipseIn: rect), with: .color(.white.opacity(0.14)))
                    continue
                }

                for r in 0...fullRows {
                    let y = baseY - CGFloat(r) * rowStep
                    let rowNorm = Double(r) / Double(max(rows - 1, 1))
                    let shimmer = 0.68 + 0.32 * sin(Double(c) * 1.9 + Double(r) * 2.7 - time * 4.1)
                    let coreIntensity = min(1.0, mountainEnvelope * (0.54 + 0.46 * (1.0 - rowNorm * 0.32)))
                    var radius = CGFloat(0.95 + 1.25 * min(1.0, coreIntensity * shimmer + colVal * 0.22))
                    var alpha = min(0.98, max(0.14, (0.20 + 0.78 * coreIntensity) * shimmer))

                    // Sub-pixel continuous emergence on the top fractional dot (zero whole-dot popping)
                    if r == fullRows {
                        radius *= CGFloat(0.32 + 0.68 * frac)
                        alpha *= max(0.08, frac)
                    }

                    if coreIntensity > 0.62 && r >= max(1, fullRows - 4) && shimmer > 0.82 {
                        let haloR = radius * 2.15
                        let haloRect = CGRect(x: x - haloR, y: y - haloR, width: haloR * 2, height: haloR * 2)
                        ctx.fill(Path(ellipseIn: haloRect), with: .color(.white.opacity(alpha * 0.14)))
                    }

                    let dotRect = CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2)
                    ctx.fill(Path(ellipseIn: dotRect), with: .color(.white.opacity(alpha)))
                }
            }

            // 2. Nonlinear Fast-Launch / Viscous-Condensation Particles (silence-gated at 0:00)
            let activeParticles = silenceGated ? 0 : Int(14 + 12 * min(1.0, energy * 1.4))
            if activeParticles > 0 {
                let approxCharsPerLine = max(18, Int((size.width - 110) / 8.6))
                let lineIndex = textLen > approxCharsPerLine ? 1 : 0
                let colChars = lineIndex == 0 ? textLen : min(approxCharsPerLine, textLen - approxCharsPerLine)
                let targetX = min(size.width - 92, max(36, 18 + CGFloat(colChars) * 8.2 + 6))
                let targetY: CGFloat = lineIndex == 0 ? 23 : 43
                let target = CGPoint(x: targetX, y: targetY)

                for p in 0..<activeParticles {
                    let seed = Double(p) * 1.6180339887
                    let speed = 0.44 + (seed.truncatingRemainder(dividingBy: 0.28))
                    let rawProgress = (time * speed + seed).truncatingRemainder(dividingBy: 1.0)
                    let tEased = MotionTokens.particleCondenseProgress(rawProgress)

                    let spreadX = CGFloat(sin(seed * 7.3) * 22.0)
                    let start = CGPoint(x: peakPoint.x + spreadX, y: peakPoint.y + CGFloat(abs(cos(seed * 5.1)) * 10.0))

                    let ctrl1 = CGPoint(
                        x: start.x - 10 + CGFloat(sin(seed * 3.7) * 18),
                        y: start.y - 26 - CGFloat(energy * 14)
                    )
                    let ctrl2 = CGPoint(
                        x: target.x + 24 + CGFloat(cos(seed * 4.1) * 14),
                        y: target.y + 8 + CGFloat(sin(seed * 6.2) * 8)
                    )

                    let pt = Self.cubicBezier(p0: start, p1: ctrl1, p2: ctrl2, p3: target, t: tEased)
                    let dampEnvelope = pow(1.0 - Double(tEased), 1.75)
                    let flutter = CGFloat(sin(Double(tEased) * .pi * 3.0 + seed * 9.0) * 3.2 * dampEnvelope)
                    let px = pt.x + flutter
                    let py = pt.y + flutter * 0.45

                    let fadeIn = min(1.0, rawProgress / 0.14)
                    let fadeOut = min(1.0, (1.0 - rawProgress) / 0.24)
                    let alpha = fadeIn * fadeOut * (0.48 + 0.50 * energy)
                    let radius = CGFloat((1.05 + 1.15 * (1.0 - Double(tEased) * 0.58)) * (0.85 + 0.35 * sin(seed * 11.0)))

                    if alpha > 0.04 {
                        let glowR = radius * 2.25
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
            if let error = recorder.errorMessage {
                Text(error).font(.footnote).foregroundStyle(.white)
                if recorder.permissionDenied {
                    Button("前往系统设置") {
                        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                    }.tint(.white)
                }
            }
            HStack(alignment: .top, spacing: 8) {
                Text(recorder.transcript.isEmpty ? "未识别到语音内容" : recorder.transcript)
                    .font(.system(size: 15, weight: .regular))
                    .foregroundStyle(Color.white.opacity(recorder.transcript.isEmpty ? 0.50 : 0.94))
                    .lineLimit(4)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .textSelection(.enabled)

                Button {
                    SunnyHaptics.composerMorphClose()
                    onDismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Color.white.opacity(0.62))
                        .frame(width: 26, height: 26)
                        .background(Color.white.opacity(0.10), in: Circle())
                }
                .buttonStyle(TactilePressableStyle(pressedScale: 0.92))
                .accessibilityLabel("关闭语音输入")
            }

            HStack(spacing: 8) {
                Button {
                    SunnyHaptics.lightTap()
                    recorder.startRecording(isAuditMode: store.isUIAuditFixtureMode)
                } label: {
                    Image(systemName: "mic")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(Color.white.opacity(0.84))
                        .frame(width: 34, height: 34)
                        .background(Color.white.opacity(0.12), in: Circle())
                }
                .buttonStyle(TactilePressableStyle(pressedScale: 0.92))
                .accessibilityIdentifier("voice.toggleRecord")
                .accessibilityLabel("重新录音")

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
                            Text(isPolishing ? "润色中…" : "润色")
                                .font(.caption.weight(.medium))
                        }
                        .foregroundStyle(Color.white.opacity(0.92))
                        .padding(.horizontal, 11)
                        .frame(height: 34)
                        .background(Color.white.opacity(0.14), in: Capsule())
                    }
                    .buttonStyle(TactilePressableStyle(pressedScale: 0.95))
                    .disabled(recorder.transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isPolishing)
                    .accessibilityIdentifier("voice.polish")
                }

                Spacer()

                Button {
                    SunnyHaptics.lightTap()
                    let cleaned = recorder.transcript.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !cleaned.isEmpty { onInsertText(cleaned) }
                    onDismiss()
                } label: {
                    Text("插入")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Color.white.opacity(0.90))
                        .padding(.horizontal, 12)
                        .frame(height: 34)
                        .background(Color.white.opacity(0.14), in: Capsule())
                }
                .buttonStyle(TactilePressableStyle(pressedScale: 0.95))
                .disabled(recorder.transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityIdentifier("voice.insert")

                Button {
                    SunnyHaptics.rigidLatch(intensity: 0.8)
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
                .buttonStyle(TactilePressableStyle(pressedScale: 0.92))
                .disabled(recorder.transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityIdentifier("voice.send")
                .accessibilityLabel("发送语音转写")
            }
        }
        .padding(.horizontal, 15)
        .padding(.vertical, 13)
    }

    private func handleStopTapped() {
        SunnyHaptics.rigidLatch(intensity: 0.72)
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

        if store.isUIAuditFixtureMode {
            let cleaned = raw
                .replacingOccurrences(of: "嗯", with: "")
                .replacingOccurrences(of: "那个", with: "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            recorder.transcript = cleaned.isEmpty ? raw : cleaned
            SunnyHaptics.copySuccess()
            return
        }
        guard store.routeKind != .disconnected,
              let res = try? await store.client.polishDictation(transcript: raw),
              !res.polishedText.isEmpty else { recorder.errorMessage = "润色失败，已保留原文"; return }
        guard !recorder.isRecording, !recorder.isPreparing, recorder.transcript == raw else { return }
        recorder.transcript = res.polishedText
        recorder.errorMessage = nil
        SunnyHaptics.copySuccess()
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
