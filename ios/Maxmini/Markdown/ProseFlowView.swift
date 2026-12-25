import SwiftUI
import UIKit

/// 120Hz Soft Streaming Fade Renderer (ProseFlow + StreamPacer).
/// Renders Markdown headings, lists, paragraphs, and fenced code blocks cleanly while softly
/// fading newly revealed streaming chunks. Adapts seamlessly across Dark and Light modes.
struct ProseFlowView: View {
    let markdown: String
    let isStreaming: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var revealedCount: Int = 0

    private struct Block: Identifiable {
        enum Kind {
            case heading(String)
            case prose(String)
            case code(language: String, body: String)
        }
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
                case .heading(let title):
                    Text(title)
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(MaxminiPalette.primaryText)
                        .padding(.top, 2)
                case .prose(let text):
                    proseTextView(text)
                case .code(let lang, let codeBody):
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text(lang.isEmpty ? "code" : lang)
                                .font(.caption2.monospaced().weight(.medium))
                                .foregroundStyle(MaxminiPalette.secondaryText)
                            Spacer()
                            Button {
                                UIPasteboard.general.string = codeBody
                            } label: {
                                Label("Copy", systemImage: "doc.on.doc")
                                    .font(.caption2.weight(.medium))
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(MaxminiPalette.iceBlue)
                        }
                        ScrollView(.horizontal, showsIndicators: false) {
                            Text(codeBody)
                                .font(.caption.monospaced())
                                .foregroundStyle(MaxminiPalette.codeBlockText)
                                .textSelection(.enabled)
                        }
                    }
                    .padding(12)
                    .background(MaxminiPalette.codeBlockBackground, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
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
                .font(.subheadline)
                .lineSpacing(3)
                .textSelection(.enabled)
        } else {
            Text("\(markdownTextSegment(settled, opacity: 1.0))\(markdownTextSegment(tail, opacity: 0.72))")
                .font(.subheadline)
                .lineSpacing(3)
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
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("\u{60}\u{60}\u{60}") {
                if !inFence {
                    flushProse()
                    inFence = true
                    fenceLang = trimmed.replacingOccurrences(of: "\u{60}", with: "").trimmingCharacters(in: .whitespaces)
                } else {
                    result.append(Block(id: idx, kind: .code(language: fenceLang, body: buffer.joined(separator: "\n"))))
                    idx += 1
                    buffer.removeAll()
                    inFence = false
                    fenceLang = ""
                }
            } else if !inFence && (trimmed.hasPrefix("### ") || trimmed.hasPrefix("## ")) {
                flushProse()
                let clean = trimmed.replacingOccurrences(of: #"^#{2,3}\s+"#, with: "", options: .regularExpression)
                result.append(Block(id: idx, kind: .heading(clean)))
                idx += 1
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
