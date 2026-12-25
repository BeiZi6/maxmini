package app

import (
	"html"
	"regexp"
	"strconv"
	"strings"
)

var (
	reSemanticHTML = regexp.MustCompile(`(?i)<(?:(?:h[1-6]|table|thead|tbody|tr|th|td|ul|ol|li|blockquote|pre|code|strong|b|em|i|del|s|strike|hr)\b|a\s+[^>]*href=|img\s+[^>]*src=|input\s+[^>]*checkbox)[^>]*>`)
	reScriptStyle  = regexp.MustCompile(`(?is)<(?:script|style|head|meta|link|title)[^>]*>.*?</(?:script|style|head|title)>`)
	rePreCode      = regexp.MustCompile(`(?is)<pre[^>]*>\s*<code([^>]*)>(.*?)</code>\s*</pre>`)
	rePreOnly      = regexp.MustCompile(`(?is)<pre[^>]*>(.*?)</pre>`)
	reLangClass    = regexp.MustCompile(`(?i)(?:language|lang)-([a-z0-9_+.#-]+)`)
	reHeading      = regexp.MustCompile(`(?is)<h([1-6])[^>]*>(.*?)</h[1-6]>`)
	reBlockquote   = regexp.MustCompile(`(?is)<blockquote[^>]*>(.*?)</blockquote>`)
	reTable        = regexp.MustCompile(`(?is)<table[^>]*>(.*?)</table>`)
	reTableRow     = regexp.MustCompile(`(?is)<tr[^>]*>(.*?)</tr>`)
	reTableCell    = regexp.MustCompile(`(?is)<(th|td)[^>]*>(.*?)</(?:th|td)>`)
	reAnchor       = regexp.MustCompile(`(?is)<a\s+[^>]*href=["']([^"']+)["'][^>]*>(.*?)</a>`)
	reImg          = regexp.MustCompile(`(?is)<img\s+[^>]*src=["']([^"']+)["'][^>]*>`)
	reAltAttr      = regexp.MustCompile(`(?i)alt=["']([^"']*)["']`)
	reStrong       = regexp.MustCompile(`(?is)<(?:strong|b)\b[^>]*>(.*?)</(?:strong|b)>`)
	reEm           = regexp.MustCompile(`(?is)<(?:em|i)\b[^>]*>(.*?)</(?:em|i)>`)
	reDel          = regexp.MustCompile(`(?is)<(?:del|s|strike)\b[^>]*>(.*?)</(?:del|s|strike)>`)
	reInlineCode   = regexp.MustCompile(`(?is)<code\b[^>]*>(.*?)</code>`)
	reTaskChecked  = regexp.MustCompile(`(?is)<input[^>]*type=["']?checkbox["']?[^>]*checked[^>]*>`)
	reTaskUncheck  = regexp.MustCompile(`(?is)<input[^>]*type=["']?checkbox["']?[^>]*>`)
	reOrderedList  = regexp.MustCompile(`(?is)<ol[^>]*>(.*?)</ol>`)
	reUnordered    = regexp.MustCompile(`(?is)<ul[^>]*>(.*?)</ul>`)
	reListItem     = regexp.MustCompile(`(?is)<li[^>]*>(.*?)</li>`)
	reHr           = regexp.MustCompile(`(?is)<hr\b[^>]*/?>`)
	reBr           = regexp.MustCompile(`(?is)<br\b[^>]*/?>`)
	reBlockEnd     = regexp.MustCompile(`(?is)</(?:p|div|section|article|header|footer|aside|main|figure|figcaption)>`)
	reBlockStart   = regexp.MustCompile(`(?is)<(?:p|div|section|article|header|footer|aside|main|figure|figcaption)\b[^>]*>`)
	reAnyTag       = regexp.MustCompile(`(?s)<[^>]+>`)
	reMultiBlank   = regexp.MustCompile(`\n{3,}`)
)

// ExtractCFHTMLFragment parses Microsoft Windows CF_HTML clipboard payload and returns
// the inner HTML fragment between StartFragment and EndFragment markers.
func ExtractCFHTMLFragment(cfhtml string) string {
	if cfhtml == "" {
		return ""
	}
	const startMarker = "<!--StartFragment-->"
	const endMarker = "<!--EndFragment-->"
	if sIdx := strings.Index(cfhtml, startMarker); sIdx >= 0 {
		rest := cfhtml[sIdx+len(startMarker):]
		if eIdx := strings.Index(rest, endMarker); eIdx >= 0 {
			return rest[:eIdx]
		}
	}
	// Fallback to StartFragment / EndFragment header byte offsets
	var startOff, endOff int = -1, -1
	for _, line := range strings.Split(cfhtml, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "StartFragment:") {
			if n, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(line, "StartFragment:"))); err == nil {
				startOff = n
			}
		} else if strings.HasPrefix(line, "EndFragment:") {
			if n, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(line, "EndFragment:"))); err == nil {
				endOff = n
			}
		}
		if strings.HasPrefix(line, "<") {
			break
		}
	}
	if startOff >= 0 && endOff > startOff && endOff <= len(cfhtml) {
		return cfhtml[startOff:endOff]
	}
	return cfhtml
}

// ResolveClipboardMarkdown chooses between lossless plain Markdown text and rich HTML->Markdown
// conversion. When the clipboard contains semantic HTML formatting (headings, lists, tables, links,
// code blocks, bold/italic, checkboxes), it converts HTML cleanly to GFM Markdown; otherwise
// (including plain Markdown or VS Code styled <span> copies) it preserves plain text losslessly.
func ResolveClipboardMarkdown(htmlRaw, plainRaw string) (markdownText string, convertedFromHTML bool) {
	plainNorm := normalizeNewlines(plainRaw)
	frag := strings.TrimSpace(ExtractCFHTMLFragment(htmlRaw))
	if frag == "" || !reSemanticHTML.MatchString(frag) {
		return plainNorm, false
	}
	// If plain text is already rich Markdown (e.g., copied from a Markdown editor wrapped in HTML),
	// preserve plain text losslessly unless HTML clearly carries structured tables/links/headings.
	converted := ConvertHTMLToMarkdown(frag)
	if strings.TrimSpace(converted) == "" {
		return plainNorm, false
	}
	return converted, true
}

func normalizeNewlines(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	return s
}

// ConvertHTMLToMarkdown converts an HTML fragment into clean GitHub Flavored Markdown.
func ConvertHTMLToMarkdown(src string) string {
	s := normalizeNewlines(src)
	s = reScriptStyle.ReplaceAllString(s, "")

	// Protect fenced code blocks first with placeholders so inner syntax isn't mangled
	var fencedBlocks []string
	protect := func(block string) string {
		idx := len(fencedBlocks)
		fencedBlocks = append(fencedBlocks, block)
		return "\n\n@@MAXMINI_CODE_BLOCK_" + strconv.Itoa(idx) + "@@\n\n"
	}

	s = rePreCode.ReplaceAllStringFunc(s, func(m string) string {
		sub := rePreCode.FindStringSubmatch(m)
		if len(sub) < 3 {
			return m
		}
		lang := ""
		if lm := reLangClass.FindStringSubmatch(sub[1]); len(lm) >= 2 {
			lang = strings.ToLower(lm[1])
		}
		code := html.UnescapeString(reAnyTag.ReplaceAllString(reBr.ReplaceAllString(sub[2], "\n"), ""))
		code = strings.Trim(code, "\n")
		return protect("```" + lang + "\n" + code + "\n```")
	})
	s = rePreOnly.ReplaceAllStringFunc(s, func(m string) string {
		sub := rePreOnly.FindStringSubmatch(m)
		if len(sub) < 2 {
			return m
		}
		code := html.UnescapeString(reAnyTag.ReplaceAllString(reBr.ReplaceAllString(sub[1], "\n"), ""))
		code = strings.Trim(code, "\n")
		return protect("```\n" + code + "\n```")
	})

	// Tables -> GFM pipe tables
	s = reTable.ReplaceAllStringFunc(s, convertHTMLTableToMarkdown)

	// Headings
	s = reHeading.ReplaceAllStringFunc(s, func(m string) string {
		sub := reHeading.FindStringSubmatch(m)
		if len(sub) < 3 {
			return m
		}
		lvl, _ := strconv.Atoi(sub[1])
		if lvl < 1 {
			lvl = 1
		}
		if lvl > 6 {
			lvl = 6
		}
		inner := strings.TrimSpace(convertInlineHTML(sub[2]))
		return "\n\n" + strings.Repeat("#", lvl) + " " + inner + "\n\n"
	})

	// Blockquotes
	s = reBlockquote.ReplaceAllStringFunc(s, func(m string) string {
		sub := reBlockquote.FindStringSubmatch(m)
		if len(sub) < 2 {
			return m
		}
		inner := strings.TrimSpace(ConvertHTMLToMarkdown(sub[1]))
		if inner == "" {
			return ""
		}
		lines := strings.Split(inner, "\n")
		for i, line := range lines {
			lines[i] = "> " + line
		}
		return "\n\n" + strings.Join(lines, "\n") + "\n\n"
	})

	// Ordered & unordered lists (including task checkboxes)
	s = reOrderedList.ReplaceAllStringFunc(s, func(m string) string {
		sub := reOrderedList.FindStringSubmatch(m)
		if len(sub) < 2 {
			return m
		}
		return convertHTMLListToMarkdown(sub[1], true)
	})
	s = reUnordered.ReplaceAllStringFunc(s, func(m string) string {
		sub := reUnordered.FindStringSubmatch(m)
		if len(sub) < 2 {
			return m
		}
		return convertHTMLListToMarkdown(sub[1], false)
	})

	// Horizontal rules
	s = reHr.ReplaceAllString(s, "\n\n---\n\n")

	// Inline formatting
	s = convertInlineHTML(s)

	// Block boundaries & line breaks
	s = reBr.ReplaceAllString(s, "\n")
	s = reBlockEnd.ReplaceAllString(s, "\n\n")
	s = reBlockStart.ReplaceAllString(s, "")
	s = reAnyTag.ReplaceAllString(s, "")
	s = html.UnescapeString(s)
	s = strings.ReplaceAll(s, "\u00a0", " ")

	// Clean line-level excess whitespace while preserving code placeholders
	lines := strings.Split(s, "\n")
	for i, line := range lines {
		lines[i] = strings.TrimRight(line, " \t")
	}
	s = strings.Join(lines, "\n")
	s = reMultiBlank.ReplaceAllString(s, "\n\n")
	s = strings.TrimSpace(s)

	// Restore protected fenced code blocks
	for idx, block := range fencedBlocks {
		s = strings.ReplaceAll(s, "@@MAXMINI_CODE_BLOCK_"+strconv.Itoa(idx)+"@@", block)
	}
	return s
}

func convertInlineHTML(s string) string {
	// Images first (before anchors in case of linked images)
	s = reImg.ReplaceAllStringFunc(s, func(m string) string {
		sub := reImg.FindStringSubmatch(m)
		if len(sub) < 2 {
			return ""
		}
		alt := ""
		if am := reAltAttr.FindStringSubmatch(m); len(am) >= 2 {
			alt = html.UnescapeString(am[1])
		}
		return "![" + alt + "](" + sub[1] + ")"
	})
	// Anchors
	s = reAnchor.ReplaceAllStringFunc(s, func(m string) string {
		sub := reAnchor.FindStringSubmatch(m)
		if len(sub) < 3 {
			return m
		}
		label := strings.TrimSpace(html.UnescapeString(reAnyTag.ReplaceAllString(sub[2], "")))
		href := strings.TrimSpace(sub[1])
		if label == "" {
			label = href
		}
		return "[" + label + "](" + href + ")"
	})
	// Inline code
	s = reInlineCode.ReplaceAllStringFunc(s, func(m string) string {
		sub := reInlineCode.FindStringSubmatch(m)
		if len(sub) < 2 {
			return m
		}
		inner := html.UnescapeString(reAnyTag.ReplaceAllString(sub[1], ""))
		return "`" + inner + "`"
	})
	// Bold, italic, strikethrough
	s = reStrong.ReplaceAllStringFunc(s, func(m string) string {
		sub := reStrong.FindStringSubmatch(m)
		if len(sub) < 2 {
			return m
		}
		inner := strings.TrimSpace(convertInlineHTML(sub[1]))
		if inner == "" {
			return ""
		}
		return "**" + inner + "**"
	})
	s = reEm.ReplaceAllStringFunc(s, func(m string) string {
		sub := reEm.FindStringSubmatch(m)
		if len(sub) < 2 {
			return m
		}
		inner := strings.TrimSpace(convertInlineHTML(sub[1]))
		if inner == "" {
			return ""
		}
		return "*" + inner + "*"
	})
	s = reDel.ReplaceAllStringFunc(s, func(m string) string {
		sub := reDel.FindStringSubmatch(m)
		if len(sub) < 2 {
			return m
		}
		inner := strings.TrimSpace(convertInlineHTML(sub[1]))
		if inner == "" {
			return ""
		}
		return "~~" + inner + "~~"
	})
	return s
}

func convertHTMLListToMarkdown(inner string, ordered bool) string {
	items := reListItem.FindAllStringSubmatch(inner, -1)
	if len(items) == 0 {
		return inner
	}
	var out []string
	for idx, item := range items {
		body := item[1]
		taskPrefix := ""
		if reTaskChecked.MatchString(body) {
			taskPrefix = "[x] "
			body = reTaskChecked.ReplaceAllString(body, "")
		} else if reTaskUncheck.MatchString(body) {
			taskPrefix = "[ ] "
			body = reTaskUncheck.ReplaceAllString(body, "")
		}
		text := strings.TrimSpace(html.UnescapeString(reAnyTag.ReplaceAllString(convertInlineHTML(reBr.ReplaceAllString(body, " ")), "")))
		text = strings.Join(strings.Fields(text), " ")
		if ordered {
			out = append(out, strconv.Itoa(idx+1)+". "+taskPrefix+text)
		} else {
			out = append(out, "- "+taskPrefix+text)
		}
	}
	return "\n\n" + strings.Join(out, "\n") + "\n\n"
}

func convertHTMLTableToMarkdown(tableHTML string) string {
	rows := reTableRow.FindAllStringSubmatch(tableHTML, -1)
	if len(rows) == 0 {
		return ""
	}
	var parsed [][]string
	maxCols := 0
	for _, row := range rows {
		cells := reTableCell.FindAllStringSubmatch(row[1], -1)
		if len(cells) == 0 {
			continue
		}
		line := make([]string, 0, len(cells))
		for _, cell := range cells {
			txt := strings.TrimSpace(html.UnescapeString(reAnyTag.ReplaceAllString(convertInlineHTML(reBr.ReplaceAllString(cell[2], " ")), "")))
			txt = strings.ReplaceAll(txt, "|", "\\|")
			txt = strings.Join(strings.Fields(txt), " ")
			line = append(line, txt)
		}
		if len(line) > maxCols {
			maxCols = len(line)
		}
		parsed = append(parsed, line)
	}
	if len(parsed) == 0 || maxCols == 0 {
		return ""
	}
	var sb strings.Builder
	sb.WriteString("\n\n")
	for rIdx, row := range parsed {
		sb.WriteString("|")
		for c := 0; c < maxCols; c++ {
			val := ""
			if c < len(row) {
				val = row[c]
			}
			sb.WriteString(" " + val + " |")
		}
		sb.WriteString("\n")
		if rIdx == 0 {
			sb.WriteString("|")
			for c := 0; c < maxCols; c++ {
				sb.WriteString(" --- |")
			}
			sb.WriteString("\n")
		}
	}
	sb.WriteString("\n")
	return sb.String()
}
