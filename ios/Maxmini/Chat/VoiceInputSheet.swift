import AVFoundation
import Speech
import SwiftUI
import ThinkingOrbsKit

struct VoiceInputSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    let onInsertText: (String) -> Void

    @State private var isRecording = false
    @State private var transcript = ""
    @State private var isPolishing = false
    @State private var statusText = "Tap microphone to dictate to Sunny"
    @State private var audioEngine = AVAudioEngine()
    @State private var recognitionTask: SFSpeechRecognitionTask?
    @State private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?

    private var isVoiceMarqueeActive: Bool {
        isRecording && store.marqueeOnVoiceListening
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 22) {
                Spacer(minLength: 12)

                VStack(spacing: 12) {
                    SunnyOrbView(
                        orbState: isRecording ? .listening : .idle,
                        size: .px64,
                        paused: !isRecording
                    )
                    .frame(width: 88, height: 88)

                    Text(statusText)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(isRecording ? MaxminiPalette.listeningGreen : MaxminiPalette.secondaryText)

                    if isRecording {
                        Text(store.marqueeOnVoiceListening ? "语音聆听跑马灯已开启" : "语音聆听跑马灯已关闭（静音克制模式）")
                            .font(.caption2)
                            .foregroundStyle(MaxminiPalette.mutedText)
                    }
                }

                TextEditor(text: $transcript)
                    .scrollContentBackground(.hidden)
                    .foregroundStyle(MaxminiPalette.primaryText)
                    .padding(14)
                    .frame(minHeight: 128, maxHeight: 184)
                    .background(MaxminiPalette.innerRecessedSurface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .stroke(MaxminiPalette.cardBorder, lineWidth: 1)
                    )
                    .maxminiMarqueeGlow(
                        activity: isRecording ? .listening : .idle,
                        isEnabled: store.marqueeOnVoiceListening,
                        cornerRadius: 18,
                        lineWidth: 1.75,
                        glowFalloff: 6.5,
                        audioLevel: isRecording ? 0.55 : 0.0
                    )
                    .accessibilityIdentifier("voice.transcript.card")
                    .accessibilityValue(isVoiceMarqueeActive ? "marquee:active" : "marquee:idle")
                    .padding(.horizontal, 24)

                HStack(spacing: 12) {
                    Button {
                        if isRecording {
                            stopRecording()
                        } else if store.isUIAuditFixtureMode {
                            isRecording = true
                            statusText = "Listening… tap Stop when done"
                        } else {
                            startRecording()
                        }
                    } label: {
                        Label(isRecording ? "Stop" : "Dictate", systemImage: isRecording ? "stop.fill" : "mic.fill")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.glassProminent)
                    .tint(isRecording ? MaxminiPalette.awaitingCoral : MaxminiPalette.listeningGreen)
                    .accessibilityIdentifier("voice.toggleRecord")

                    if store.utilityConfig.features.dictationPolish {
                        Button {
                            Task { await polishCurrentTranscript() }
                        } label: {
                            Label(isPolishing ? "Polishing…" : "Polish", systemImage: "wand.and.stars")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.glass)
                        .disabled(transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isPolishing)
                    }
                }
                .padding(.horizontal, 24)

                Spacer()
            }
            .background(MaxminiPalette.canvasBackground.ignoresSafeArea())
            .navigationTitle("Voice Input")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        stopRecording()
                        dismiss()
                    }
                    .accessibilityIdentifier("voice.cancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Insert") {
                        stopRecording()
                        onInsertText(transcript.trimmingCharacters(in: .whitespacesAndNewlines))
                        dismiss()
                    }
                    .disabled(transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .onAppear {
                if store.isUIAuditFixtureMode && store.auditVoiceListeningActive {
                    isRecording = true
                    statusText = "Listening… 正在聆听语音指令"
                    if transcript.isEmpty {
                        transcript = "Sunny，帮我核验 iOS 26 暗色和亮色模式的工作台卡片层次，并确认静止态没有任何常驻跑马灯。"
                    }
                }
            }
            .onDisappear { stopRecording() }
        }
    }

    private func startRecording() {
        SFSpeechRecognizer.requestAuthorization { auth in
            Task { @MainActor in
                guard auth == .authorized else {
                    statusText = "Speech recognition permission denied. You can still type or paste."
                    return
                }
                beginRecognitionSession()
            }
        }
    }

    private func beginRecognitionSession() {
        stopRecording()
        guard let recognizer = SFSpeechRecognizer(), recognizer.isAvailable else {
            statusText = "Speech recognizer unavailable on this device."
            return
        }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: .duckOthers)
            try session.setActive(true, options: .notifyOthersOnDeactivation)

            let request = SFSpeechAudioBufferRecognitionRequest()
            request.shouldReportPartialResults = true
            recognitionRequest = request

            let inputNode = audioEngine.inputNode
            let format = inputNode.outputFormat(forBus: 0)
            inputNode.removeTap(onBus: 0)
            inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
                request.append(buffer)
            }
            audioEngine.prepare()
            try audioEngine.start()
            isRecording = true
            statusText = "Listening… tap Stop when done"

            recognitionTask = recognizer.recognitionTask(with: request) { result, error in
                Task { @MainActor in
                    if let result {
                        transcript = result.bestTranscription.formattedString
                    }
                    if error != nil || (result?.isFinal ?? false) {
                        stopRecording()
                    }
                }
            }
        } catch {
            statusText = "Audio capture error: \(error.localizedDescription)"
            stopRecording()
        }
    }

    private func stopRecording() {
        if audioEngine.isRunning {
            audioEngine.stop()
            audioEngine.inputNode.removeTap(onBus: 0)
        }
        recognitionRequest?.endAudio()
        recognitionRequest = nil
        recognitionTask?.cancel()
        recognitionTask = nil
        isRecording = false
    }

    private func polishCurrentTranscript() async {
        let raw = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty else { return }
        isPolishing = true
        defer { isPolishing = false }
        if store.routeKind == .disconnected || store.isUIAuditFixtureMode {
            transcript = raw
                .replacingOccurrences(of: "嗯，", with: "")
                .replacingOccurrences(of: "那个，", with: "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            statusText = "Polished locally"
            return
        }
        do {
            let res = try await store.client.polishDictation(transcript: raw)
            transcript = res.polishedText
            statusText = "Polished via \(res.source)"
        } catch {
            statusText = error.localizedDescription
        }
    }
}
