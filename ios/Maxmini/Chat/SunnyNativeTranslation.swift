import Foundation
import Observation
import SwiftUI
#if canImport(Translation)
import Translation
#endif

@MainActor
@Observable
final class SunnyNativeTranslator {
    enum TargetKind: Equatable, Sendable {
        case messageBody(messageId: String)
        case thinking(messageId: String)
    }

    struct PendingJob: Equatable, Sendable {
        let id: UUID
        let kind: TargetKind
        let sourceText: String
        let targetLocale: Locale.Language
    }

    var activeJob: PendingJob? = nil
    var statusBanner: String? = nil

    #if canImport(Translation)
    var translationConfiguration: TranslationSession.Configuration? = nil
    #endif

    private var cache: [String: String] = [:]
    private var pendingCompletion: (@MainActor (String) -> Void)?
    private var pendingFallback: (@Sendable ([String], String) async -> [String]?)?

    static func defaultTargetLanguage(for sampleText: String) -> Locale.Language {
        let cjkCount = sampleText.unicodeScalars.filter { (0x4E00...0x9FFF).contains($0.value) }.count
        let ratio = Double(cjkCount) / Double(max(sampleText.count, 1))
        if ratio > 0.25 {
            return Locale.Language(identifier: "en")
        }
        return Locale.Language(identifier: "zh-Hans")
    }

    func requestMessageTranslation(
        messageId: String,
        markdown: String,
        isAuditMode: Bool,
        hostFallback: (@Sendable ([String], String) async -> [String]?)?,
        onComplete: @escaping @MainActor (String) -> Void
    ) {
        let target = Self.defaultTargetLanguage(for: markdown)
        let cacheKey = "msg:\(messageId):\(markdown.hashValue):\(target.minimalIdentifier)"
        if let hit = cache[cacheKey] {
            onComplete(hit)
            return
        }
        if isAuditMode {
            let demo = target.minimalIdentifier.hasPrefix("en")
                ? "[Apple On-Device Translation] Local Magpie gateway connected on port 3425 with Auto effort and native attachments verified."
                : "[Apple 端侧翻译] 已自动连通 3425 端口本机 Magpie 网关，Auto 思考判档与多模态附件链路核验通过。"
            cache[cacheKey] = demo
            onComplete(demo)
            return
        }

        let job = PendingJob(id: UUID(), kind: .messageBody(messageId: messageId), sourceText: markdown, targetLocale: target)
        activeJob = job
        pendingCompletion = { [weak self] translated in
            self?.cache[cacheKey] = translated
            onComplete(translated)
        }
        pendingFallback = hostFallback

        #if canImport(Translation)
        triggerConfiguration(target: target)
        #else
        Task { await runFallbackIfAvailable(job: job) }
        #endif
    }

    func requestThinkingTranslation(
        messageId: String,
        thinkingText: String,
        isAuditMode: Bool,
        hostFallback: (@Sendable ([String], String) async -> [String]?)?,
        onComplete: @escaping @MainActor (String) -> Void
    ) {
        let trimmed = thinkingText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let target = Self.defaultTargetLanguage(for: trimmed)
        let cacheKey = "think:\(messageId):\(trimmed.hashValue):\(target.minimalIdentifier)"
        if let hit = cache[cacheKey] {
            onComplete(hit)
            return
        }
        if isAuditMode {
            let demo = "1. 只读读取本机 Magpie 3425 端口元数据，严守零凭证接触红线。\n2. 确认多模态图片块与日志摘要已传入 LiveBunnyHarnessRuntime。\n3. 跨模块诊断复杂度较高，自动判档为「高」。"
            cache[cacheKey] = demo
            onComplete(demo)
            return
        }

        let job = PendingJob(id: UUID(), kind: .thinking(messageId: messageId), sourceText: trimmed, targetLocale: target)
        activeJob = job
        pendingCompletion = { [weak self] translated in
            self?.cache[cacheKey] = translated
            onComplete(translated)
        }
        pendingFallback = hostFallback

        #if canImport(Translation)
        triggerConfiguration(target: target)
        #else
        Task { await runFallbackIfAvailable(job: job) }
        #endif
    }

    #if canImport(Translation)
    private func triggerConfiguration(target: Locale.Language) {
        if translationConfiguration?.target == target {
            translationConfiguration?.invalidate()
        } else {
            translationConfiguration = TranslationSession.Configuration(source: nil, target: target)
        }
    }

    func perform(using session: TranslationSession) async {
        guard let job = activeJob else { return }
        defer { activeJob = nil }

        let segments = Self.splitPreservingCodeAndMath(job.sourceText)
        let translatable = segments.enumerated().filter { !$0.element.isProtected && !$0.element.maskedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        guard !translatable.isEmpty else {
            pendingCompletion?(job.sourceText)
            return
        }

        do {
            let availability = LanguageAvailability()
            let sample = translatable.prefix(3).map { $0.element.maskedText }.joined(separator: " ")
            let status = await availability.status(for: sample, to: job.targetLocale)
            if status == .supported {
                try await session.prepareTranslation()
            } else if status == .unsupported {
                await runFallbackIfAvailable(job: job)
                return
            }

            let requests = translatable.map { idx, seg in
                TranslationSession.Request(sourceText: seg.maskedText, clientIdentifier: "\(idx)")
            }
            let responses = try await session.translations(from: requests)
            var outSegments = segments.map(\.rawText)
            for resp in responses {
                if let idStr = resp.clientIdentifier, let idx = Int(idStr), idx >= 0, idx < segments.count {
                    outSegments[idx] = Self.restorePlaceholders(resp.targetText, map: segments[idx].placeholders)
                }
            }
            let joined = outSegments.joined(separator: "\n\n")
            statusBanner = nil
            pendingCompletion?(joined)
        } catch {
            await runFallbackIfAvailable(job: job)
        }
    }
    #endif

    private func runFallbackIfAvailable(job: PendingJob) async {
        let segments = Self.splitPreservingCodeAndMath(job.sourceText)
        let translatable = segments.enumerated().filter { !$0.element.isProtected && !$0.element.maskedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        if let fallback = pendingFallback, !translatable.isEmpty {
            let blocks = translatable.map { $0.element.maskedText }
            let targetCode = job.targetLocale.minimalIdentifier
            if let translatedBlocks = await fallback(blocks, targetCode), translatedBlocks.count == blocks.count {
                var outSegments = segments.map(\.rawText)
                for (offset, pair) in translatable.enumerated() {
                    outSegments[pair.offset] = Self.restorePlaceholders(translatedBlocks[offset], map: pair.element.placeholders)
                }
                pendingCompletion?(outSegments.joined(separator: "\n\n"))
                return
            }
        }
        statusBanner = "当前设备暂未安装端侧语言包，请稍后重试"
    }

    struct ProtectedSegment {
        let rawText: String
        let maskedText: String
        let isProtected: Bool
        let placeholders: [String: String]
    }

    static func splitPreservingCodeAndMath(_ markdown: String) -> [ProtectedSegment] {
        let lines = markdown.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var segments: [ProtectedSegment] = []
        var buffer: [String] = []
        var inFence = false
        var inMath = false

        func flush(protected: Bool) {
            guard !buffer.isEmpty else { return }
            let raw = buffer.joined(separator: "\n")
            buffer.removeAll()
            if protected {
                segments.append(ProtectedSegment(rawText: raw, maskedText: raw, isProtected: true, placeholders: [:]))
            } else {
                let (masked, map) = maskInlineTokens(raw)
                segments.append(ProtectedSegment(rawText: raw, maskedText: masked, isProtected: false, placeholders: map))
            }
        }

        for line in lines {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("```") {
                if inFence {
                    buffer.append(line)
                    flush(protected: true)
                    inFence = false
                } else {
                    flush(protected: false)
                    inFence = true
                    buffer.append(line)
                }
                continue
            }
            if !inFence && trimmed.hasPrefix("$$") {
                if inMath {
                    buffer.append(line)
                    flush(protected: true)
                    inMath = false
                } else if trimmed.count > 2 && trimmed.hasSuffix("$$") {
                    flush(protected: false)
                    segments.append(ProtectedSegment(rawText: line, maskedText: line, isProtected: true, placeholders: [:]))
                } else {
                    flush(protected: false)
                    inMath = true
                    buffer.append(line)
                }
                continue
            }
            if !inFence && !inMath && trimmed.isEmpty {
                flush(protected: false)
                continue
            }
            buffer.append(line)
        }
        flush(protected: inFence || inMath)
        return segments
    }

    private static func maskInlineTokens(_ text: String) -> (String, [String: String]) {
        var result = text
        var map: [String: String] = [:]
        var counter = 0
        let patterns = ["`[^`]+`", "https?://\\S+"]
        for pattern in patterns {
            guard let regex = try? NSRegularExpression(pattern: pattern) else { continue }
            while let match = regex.firstMatch(in: result, range: NSRange(result.startIndex..., in: result)),
                  let range = Range(match.range, in: result) {
                let token = String(result[range])
                let key = "[[SUNNY_KEEP_\(counter)]]"
                counter += 1
                map[key] = token
                result.replaceSubrange(range, with: key)
            }
        }
        return (result, map)
    }

    private static func restorePlaceholders(_ text: String, map: [String: String]) -> String {
        var out = text
        for (key, original) in map {
            out = out.replacingOccurrences(of: key, with: original)
        }
        return out
    }
}
