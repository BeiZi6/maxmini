import Foundation
import UIKit
import UniformTypeIdentifiers

/// Pure-Swift clipboard rich-text (HTML / RTF) to clean Markdown converter.
/// Preserves plain Markdown text verbatim without losing newlines, while converting
/// rich `public.html` / `public.rtf` payloads into clean GFM Markdown.
@MainActor
enum MarkdownClipboardConverter {
    static func markdownFromPasteboard(_ pasteboard: UIPasteboard = .general) -> String? {
        let plainText = pasteboard.string?.replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")

        // If plain text already contains clear Markdown syntax (e.g., copied from code editor / IDE),
        // preserve it verbatim so newlines and Markdown syntax are never mangled.
        if let plain = plainText, looksLikeMarkdownSource(plain) {
            return plain
        }

        // 1. Try public.html for lossless rich-to-Markdown conversion
        if let htmlData = pasteboard.data(forPasteboardType: UTType.html.identifier)
            ?? pasteboard.data(forPasteboardType: "public.html"),
           let html = decodeHTMLString(htmlData) {
            let converted = HTMLToMarkdownConverter.convert(html)
            if !converted.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return converted
            }
        }

        // 2. Try public.rtf via NSAttributedString -> HTML -> Markdown
        if let rtfData = pasteboard.data(forPasteboardType: UTType.rtf.identifier)
            ?? pasteboard.data(forPasteboardType: "public.rtf"),
           let attr = try? NSAttributedString(
               data: rtfData,
               options: [.documentType: NSAttributedString.DocumentType.rtf],
               documentAttributes: nil
           ),
           let htmlData = try? attr.data(
               from: NSRange(location: 0, length: attr.length),
               documentAttributes: [.documentType: NSAttributedString.DocumentType.html]
           ),
           let html = decodeHTMLString(htmlData) {
            let converted = HTMLToMarkdownConverter.convert(html)
            if !converted.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return converted
            }
        }

        return plainText
    }

    private static func decodeHTMLString(_ data: Data) -> String? {
        String(data: data, encoding: .utf8)
            ?? String(data: data, encoding: .utf16)
            ?? String(data: data, encoding: .isoLatin1)
    }

    static func looksLikeMarkdownSource(_ text: String) -> Bool {
        let patterns = [
            #"(?m)^#{1,6}\s+"#,
            #"(?m)^```"#,
            #"(?m)^[-*+]\s+\[[ xX]\]\s+"#,
            #"(?m)^\|.+\|\s*\n\|\s*:?-{3,}"#,
            #"\*\*[^*\n]+\*\*"#,
            #"\[[^\]\n]+\]\(https?://[^)\s]+\)"#,
            #"(?m)^>\s+"#,
            #"`[^`\n]+`"#
        ]
        for pattern in patterns {
            if text.range(of: pattern, options: .regularExpression) != nil {
                return true
            }
        }
        return false
    }
}

/// Pure-Swift HTML-to-Markdown converter supporting headings, bold/italic/strikethrough,
/// inline & fenced code blocks, links, images, blockquotes, nested/ordered/task lists, and GFM tables.
enum HTMLToMarkdownConverter {
    private enum Token {
        case startTag(name: String, attrs: [String: String], selfClosing: Bool)
        case endTag(name: String)
        case text(String)
    }

    private struct ListContext {
        let ordered: Bool
        var index: Int
    }

    private struct TableState {
        var rows: [[String]] = []
        var currentRow: [String] = []
        var currentCell: String = ""
        var inCell: Bool = false
        var firstRowIsHeader: Bool = false
    }

    static func convert(_ rawHTML: String) -> String {
        var cleaned = rawHTML
        cleaned = replacingRegex(cleaned, pattern: #"(?is)<!--.*?-->"#, with: "")
        cleaned = replacingRegex(cleaned, pattern: #"(?is)<(script|style|head|noscript|title|meta|link)[^>]*>.*?</\1>"#, with: "")
        cleaned = replacingRegex(cleaned, pattern: #"(?is)<(meta|link)[^>]*/?>"#, with: "")

        let tokens = tokenize(cleaned)
        var out = ""
        var inPre = false
        var preCodeLang = ""
        var preBuffer = ""
        var inInlineCode = false
        var inlineCodeBuffer = ""
        var linkStack: [(href: String, bufferStart: Int)] = []
        var linkTextStack: [String] = []
        var listStack: [ListContext] = []
        var blockquoteDepth = 0
        var tableState: TableState? = nil

        func appendText(_ s: String) {
            if inPre {
                preBuffer += s
            } else if inInlineCode {
                inlineCodeBuffer += s
            } else if !linkTextStack.isEmpty {
                linkTextStack[linkTextStack.count - 1] += s
            } else if var tbl = tableState, tbl.inCell {
                tbl.currentCell += s
                tableState = tbl
            } else {
                out += s
            }
        }

        func ensureBlankLine() {
            if tableState?.inCell == true { return }
            if out.isEmpty { return }
            if out.hasSuffix("\n\n") { return }
            if out.hasSuffix("\n") {
                out += "\n"
            } else {
                out += "\n\n"
            }
        }

        func ensureNewline() {
            if tableState?.inCell == true { return }
            if out.isEmpty || out.hasSuffix("\n") { return }
            out += "\n"
        }

        for token in tokens {
            switch token {
            case .text(let raw):
                let decoded = decodeEntities(raw)
                if inPre {
                    preBuffer += decoded
                } else {
                    let collapsed = collapseWhitespace(decoded)
                    if !collapsed.isEmpty {
                        if collapsed == " " && (out.isEmpty || out.hasSuffix("\n") || out.hasSuffix(" ")) && linkTextStack.isEmpty && tableState?.inCell != true && !inInlineCode {
                            continue
                        }
                        appendText(collapsed)
                    }
                }

            case .startTag(let name, let attrs, _):
                switch name {
                case "h1", "h2", "h3", "h4", "h5", "h6":
                    ensureBlankLine()
                    let level = Int(String(name.dropFirst())) ?? 1
                    appendText(String(repeating: "#", count: level) + " ")
                case "p", "div", "section", "article":
                    if listStack.isEmpty && tableState == nil {
                        ensureBlankLine()
                    } else if !listStack.isEmpty && !out.hasSuffix("\n") && !out.hasSuffix(" ") {
                        ensureNewline()
                    }
                case "br":
                    appendText(tableState?.inCell == true ? " " : "\n")
                case "hr":
                    ensureBlankLine()
                    appendText("---\n\n")
                case "strong", "b":
                    appendText("**")
                case "em", "i":
                    appendText("*")
                case "del", "s", "strike":
                    appendText("~~")
                case "pre":
                    ensureBlankLine()
                    inPre = true
                    preBuffer = ""
                    preCodeLang = extractLanguage(from: attrs["class"])
                case "code":
                    if inPre {
                        if preCodeLang.isEmpty {
                            preCodeLang = extractLanguage(from: attrs["class"])
                        }
                    } else {
                        inInlineCode = true
                        inlineCodeBuffer = ""
                    }
                case "a":
                    let href = (attrs["href"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    linkStack.append((href: href, bufferStart: out.count))
                    linkTextStack.append("")
                case "img":
                    let src = (attrs["src"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    let alt = decodeEntities(attrs["alt"] ?? "")
                    if !src.isEmpty {
                        appendText("![\(alt)](\(src))")
                    }
                case "blockquote":
                    ensureBlankLine()
                    blockquoteDepth += 1
                    appendText(String(repeating: "> ", count: blockquoteDepth))
                case "ul":
                    if listStack.isEmpty { ensureBlankLine() } else { ensureNewline() }
                    listStack.append(ListContext(ordered: false, index: 1))
                case "ol":
                    if listStack.isEmpty { ensureBlankLine() } else { ensureNewline() }
                    let startIdx = Int(attrs["start"] ?? "1") ?? 1
                    listStack.append(ListContext(ordered: true, index: startIdx))
                case "li":
                    ensureNewline()
                    let depth = max(0, listStack.count - 1)
                    let indent = String(repeating: "  ", count: depth)
                    if !listStack.isEmpty {
                        if listStack[listStack.count - 1].ordered {
                            let num = listStack[listStack.count - 1].index
                            listStack[listStack.count - 1].index += 1
                            appendText("\(indent)\(num). ")
                        } else {
                            appendText("\(indent)- ")
                        }
                    } else {
                        appendText("- ")
                    }
                case "input":
                    if (attrs["type"] ?? "").lowercased() == "checkbox" {
                        let checked = attrs["checked"] != nil
                        appendText(checked ? "[x] " : "[ ] ")
                    }
                case "table":
                    ensureBlankLine()
                    tableState = TableState()
                case "tr":
                    if var tbl = tableState {
                        tbl.currentRow = []
                        tableState = tbl
                    }
                case "th", "td":
                    if var tbl = tableState {
                        if name == "th" && tbl.rows.isEmpty {
                            tbl.firstRowIsHeader = true
                        }
                        tbl.inCell = true
                        tbl.currentCell = ""
                        tableState = tbl
                    }
                default:
                    break
                }

            case .endTag(let name):
                switch name {
                case "h1", "h2", "h3", "h4", "h5", "h6":
                    ensureBlankLine()
                case "p", "div", "section", "article":
                    if listStack.isEmpty && tableState == nil {
                        ensureBlankLine()
                    }
                case "strong", "b":
                    appendText("**")
                case "em", "i":
                    appendText("*")
                case "del", "s", "strike":
                    appendText("~~")
                case "code":
                    if !inPre && inInlineCode {
                        inInlineCode = false
                        let body = inlineCodeBuffer
                        inlineCodeBuffer = ""
                        let delim = body.contains("`") ? "``" : "`"
                        appendText("\(delim)\(body)\(delim)")
                    }
                case "pre":
                    if inPre {
                        inPre = false
                        let code = preBuffer.trimmingCharacters(in: CharacterSet(charactersIn: "\r\n"))
                        let lang = preCodeLang
                        preBuffer = ""
                        preCodeLang = ""
                        let fence = code.contains("```") ? "~~~~" : "```"
                        appendText("\(fence)\(lang)\n\(code)\n\(fence)\n\n")
                    }
                case "a":
                    if let link = linkStack.popLast(), let labelRaw = linkTextStack.popLast() {
                        let label = labelRaw.trimmingCharacters(in: .whitespacesAndNewlines)
                        if link.href.isEmpty || link.href == label {
                            appendText(label.isEmpty ? link.href : label)
                        } else if label.isEmpty {
                            appendText(link.href)
                        } else {
                            appendText("[\(label)](\(link.href))")
                        }
                    }
                case "blockquote":
                    blockquoteDepth = max(0, blockquoteDepth - 1)
                    ensureBlankLine()
                case "ul", "ol":
                    _ = listStack.popLast()
                    if listStack.isEmpty { ensureBlankLine() } else { ensureNewline() }
                case "li":
                    ensureNewline()
                case "th", "td":
                    if var tbl = tableState {
                        let cellText = tbl.currentCell
                            .trimmingCharacters(in: .whitespacesAndNewlines)
                            .replacingOccurrences(of: "|", with: "\\|")
                        tbl.currentRow.append(cellText)
                        tbl.currentCell = ""
                        tbl.inCell = false
                        tableState = tbl
                    }
                case "tr":
                    if var tbl = tableState, !tbl.currentRow.isEmpty {
                        tbl.rows.append(tbl.currentRow)
                        tbl.currentRow = []
                        tableState = tbl
                    }
                case "table":
                    if let tbl = tableState {
                        tableState = nil
                        out += renderGFMTable(tbl.rows)
                        ensureBlankLine()
                    }
                default:
                    break
                }
            }
        }

        return normalizeOutput(out)
    }

    private static func renderGFMTable(_ rows: [[String]]) -> String {
        guard !rows.isEmpty else { return "" }
        let colCount = rows.map(\.count).max() ?? 0
        guard colCount > 0 else { return "" }
        func padRow(_ r: [String]) -> String {
            let cells = (0..<colCount).map { $0 < r.count ? r[$0] : "" }
            return "| " + cells.joined(separator: " | ") + " |"
        }
        var lines: [String] = []
        lines.append(padRow(rows[0]))
        lines.append("| " + Array(repeating: "---", count: colCount).joined(separator: " | ") + " |")
        for row in rows.dropFirst() {
            lines.append(padRow(row))
        }
        return lines.joined(separator: "\n") + "\n"
    }

    private static func tokenize(_ html: String) -> [Token] {
        var tokens: [Token] = []
        var idx = html.startIndex
        while idx < html.endIndex {
            if html[idx] == "<" {
                if let close = html[idx...].firstIndex(of: ">") {
                    let inside = String(html[html.index(after: idx)..<close]).trimmingCharacters(in: .whitespacesAndNewlines)
                    if inside.hasPrefix("/") {
                        let name = inside.dropFirst().split(whereSeparator: { $0.isWhitespace }).first.map { String($0).lowercased() } ?? ""
                        if !name.isEmpty { tokens.append(.endTag(name: name)) }
                    } else if !inside.hasPrefix("!") && !inside.hasPrefix("?") {
                        let selfClosing = inside.hasSuffix("/")
                        let trimmed = selfClosing ? String(inside.dropLast()).trimmingCharacters(in: .whitespaces) : inside
                        let (name, attrs) = parseTagAndAttrs(trimmed)
                        if !name.isEmpty {
                            tokens.append(.startTag(name: name, attrs: attrs, selfClosing: selfClosing))
                        }
                    }
                    idx = html.index(after: close)
                    continue
                } else {
                    let remaining = String(html[idx...])
                    if !remaining.isEmpty { tokens.append(.text(remaining)) }
                    break
                }
            }
            let nextTag = html[idx...].firstIndex(of: "<") ?? html.endIndex
            let text = String(html[idx..<nextTag])
            if !text.isEmpty { tokens.append(.text(text)) }
            idx = nextTag
        }
        return tokens
    }

    private static func parseTagAndAttrs(_ raw: String) -> (String, [String: String]) {
        guard let firstSpace = raw.firstIndex(where: { $0.isWhitespace }) else {
            return (raw.lowercased(), [:])
        }
        let name = String(raw[..<firstSpace]).lowercased()
        let attrPart = String(raw[firstSpace...])
        var attrs: [String: String] = [:]
        if let regex = try? NSRegularExpression(pattern: #"([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?"#) {
            let ns = attrPart as NSString
            for match in regex.matches(in: attrPart, range: NSRange(location: 0, length: ns.length)) {
                let key = ns.substring(with: match.range(at: 1)).lowercased()
                var val = ""
                for grp in 2...4 {
                    let r = match.range(at: grp)
                    if r.location != NSNotFound {
                        val = ns.substring(with: r)
                        break
                    }
                }
                attrs[key] = val
            }
        }
        return (name, attrs)
    }

    private static func extractLanguage(from classAttr: String?) -> String {
        guard let cls = classAttr else { return "" }
        for token in cls.split(whereSeparator: { $0.isWhitespace }) {
            let t = String(token)
            if t.hasPrefix("language-") { return String(t.dropFirst("language-".count)) }
            if t.hasPrefix("lang-") { return String(t.dropFirst("lang-".count)) }
        }
        return ""
    }

    private static func collapseWhitespace(_ s: String) -> String {
        replacingRegex(s, pattern: #"[\t\r\n ]+"#, with: " ")
    }

    private static func decodeEntities(_ s: String) -> String {
        var out = s
        let named: [(String, String)] = [
            ("&nbsp;", " "),
            ("&amp;", "&"),
            ("&lt;", "<"),
            ("&gt;", ">"),
            ("&quot;", "\""),
            ("&#39;", "'"),
            ("&apos;", "'"),
            ("&mdash;", "—"),
            ("&ndash;", "–"),
            ("&hellip;", "…"),
            ("&copy;", "©")
        ]
        for (k, v) in named {
            out = out.replacingOccurrences(of: k, with: v)
        }
        if let regex = try? NSRegularExpression(pattern: #"&#(x[0-9a-fA-F]+|[0-9]+);"#) {
            let ns = out as NSString
            let matches = regex.matches(in: out, range: NSRange(location: 0, length: ns.length)).reversed()
            for match in matches {
                let codeStr = ns.substring(with: match.range(at: 1))
                let scalarVal: UInt32?
                if codeStr.hasPrefix("x") || codeStr.hasPrefix("X") {
                    scalarVal = UInt32(codeStr.dropFirst(), radix: 16)
                } else {
                    scalarVal = UInt32(codeStr, radix: 10)
                }
                if let val = scalarVal, let scalar = UnicodeScalar(val),
                   let range = Range(match.range, in: out) {
                    out.replaceSubrange(range, with: String(scalar))
                }
            }
        }
        return out
    }

    private static func normalizeOutput(_ raw: String) -> String {
        var s = raw.replacingOccurrences(of: "\r\n", with: "\n")
        s = replacingRegex(s, pattern: #"(?m)[ \t]+$"#, with: "")
        s = replacingRegex(s, pattern: #"\n{3,}"#, with: "\n\n")
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func replacingRegex(_ input: String, pattern: String, with template: String) -> String {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return input }
        let range = NSRange(location: 0, length: (input as NSString).length)
        return regex.stringByReplacingMatches(in: input, range: range, withTemplate: template)
    }
}
