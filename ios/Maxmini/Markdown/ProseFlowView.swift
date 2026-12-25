import SwiftUI
import UIKit

/// 120Hz Soft Streaming Fade Renderer (ProseFlow + StreamPacer).
/// Renders Markdown paragraphs and fenced code blocks cleanly while softly fading newly
/// revealed streaming chunks. Preserves native text selection & copyability, and reveals
/// full text immediately when accessibilityReduceMotion is enabled or StreamPacer is holding.
struct ProseFlowView: View {
    let markdown: String
    let isStreaming: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var revealedCount: Int = 0

    private struct Block: Identifiable {
        enum Kind { case prose(String), code(language: String, body: String) }
        let id: Int
        let kind: Kind
    }

    private var effectiveText: String {
        if !isStreaming || reduceMotion || StreamPacer.isHolding {
            return markdown
        }
        let clamped = min(max(revealedCount, 0), markdown.count)
        return String(markdown.prefix(clamped))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(parseBlocks(effectiveText)) { block in
                switch block.kind {
                case .prose(let text):
                    proseTextView(text)
                case .code(let lang, let codeBody):
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text(lang.isEmpty ? "code" : lang)
                                .font(.caption2.monospaced())
                                .foregroundStyle(MaxminiPalette.secondaryText)
                            Spacer()
                            Button {
                                UIPasteboard.general.string = codeBody
                            } label: {
                                Label("Copy", systemImage: "doc.on.doc")
                                    .font(.caption2)
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(MaxminiPalette.iceBlue)
                        }
                        ScrollView(.horizontal, showsIndicators: false) {
                            Text(codeBody)
                                .font(.footnote.monospaced())
                                .foregroundStyle(MaxminiPalette.coolSilver)
                                .textSelection(.enabled)
                        }
                    }
                    .padding(12)
                    .background(MaxminiPalette.innerRecessedSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .stroke(MaxminiPalette.cardBorder, lineWidth: 1)
                    )
                }
            }
        }
        .onAppear {
            revealedCount = isStreaming && !reduceMotion ? max(0, markdown.count - 12) : markdown.count
        }
        .task(id: markdown) {
            guard isStreaming, !reduceMotion else {
                revealedCount = markdown.count
                return
            }
            if revealedCount > markdown.count {
                revealedCount = markdown.count
            }
            while revealedCount < markdown.count && !Task.isCancelled {
                let remaining = markdown.count - revealedCount
                let step = max(2, min(remaining, remaining > 40 ? 10 : 4))
                withAnimation(.easeOut(duration: 0.14)) {
                    revealedCount = min(markdown.count, revealedCount + step)
                }
                let nanos = UInt64(StreamPacer.redrawInterval * 1_000_000_000)
                try? await Task.sleep(nanoseconds: nanos)
            }
        }
    }

    @ViewBuilder
    private func proseTextView(_ text: String) -> some View {
        let splitIndex = isStreaming && !reduceMotion && text.count > 16
            ? text.index(text.endIndex, offsetBy: -min(16, text.count))
            : text.endIndex
        let settled = String(text[..<splitIndex])
        let tail = String(text[splitIndex...])

        if tail.isEmpty {
            markdownAttributedText(settled)
                .textSelection(.enabled)
        } else {
            Text("\(markdownTextSegment(settled, opacity: 1.0))\(markdownTextSegment(tail, opacity: 0.72))")
                .animation(.easeOut(duration: 0.16), value: text.count)
                .textSelection(.enabled)
        }
    }

    private func markdownAttributedText(_ source: String) -> Text {
        if let attr = try? AttributedString(
            markdown: source,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        ) {
            return Text(attr).foregroundColor(MaxminiPalette.primaryText)
        }
        return Text(source).foregroundColor(MaxminiPalette.primaryText)
    }

    private func markdownTextSegment(_ source: String, opacity: Double) -> Text {
        if let attr = try? AttributedString(
            markdown: source,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        ) {
            return Text(attr).foregroundColor(MaxminiPalette.primaryText.opacity(opacity))
        }
        return Text(source).foregroundColor(MaxminiPalette.primaryText.opacity(opacity))
    }

    private func parseBlocks(_ input: String) -> [Block] {
        var result: [Block] = []
        var lines = input.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var inFence = false
        var fenceLang = ""
        var buffer: [String] = []
        var idx = 0

        func flushProse() {
            let joined = buffer.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !joined.isEmpty {
                result.append(Block(id: idx, kind: .prose(joined)))
                idx += 1
            }
            buffer.removeAll()
        }

        if lines.isEmpty { lines = [input] }
        for line in lines {
            if line.trimmingCharacters(in: .whitespaces).hasPrefix("\u{60}\u{60}\u{60}") {
                if !inFence {
                    flushProse()
                    inFence = true
                    fenceLang = line.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "\u{60}", with: "").trimmingCharacters(in: .whitespaces)
                } else {
                    result.append(Block(id: idx, kind: .code(language: fenceLang, body: buffer.joined(separator: "\n"))))
                    idx += 1
                    buffer.removeAll()
                    inFence = false
                    fenceLang = ""
                }
            } else {
                buffer.append(line)
            }
        }
        if inFence {
            result.append(Block(id: idx, kind: .code(language: fenceLang, body: buffer.joined(separator: "\n"))))
        } else {
            flushProse()
        }
        return result
    }
}
