import SwiftUI
import UIKit

/// Full-format Alma-style editorial Markdown renderer with smooth streaming fade.
/// Pure Swift / SwiftUI (zero non-MIT dependencies) supporting:
/// - H1–H6 headings, bold/italic/strikethrough/inline code, clickable links
/// - Ordered, unordered, nested lists, and GFM task checkboxes (- [ ] / - [x])
/// - Blockquotes, GFM tables (with column alignment & horizontal scroll)
/// - Fenced code blocks (language badge, lightweight syntax coloring, horizontal scroll, one-tap copy)
/// - Horizontal rules, inline/block image cards, and LaTeX inline & block math formatting
struct ProseFlowView: View {
    let markdown: String
    let isStreaming: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @State private var revealedCount: Int = 0

    private var visibleText: String {
        guard isStreaming, !reduceMotion else { return markdown }
        let limit = min(max(revealedCount, 0), markdown.count)
        if limit >= markdown.count { return markdown }
        let idx = markdown.index(markdown.startIndex, offsetBy: limit)
        return String(markdown[..<idx])
    }

    var body: some View {
        let blocks = MarkdownBlockParser.parse(visibleText)
        let lastBlockId = blocks.last?.id

        VStack(alignment: .leading, spacing: 11) {
            ForEach(blocks) { block in
                renderBlock(block, isTrailingActive: isStreaming && !reduceMotion && block.id == lastBlockId)
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: 4)))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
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
                withAnimation(MotionTokens.resolve(MotionTokens.decelerate, reduceMotion: reduceMotion)) {
                    revealedCount = min(markdown.count, revealedCount + step)
                }
                let nanos = UInt64(StreamPacer.redrawInterval * 1_000_000_000)
                try? await Task.sleep(nanoseconds: nanos)
            }
        }
    }

    // MARK: - Block Rendering

    @ViewBuilder
    private func renderBlock(_ block: MarkdownBlock, isTrailingActive: Bool) -> some View {
        switch block.kind {
        case .heading(let level, let title):
            headingView(level: level, text: title)

        case .prose(let text):
            proseTextView(text, applyStreamingTailFade: isTrailingActive)

        case .code(let language, let codeBody):
            MarkdownCodeBlockCard(language: language, bodyText: codeBody)

        case .mathBlock(let latex):
            MarkdownMathBlockCard(latex: latex)

        case .table(let headers, let alignments, let rows):
            MarkdownTableCard(headers: headers, alignments: alignments, rows: rows)

        case .list(let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(items) { item in
                    listItemView(item)
                }
            }

        case .blockquote(let lines):
            blockquoteView(lines)

        case .image(let alt, let urlString):
            MarkdownImageCard(alt: alt, urlString: urlString)

        case .thematicBreak:
            Rectangle()
                .fill(Theme.Surface.separator)
                .frame(height: 0.75)
                .padding(.vertical, 4)
        }
    }

    private func headingView(level: Int, text: String) -> some View {
        let font: Font = switch level {
        case 1: .title2.weight(.bold)
        case 2: .title3.weight(.semibold)
        case 3: .headline.weight(.semibold)
        case 4: .subheadline.weight(.semibold)
        case 5: .footnote.weight(.semibold)
        default: .caption.weight(.semibold)
        }
        let topPad: CGFloat = level <= 2 ? 6 : 3
        return VStack(alignment: .leading, spacing: 5) {
            inlineMarkdownText(text, opacity: 1.0)
                .font(font)
                .foregroundStyle(Theme.Text.primary)
                .textSelection(.enabled)
            if level <= 2 {
                Rectangle()
                    .fill(Theme.Surface.separator.opacity(0.65))
                    .frame(height: 0.5)
            }
        }
        .padding(.top, topPad)
    }

    @ViewBuilder
    private func proseTextView(_ text: String, applyStreamingTailFade: Bool) -> some View {
        if applyStreamingTailFade && text.count > 24 {
            let i1 = text.index(text.endIndex, offsetBy: -24)
            let i2 = text.index(text.endIndex, offsetBy: -12)
            let i3 = text.index(text.endIndex, offsetBy: -4)
            let settled = String(text[..<i1])
            let tier1 = String(text[i1..<i2])
            let tier2 = String(text[i2..<i3])
            let tier3 = String(text[i3...])
            Text("\(inlineMarkdownText(settled, opacity: 1.0))\(inlineMarkdownText(tier1, opacity: 0.84))\(inlineMarkdownText(tier2, opacity: 0.62))\(inlineMarkdownText(tier3, opacity: 0.38))")
                .font(.body)
                .lineSpacing(3.5)
                .animation(MotionTokens.resolve(MotionTokens.decelerate, reduceMotion: reduceMotion), value: text.count)
                .textSelection(.enabled)
        } else if applyStreamingTailFade && text.count > 8 {
            let splitIndex = text.index(text.endIndex, offsetBy: -min(8, text.count))
            let settled = String(text[..<splitIndex])
            let tail = String(text[splitIndex...])
            Text("\(inlineMarkdownText(settled, opacity: 1.0))\(inlineMarkdownText(tail, opacity: 0.56))")
                .font(.body)
                .lineSpacing(3.5)
                .animation(MotionTokens.resolve(MotionTokens.decelerate, reduceMotion: reduceMotion), value: text.count)
                .textSelection(.enabled)
        } else {
            inlineMarkdownText(text, opacity: 1.0)
                .font(.body)
                .lineSpacing(3.5)
                .textSelection(.enabled)
        }
    }

    private func listItemView(_ item: MarkdownListItem) -> some View {
        let clampedLevel = min(max(item.level, 0), 4)
        let indent = CGFloat(clampedLevel) * 16
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            switch item.marker {
            case .unordered:
                let glyph = clampedLevel == 0 ? "•" : (clampedLevel == 1 ? "◦" : "▪")
                Text(glyph)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.Text.secondary)
                    .frame(width: 14, alignment: .center)
            case .ordered(let number):
                Text("\(number).")
                    .font(.callout.monospacedDigit().weight(.medium))
                    .foregroundStyle(Theme.Text.secondary)
                    .frame(minWidth: 20, alignment: .trailing)
            case .task(let checked):
                Image(systemName: checked ? "checkmark.square.fill" : "square")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(checked ? Theme.Status.done : Theme.Text.tertiary)
                    .frame(width: 16, alignment: .center)
            }

            let isCheckedTask: Bool = {
                if case .task(let checked) = item.marker { return checked }
                return false
            }()

            inlineMarkdownText(item.text, opacity: isCheckedTask ? 0.62 : 1.0, strikethroughOverride: isCheckedTask)
                .font(.body)
                .lineSpacing(3)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.leading, indent)
    }

    private func blockquoteView(_ lines: [String]) -> some View {
        let joined = lines.joined(separator: "\n")
        return HStack(alignment: .top, spacing: 10) {
            RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                .fill(Theme.Palette.control.opacity(0.6))
                .frame(width: 3)
            VStack(alignment: .leading, spacing: 6) {
                inlineMarkdownText(joined, opacity: 0.86)
                    .font(.body)
                    .italic()
                    .foregroundStyle(Theme.Palette.foreground2)
                    .lineSpacing(3)
                    .textSelection(.enabled)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 6)
        .padding(.horizontal, 10)
        .background(Theme.Surface.codeBlock.opacity(0.6), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func inlineMarkdownText(_ source: String, opacity: Double, strikethroughOverride: Bool = false) -> Text {
        let preprocessed = LaTeXMathFormatter.replaceInlineMath(in: source)
        if var attr = try? AttributedString(
            markdown: preprocessed,
            options: .init(
                allowsExtendedAttributes: true,
                interpretedSyntax: .inlineOnlyPreservingWhitespace,
                failurePolicy: .returnPartiallyParsedIfPossible
            )
        ) {
            let baseColor = Theme.Text.primary.opacity(opacity)
            let codeBg = Theme.Surface.inlineCode
            let linkColor = colorScheme == .dark ? Color(red: 0.62, green: 0.78, blue: 0.98) : Color(red: 0.14, green: 0.38, blue: 0.74)
            for run in attr.runs {
                let range = run.range
                if run.inlinePresentationIntent?.contains(.code) == true {
                    attr[range].swiftUI.font = .system(.callout, design: .monospaced)
                    attr[range].swiftUI.backgroundColor = codeBg
                    attr[range].swiftUI.foregroundColor = baseColor
                } else if run.link != nil {
                    attr[range].swiftUI.foregroundColor = linkColor
                    attr[range].swiftUI.underlineStyle = Text.LineStyle.single
                } else {
                    attr[range].swiftUI.foregroundColor = baseColor
                }
                if strikethroughOverride {
                    attr[range].swiftUI.strikethroughStyle = Text.LineStyle.single
                }
            }
            return Text(attr)
        }
        var fallback = Text(preprocessed).foregroundColor(Theme.Text.primary.opacity(opacity))
        if strikethroughOverride {
            fallback = fallback.strikethrough()
        }
        return fallback
    }
}

// MARK: - Code Block Card with Lightweight Syntax Highlighting & Horizontal Scroll

private struct MarkdownCodeBlockCard: View {
    let language: String
    let bodyText: String

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text(language.isEmpty ? "code" : language.lowercased())
                    .font(.caption2.monospaced().weight(.medium))
                    .foregroundStyle(Theme.Text.secondary)
                Spacer()
                Button {
                    UIPasteboard.general.string = bodyText
                    SunnyHaptics.copySuccess()
                    withAnimation(MotionTokens.resolve(MotionTokens.tactileRelease, reduceMotion: reduceMotion)) {
                        copied = true
                    }
                    Task { @MainActor in
                        try? await Task.sleep(for: .seconds(1.5))
                        withAnimation(MotionTokens.resolve(MotionTokens.exitFast, reduceMotion: reduceMotion)) {
                            copied = false
                        }
                    }
                } label: {
                    Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .font(.caption)
                        .foregroundStyle(copied ? Theme.Status.done : Theme.Palette.control)
                        .contentTransition(.symbolEffect(.replace.downUp.byLayer))
                        .scaleEffect(!reduceMotion && copied ? 1.06 : 1.0)
                }
                .buttonStyle(TactilePressableStyle(pressedScale: 0.94))
            }

            Rectangle()
                .fill(Theme.Surface.codeEdge)
                .frame(height: 0.5)

            ScrollView(.horizontal, showsIndicators: false) {
                Text(MarkdownSyntaxHighlighter.highlight(bodyText, language: language, isDark: colorScheme == .dark))
                    .font(.system(.footnote, design: .monospaced))
                    .lineSpacing(3)
                    .fixedSize(horizontal: true, vertical: false)
                    .textSelection(.enabled)
                    .padding(.trailing, 18)
                    .padding(.bottom, 2)
            }
            .overlay(alignment: .trailing) {
                LinearGradient(
                    colors: [Theme.Surface.codeBlock.opacity(0.0), Theme.Surface.codeBlock],
                    startPoint: .leading,
                    endPoint: .trailing
                )
                .frame(width: 18)
                .allowsHitTesting(false)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.Surface.codeBlock, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Theme.Surface.codeEdge, lineWidth: 0.5)
        )
    }
}

// MARK: - Block LaTeX Math Card

private struct MarkdownMathBlockCard: View {
    let latex: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var copied = false

    var body: some View {
        let formatted = LaTeXMathFormatter.format(latex)
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Math")
                    .font(.caption2.monospaced().weight(.medium))
                    .foregroundStyle(Theme.Text.tertiary)
                Spacer()
                Button {
                    UIPasteboard.general.string = latex
                    SunnyHaptics.copySuccess()
                    withAnimation(MotionTokens.resolve(MotionTokens.tactileRelease, reduceMotion: reduceMotion)) {
                        copied = true
                    }
                    Task { @MainActor in
                        try? await Task.sleep(for: .seconds(1.4))
                        withAnimation(MotionTokens.resolve(MotionTokens.exitFast, reduceMotion: reduceMotion)) {
                            copied = false
                        }
                    }
                } label: {
                    Label(copied ? "Copied" : "LaTeX", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .font(.caption2)
                        .foregroundStyle(copied ? Theme.Status.done : Theme.Palette.control)
                        .contentTransition(.symbolEffect(.replace.downUp.byLayer))
                        .scaleEffect(!reduceMotion && copied ? 1.06 : 1.0)
                }
                .buttonStyle(TactilePressableStyle(pressedScale: 0.94))
            }

            ScrollView(.horizontal, showsIndicators: false) {
                Text(formatted)
                    .font(.system(.title3, design: .serif).italic())
                    .foregroundStyle(Theme.Text.primary)
                    .fixedSize(horizontal: true, vertical: false)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 4)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.Surface.codeBlock, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Theme.Surface.codeEdge, lineWidth: 0.5)
        )
    }
}

// MARK: - GFM Table Card with Column Alignment & Horizontal Scroll

private struct MarkdownTableCard: View {
    let headers: [String]
    let alignments: [MarkdownTableAlignment]
    let rows: [[String]]

    var body: some View {
        let colCount = max(headers.count, rows.map(\.count).max() ?? 0)
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                GridRow {
                    ForEach(0..<colCount, id: \.self) { c in
                        let text = c < headers.count ? headers[c] : ""
                        let align = c < alignments.count ? alignments[c] : .leading
                        cellText(text, isHeader: true, alignment: align)
                    }
                }
                .background(Theme.Surface.codeBlock)

                Divider()
                    .overlay(Theme.Surface.separator)

                ForEach(Array(rows.enumerated()), id: \.offset) { rowIdx, row in
                    GridRow {
                        ForEach(0..<colCount, id: \.self) { c in
                            let text = c < row.count ? row[c] : ""
                            let align = c < alignments.count ? alignments[c] : .leading
                            cellText(text, isHeader: false, alignment: align)
                        }
                    }
                    .background(rowIdx % 2 == 1 ? Theme.Surface.codeBlock.opacity(0.42) : Color.clear)

                    if rowIdx < rows.count - 1 {
                        Divider()
                            .overlay(Theme.Surface.separator.opacity(0.6))
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .strokeBorder(Theme.Surface.codeEdge, lineWidth: 0.5)
            )
        }
    }

    private func cellText(_ raw: String, isHeader: Bool, alignment: MarkdownTableAlignment) -> some View {
        let cleaned = LaTeXMathFormatter.replaceInlineMath(in: raw)
        let rendered: Text = {
            if let attr = try? AttributedString(markdown: cleaned, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) {
                return Text(attr)
            }
            return Text(cleaned)
        }()
        return rendered
            .font(isHeader ? .footnote.weight(.semibold) : .footnote)
            .foregroundStyle(isHeader ? Theme.Text.primary : Theme.Palette.foreground2)
            .multilineTextAlignment(alignment.textAlignment)
            .frame(minWidth: 72, maxWidth: 260, alignment: alignment.frameAlignment)
            .padding(.horizontal, 11)
            .padding(.vertical, 8)
            .textSelection(.enabled)
    }
}

// MARK: - Markdown Image Card

private struct MarkdownImageCard: View {
    let alt: String
    let urlString: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let url = URL(string: urlString), (url.scheme == "http" || url.scheme == "https") {
                AsyncImage(url: url) { phase in
                    switch phase {
                    case .empty:
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text(alt.isEmpty ? "Loading image…" : alt)
                                .font(.caption)
                                .foregroundStyle(Theme.Text.secondary)
                        }
                        .frame(maxWidth: .infinity, minHeight: 90)
                        .background(Theme.Surface.codeBlock)
                    case .success(let img):
                        img
                            .resizable()
                            .scaledToFit()
                            .frame(maxWidth: .infinity, maxHeight: 280)
                    case .failure:
                        imageFallback
                    @unknown default:
                        imageFallback
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(Theme.Surface.codeEdge, lineWidth: 0.5)
                )
            } else {
                imageFallback
            }

            if !alt.isEmpty {
                Text(alt)
                    .font(.caption)
                    .foregroundStyle(Theme.Text.secondary)
            }
        }
    }

    private var imageFallback: some View {
        HStack(spacing: 8) {
            Image(systemName: "photo")
                .font(.subheadline)
                .foregroundStyle(Theme.Text.secondary)
            VStack(alignment: .leading, spacing: 2) {
                Text(alt.isEmpty ? "Image" : alt)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(Theme.Text.primary)
                Text(urlString)
                    .font(.caption2.monospaced())
                    .foregroundStyle(Theme.Text.tertiary)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(11)
        .background(Theme.Surface.codeBlock, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Theme.Surface.codeEdge, lineWidth: 0.5)
        )
    }
}

// MARK: - Block AST & Parser

enum MarkdownTableAlignment: Sendable {
    case leading
    case center
    case trailing

    var textAlignment: TextAlignment {
        switch self {
        case .leading: return .leading
        case .center: return .center
        case .trailing: return .trailing
        }
    }

    var frameAlignment: Alignment {
        switch self {
        case .leading: return .leading
        case .center: return .center
        case .trailing: return .trailing
        }
    }
}

struct MarkdownListItem: Identifiable, Sendable {
    enum Marker: Sendable {
        case unordered
        case ordered(Int)
        case task(checked: Bool)
    }
    let id: Int
    let level: Int
    let marker: Marker
    let text: String
}

struct MarkdownBlock: Identifiable, Sendable {
    enum Kind: Sendable {
        case heading(level: Int, text: String)
        case prose(String)
        case code(language: String, body: String)
        case mathBlock(String)
        case table(headers: [String], alignments: [MarkdownTableAlignment], rows: [[String]])
        case list([MarkdownListItem])
        case blockquote([String])
        case image(alt: String, url: String)
        case thematicBreak
    }
    let id: Int
    let kind: Kind
}

enum MarkdownBlockParser {
    static func parse(_ input: String) -> [MarkdownBlock] {
        let normalized = input.replacingOccurrences(of: "\r\n", with: "\n")
        let lines = normalized.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)

        var blocks: [MarkdownBlock] = []
        var proseBuffer: [String] = []
        var nextId = 0

        func appendBlock(_ kind: MarkdownBlock.Kind) {
            blocks.append(MarkdownBlock(id: nextId, kind: kind))
            nextId += 1
        }

        func flushProse() {
            let joined = proseBuffer.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !joined.isEmpty {
                appendBlock(.prose(joined))
            }
            proseBuffer.removeAll()
        }

        var i = 0
        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            // Blank line separates paragraphs
            if trimmed.isEmpty {
                flushProse()
                i += 1
                continue
            }

            // 1. Fenced code block (``` or ~~~)
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                flushProse()
                let fenceChar: Character = trimmed.hasPrefix("```") ? "`" : "~"
                let fencePrefix = String(repeating: String(fenceChar), count: 3)
                let lang = String(trimmed.drop(while: { $0 == fenceChar })).trimmingCharacters(in: .whitespaces)
                var codeLines: [String] = []
                i += 1
                while i < lines.count {
                    let candidate = lines[i].trimmingCharacters(in: .whitespaces)
                    if candidate.hasPrefix(fencePrefix) && candidate.drop(while: { $0 == fenceChar }).trimmingCharacters(in: .whitespaces).isEmpty {
                        i += 1
                        break
                    }
                    codeLines.append(lines[i])
                    i += 1
                }
                appendBlock(.code(language: lang, body: codeLines.joined(separator: "\n")))
                continue
            }

            // 2. Display math block ($$ ... $$ or \[ ... \])
            if trimmed.hasPrefix("$$") || trimmed.hasPrefix("\\[") {
                flushProse()
                let isBracket = trimmed.hasPrefix("\\[")
                let closeToken = isBracket ? "\\]" : "$$"
                let openLen = 2
                let afterOpen = String(trimmed.dropFirst(openLen)).trimmingCharacters(in: .whitespaces)
                if !afterOpen.isEmpty && afterOpen.hasSuffix(closeToken) {
                    let expr = String(afterOpen.dropLast(closeToken.count)).trimmingCharacters(in: .whitespaces)
                    appendBlock(.mathBlock(expr))
                    i += 1
                    continue
                }
                var mathLines: [String] = afterOpen.isEmpty ? [] : [afterOpen]
                i += 1
                while i < lines.count {
                    let cur = lines[i].trimmingCharacters(in: .whitespaces)
                    if cur == closeToken {
                        i += 1
                        break
                    } else if cur.hasSuffix(closeToken) {
                        let piece = String(cur.dropLast(closeToken.count)).trimmingCharacters(in: .whitespaces)
                        if !piece.isEmpty { mathLines.append(piece) }
                        i += 1
                        break
                    }
                    mathLines.append(lines[i])
                    i += 1
                }
                appendBlock(.mathBlock(mathLines.joined(separator: "\n")))
                continue
            }

            // 3. Headings H1–H6
            if let (level, title) = parseHeading(trimmed) {
                flushProse()
                appendBlock(.heading(level: level, text: title))
                i += 1
                continue
            }

            // 4. Thematic break (---, ***, ___)
            if isThematicBreak(trimmed) {
                flushProse()
                appendBlock(.thematicBreak)
                i += 1
                continue
            }

            // 5. Standalone Markdown image ![alt](url)
            if let (alt, url) = parseStandaloneImage(trimmed) {
                flushProse()
                appendBlock(.image(alt: alt, url: url))
                i += 1
                continue
            }

            // 6. GFM Table (header row + delimiter row)
            if i + 1 < lines.count,
               let headers = parseTableRow(line),
               let alignments = parseTableDelimiter(lines[i + 1], expectedColumns: headers.count) {
                flushProse()
                var rows: [[String]] = []
                i += 2
                while i < lines.count {
                    let rowLine = lines[i]
                    if rowLine.trimmingCharacters(in: .whitespaces).isEmpty { break }
                    guard let cells = parseTableRow(rowLine) else { break }
                    rows.append(cells)
                    i += 1
                }
                appendBlock(.table(headers: headers, alignments: alignments, rows: rows))
                continue
            }

            // 7. Blockquote (> ...)
            if trimmed.hasPrefix(">") {
                flushProse()
                var quoteLines: [String] = []
                while i < lines.count {
                    let qTrim = lines[i].trimmingCharacters(in: .whitespaces)
                    guard qTrim.hasPrefix(">") else { break }
                    var stripped = String(qTrim.dropFirst())
                    if stripped.hasPrefix(" ") { stripped = String(stripped.dropFirst()) }
                    quoteLines.append(stripped)
                    i += 1
                }
                appendBlock(.blockquote(quoteLines))
                continue
            }

            // 8. Ordered / Unordered / Task List
            if parseListItem(line, id: 0) != nil {
                flushProse()
                var items: [MarkdownListItem] = []
                var itemIdx = 0
                while i < lines.count {
                    if let item = parseListItem(lines[i], id: itemIdx) {
                        items.append(item)
                        itemIdx += 1
                        i += 1
                    } else if lines[i].trimmingCharacters(in: .whitespaces).isEmpty {
                        // Allow single blank line between list items only if next line is also a list item
                        if i + 1 < lines.count, parseListItem(lines[i + 1], id: itemIdx) != nil {
                            i += 1
                            continue
                        }
                        break
                    } else {
                        break
                    }
                }
                appendBlock(.list(items))
                continue
            }

            proseBuffer.append(line)
            i += 1
        }

        flushProse()
        return blocks
    }

    private static func parseHeading(_ trimmed: String) -> (Int, String)? {
        var count = 0
        for ch in trimmed {
            if ch == "#" { count += 1 } else { break }
        }
        guard count >= 1 && count <= 6 else { return nil }
        let rest = trimmed.dropFirst(count)
        guard rest.first == " " || rest.first == "\t" else { return nil }
        let title = rest.trimmingCharacters(in: .whitespaces)
        guard !title.isEmpty else { return nil }
        return (count, title)
    }

    private static func isThematicBreak(_ trimmed: String) -> Bool {
        let compact = trimmed.filter { !$0.isWhitespace }
        guard compact.count >= 3 else { return false }
        return compact.allSatisfy({ $0 == "-" }) || compact.allSatisfy({ $0 == "*" }) || compact.allSatisfy({ $0 == "_" })
    }

    private static func parseStandaloneImage(_ trimmed: String) -> (String, String)? {
        guard trimmed.hasPrefix("!["), trimmed.hasSuffix(")") else { return nil }
        guard let mid = trimmed.range(of: "](") else { return nil }
        let altStart = trimmed.index(trimmed.startIndex, offsetBy: 2)
        let alt = String(trimmed[altStart..<mid.lowerBound])
        let url = String(trimmed[mid.upperBound..<trimmed.index(before: trimmed.endIndex)]).trimmingCharacters(in: .whitespaces)
        guard !url.isEmpty, !url.contains(" ") else { return nil }
        return (alt, url)
    }

    private static func parseTableRow(_ line: String) -> [String]? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.contains("|") else { return nil }
        var body = trimmed
        if body.hasPrefix("|") { body = String(body.dropFirst()) }
        if body.hasSuffix("|") { body = String(body.dropLast()) }
        let cells = body.split(separator: "|", omittingEmptySubsequences: false).map {
            String($0).trimmingCharacters(in: .whitespaces)
        }
        return cells.count >= 2 ? cells : nil
    }

    private static func parseTableDelimiter(_ line: String, expectedColumns: Int) -> [MarkdownTableAlignment]? {
        guard let cells = parseTableRow(line), cells.count >= 2 else { return nil }
        var alignments: [MarkdownTableAlignment] = []
        for cell in cells {
            let c = cell.trimmingCharacters(in: .whitespaces)
            guard c.count >= 3 else { return nil }
            let startsColon = c.hasPrefix(":")
            let endsColon = c.hasSuffix(":")
            let inner = c.trimmingCharacters(in: CharacterSet(charactersIn: ":"))
            guard !inner.isEmpty, inner.allSatisfy({ $0 == "-" }) else { return nil }
            if startsColon && endsColon {
                alignments.append(.center)
            } else if endsColon {
                alignments.append(.trailing)
            } else {
                alignments.append(.leading)
            }
        }
        while alignments.count < expectedColumns {
            alignments.append(.leading)
        }
        return alignments
    }

    private static func parseListItem(_ line: String, id: Int) -> MarkdownListItem? {
        var leadingSpaces = 0
        var idx = line.startIndex
        while idx < line.endIndex {
            if line[idx] == " " {
                leadingSpaces += 1
                idx = line.index(after: idx)
            } else if line[idx] == "\t" {
                leadingSpaces += 2
                idx = line.index(after: idx)
            } else {
                break
            }
        }
        let level = leadingSpaces / 2
        let rest = String(line[idx...])

        // Unordered or GFM task item
        if rest.hasPrefix("- ") || rest.hasPrefix("* ") || rest.hasPrefix("+ ") {
            let body = String(rest.dropFirst(2))
            if body.hasPrefix("[ ] ") {
                return MarkdownListItem(id: id, level: level, marker: .task(checked: false), text: String(body.dropFirst(4)))
            } else if body.hasPrefix("[x] ") || body.hasPrefix("[X] ") {
                return MarkdownListItem(id: id, level: level, marker: .task(checked: true), text: String(body.dropFirst(4)))
            }
            return MarkdownListItem(id: id, level: level, marker: .unordered, text: body)
        }

        // Ordered item (e.g. "1. text" or "12) text")
        var numEnd = rest.startIndex
        while numEnd < rest.endIndex && rest[numEnd].isNumber {
            numEnd = rest.index(after: numEnd)
        }
        if numEnd > rest.startIndex && numEnd < rest.endIndex {
            let sep = rest[numEnd]
            let afterSep = rest.index(after: numEnd)
            if (sep == "." || sep == ")") && afterSep < rest.endIndex && rest[afterSep] == " " {
                if let num = Int(rest[..<numEnd]) {
                    let body = String(rest[rest.index(after: afterSep)...])
                    return MarkdownListItem(id: id, level: level, marker: .ordered(num), text: body)
                }
            }
        }
        return nil
    }
}

// MARK: - Lightweight Syntax Highlighter (Quiet Alma Palette)

enum MarkdownSyntaxHighlighter {
    private static let keywords: Set<String> = [
        "func", "let", "var", "struct", "class", "enum", "actor", "protocol", "extension", "import",
        "return", "if", "else", "guard", "switch", "case", "default", "for", "while", "in", "where",
        "async", "await", "throws", "throw", "try", "catch", "private", "public", "internal", "static",
        "const", "function", "export", "from", "type", "interface", "def", "None", "True", "False",
        "true", "false", "nil", "null", "undefined", "package", "go", "defer", "select", "chan", "range",
        "SELECT", "FROM", "WHERE", "INSERT", "UPDATE", "DELETE", "JOIN", "ORDER", "BY", "LIMIT"
    ]

    static func highlight(_ code: String, language: String, isDark: Bool) -> AttributedString {
        var attr = AttributedString(code)
        let baseColor = isDark ? Color(red: 0.90, green: 0.90, blue: 0.93) : Color(red: 0.14, green: 0.14, blue: 0.18)
        let commentColor = isDark ? Color(red: 0.50, green: 0.53, blue: 0.58) : Color(red: 0.48, green: 0.50, blue: 0.55)
        let stringColor = isDark ? Color(red: 0.55, green: 0.78, blue: 0.65) : Color(red: 0.18, green: 0.49, blue: 0.34)
        let keywordColor = isDark ? Color(red: 0.73, green: 0.66, blue: 0.92) : Color(red: 0.45, green: 0.25, blue: 0.68)
        let numberColor = isDark ? Color(red: 0.85, green: 0.70, blue: 0.50) : Color(red: 0.68, green: 0.40, blue: 0.14)
        let typeColor = isDark ? Color(red: 0.56, green: 0.75, blue: 0.89) : Color(red: 0.15, green: 0.42, blue: 0.64)

        attr.swiftUI.foregroundColor = baseColor

        func apply(pattern: String, color: Color, filter: ((String) -> Bool)? = nil) {
            guard let regex = try? NSRegularExpression(pattern: pattern, options: [.anchorsMatchLines]) else { return }
            let ns = code as NSString
            for match in regex.matches(in: code, range: NSRange(location: 0, length: ns.length)) {
                guard let swiftRange = Range(match.range, in: code) else { continue }
                if let filter, !filter(String(code[swiftRange])) { continue }
                if let lower = AttributedString.Index(swiftRange.lowerBound, within: attr),
                   let upper = AttributedString.Index(swiftRange.upperBound, within: attr) {
                    attr[lower..<upper].swiftUI.foregroundColor = color
                }
            }
        }

        apply(pattern: #"\b[A-Z][A-Za-z0-9_]*\b"#, color: typeColor)
        apply(pattern: #"\b[a-zA-Z_][a-zA-Z0-9_]*\b"#, color: keywordColor) { keywords.contains($0) }
        apply(pattern: #"\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b"#, color: numberColor)
        apply(pattern: #""(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'"#, color: stringColor)
        apply(pattern: #"//.*$|/\*[\s\S]*?\*/"#, color: commentColor)
        if ["py", "python", "sh", "bash", "zsh", "yaml", "yml", "rb", "toml"].contains(language.lowercased()) {
            apply(pattern: #"#.*$"#, color: commentColor)
        }
        return attr
    }
}

// MARK: - Pure-Swift LaTeX Math Formatter

enum LaTeXMathFormatter {
    private static let symbols: [(String, String)] = [
        ("\\alpha", "α"), ("\\beta", "β"), ("\\gamma", "γ"), ("\\delta", "δ"),
        ("\\epsilon", "ε"), ("\\varepsilon", "ε"), ("\\zeta", "ζ"), ("\\eta", "η"),
        ("\\theta", "θ"), ("\\iota", "ι"), ("\\kappa", "κ"), ("\\lambda", "λ"),
        ("\\mu", "μ"), ("\\nu", "ν"), ("\\xi", "ξ"), ("\\pi", "π"),
        ("\\rho", "ρ"), ("\\sigma", "σ"), ("\\tau", "τ"), ("\\upsilon", "υ"),
        ("\\phi", "φ"), ("\\varphi", "φ"), ("\\chi", "χ"), ("\\psi", "ψ"), ("\\omega", "ω"),
        ("\\Gamma", "Γ"), ("\\Delta", "Δ"), ("\\Theta", "Θ"), ("\\Lambda", "Λ"),
        ("\\Xi", "Ξ"), ("\\Pi", "Π"), ("\\Sigma", "Σ"), ("\\Phi", "Φ"), ("\\Psi", "Ψ"), ("\\Omega", "Ω"),
        ("\\sum", "∑"), ("\\prod", "∏"), ("\\int", "∫"), ("\\oint", "∮"),
        ("\\infty", "∞"), ("\\partial", "∂"), ("\\nabla", "∇"),
        ("\\pm", "±"), ("\\mp", "∓"), ("\\times", "×"), ("\\div", "÷"), ("\\cdot", "·"),
        ("\\leq", "≤"), ("\\le", "≤"), ("\\geq", "≥"), ("\\ge", "≥"), ("\\neq", "≠"), ("\\ne", "≠"),
        ("\\approx", "≈"), ("\\equiv", "≡"), ("\\propto", "∝"), ("\\sim", "∼"),
        ("\\rightarrow", "→"), ("\\to", "→"), ("\\leftarrow", "←"), ("\\leftrightarrow", "↔"),
        ("\\Rightarrow", "⇒"), ("\\Leftarrow", "⇐"), ("\\Leftrightarrow", "⇔"),
        ("\\in", "∈"), ("\\notin", "∉"), ("\\subset", "⊂"), ("\\subseteq", "⊆"),
        ("\\cup", "∪"), ("\\cap", "∩"), ("\\forall", "∀"), ("\\exists", "∃"),
        ("\\ldots", "…"), ("\\cdots", "⋯"), ("\\mathbb{R}", "ℝ"), ("\\mathbb{N}", "ℕ"),
        ("\\mathbb{Z}", "ℤ"), ("\\mathbb{Q}", "ℚ"), ("\\mathbb{C}", "ℂ"),
        ("\\left", ""), ("\\right", ""), ("\\,", " "), ("\\;", " "), ("\\quad", "  ")
    ]

    private static let superscripts: [Character: Character] = [
        "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
        "+": "⁺", "-": "⁻", "=": "⁼", "(": "⁽", ")": "⁾", "n": "ⁿ", "i": "ⁱ", "x": "ˣ", "k": "ᵏ", "t": "ᵗ"
    ]

    private static let subscripts: [Character: Character] = [
        "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
        "+": "₊", "-": "₋", "=": "₌", "(": "₍", ")": "₎", "i": "ᵢ", "j": "ⱼ", "k": "ₖ", "n": "ₙ", "x": "ₓ"
    ]

    static func replaceInlineMath(in text: String) -> String {
        var out = text
        // Replace \(...\)
        out = replaceMatches(in: out, pattern: #"\\\((.+?)\\\)"#) { format($0) }
        // Replace $...$ (avoid matching currency like $100 or $5.50)
        out = replaceMatches(in: out, pattern: #"(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)\$"#) { expr in
            let digitsOnly = expr.allSatisfy { $0.isNumber || $0 == "." || $0 == "," }
            if digitsOnly { return "$\(expr)$" }
            return format(expr)
        }
        return out
    }

    static func format(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        // \frac{a}{b} -> (a)/(b)
        s = replaceTwoArgCommand(in: s, command: "\\frac") { a, b in
            let fa = format(a)
            let fb = format(b)
            let wrapA = fa.contains(" ") || fa.contains("+") || fa.contains("-") ? "(\(fa))" : fa
            let wrapB = fb.contains(" ") || fb.contains("+") || fb.contains("-") ? "(\(fb))" : fb
            return "\(wrapA)/\(wrapB)"
        }
        // \sqrt{x} -> √(x)
        s = replaceOneArgCommand(in: s, command: "\\sqrt") { inner in
            let f = format(inner)
            return f.count == 1 ? "√\(f)" : "√(\(f))"
        }
        // Unwrap \text{...}, \mathrm{...}, \mathbf{...}
        for cmd in ["\\text", "\\mathrm", "\\mathbf", "\\operatorname"] {
            s = replaceOneArgCommand(in: s, command: cmd) { $0 }
        }
        // Sort longest command first so \varepsilon matches before \epsilon
        for (cmd, rep) in symbols.sorted(by: { $0.0.count > $1.0.count }) {
            s = s.replacingOccurrences(of: cmd, with: rep)
        }
        // Superscripts ^{...} and ^c
        s = replaceMatches(in: s, pattern: #"\^\{([^}]+)\}"#) { mapScript($0, table: superscripts, fallbackPrefix: "^") }
        s = replaceMatches(in: s, pattern: #"\^([0-9a-zA-Z+-])"#) { mapScript($0, table: superscripts, fallbackPrefix: "^") }
        // Subscripts _{...} and _c
        s = replaceMatches(in: s, pattern: #"_\{([^}]+)\}"#) { mapScript($0, table: subscripts, fallbackPrefix: "_") }
        s = replaceMatches(in: s, pattern: #"_([0-9a-zA-Z+-])"#) { mapScript($0, table: subscripts, fallbackPrefix: "_") }
        s = s.replacingOccurrences(of: "\\\\", with: "\n")
        return s
    }

    private static func mapScript(_ text: String, table: [Character: Character], fallbackPrefix: String) -> String {
        if text.allSatisfy({ table[$0] != nil }) {
            return String(text.compactMap { table[$0] })
        }
        return text.count == 1 ? "\(fallbackPrefix)\(text)" : "\(fallbackPrefix)(\(text))"
    }

    private static func replaceMatches(in input: String, pattern: String, transform: (String) -> String) -> String {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return input }
        var out = input
        let ns = out as NSString
        let matches = regex.matches(in: out, range: NSRange(location: 0, length: ns.length)).reversed()
        for m in matches {
            guard m.numberOfRanges >= 2,
                  let fullRange = Range(m.range, in: out),
                  let capRange = Range(m.range(at: 1), in: out) else { continue }
            out.replaceSubrange(fullRange, with: transform(String(out[capRange])))
        }
        return out
    }

    private static func replaceOneArgCommand(in input: String, command: String, transform: (String) -> String) -> String {
        var out = input
        var guardCount = 0
        while guardCount < 64, let cmdRange = out.range(of: command + "{") {
            guardCount += 1
            let argStart = cmdRange.upperBound
            guard let closeIdx = findClosingBrace(in: out, from: argStart) else { break }
            let arg = String(out[argStart..<closeIdx])
            out.replaceSubrange(cmdRange.lowerBound...closeIdx, with: transform(arg))
        }
        return out
    }

    private static func replaceTwoArgCommand(in input: String, command: String, transform: (String, String) -> String) -> String {
        var out = input
        var guardCount = 0
        while guardCount < 64, let cmdRange = out.range(of: command + "{") {
            guardCount += 1
            let arg1Start = cmdRange.upperBound
            guard let arg1End = findClosingBrace(in: out, from: arg1Start) else { break }
            let after1 = out.index(after: arg1End)
            guard after1 < out.endIndex, out[after1] == "{" else { break }
            let arg2Start = out.index(after: after1)
            guard let arg2End = findClosingBrace(in: out, from: arg2Start) else { break }
            let arg1 = String(out[arg1Start..<arg1End])
            let arg2 = String(out[arg2Start..<arg2End])
            out.replaceSubrange(cmdRange.lowerBound...arg2End, with: transform(arg1, arg2))
        }
        return out
    }

    private static func findClosingBrace(in s: String, from start: String.Index) -> String.Index? {
        var depth = 1
        var idx = start
        while idx < s.endIndex {
            if s[idx] == "{" { depth += 1 }
            else if s[idx] == "}" {
                depth -= 1
                if depth == 0 { return idx }
            }
            idx = s.index(after: idx)
        }
        return nil
    }
}
