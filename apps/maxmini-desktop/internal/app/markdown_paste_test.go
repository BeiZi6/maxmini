package app

import (
	"strings"
	"testing"
)

func TestConvertHTMLToMarkdownFullFormat(t *testing.T) {
	cfhtml := "Version:0.9\r\nStartHTML:00000097\r\nEndHTML:00000999\r\nStartFragment:00000131\r\nEndFragment:00000963\r\n<html><body><!--StartFragment-->" +
		"<h2>Release Summary</h2>" +
		"<p>Supports <strong>bold</strong>, <em>italic</em>, <del>old</del>, <code>inline</code>, and <a href=\"https://example.com\">Docs</a>.</p>" +
		"<ul><li><input type=\"checkbox\" checked> Layer-1 admission</li><li><input type=\"checkbox\"> External SG</li></ul>" +
		"<table><thead><tr><th>Layer</th><th>Status</th></tr></thead><tbody><tr><td>Relay</td><td>OK</td></tr></tbody></table>" +
		"<blockquote><p>Zero-conflict parallel delivery.</p></blockquote>" +
		"<pre><code class=\"language-go\">fmt.Println(&quot;hello&quot;)</code></pre>" +
		"<!--EndFragment--></body></html>"

	md, fromHTML := ResolveClipboardMarkdown(cfhtml, "Release Summary fallback")
	if !fromHTML {
		t.Fatalf("expected CF_HTML with semantic tags to convert from HTML")
	}
	checks := []string{
		"## Release Summary",
		"**bold**",
		"*italic*",
		"~~old~~",
		"`inline`",
		"[Docs](https://example.com)",
		"- [x] Layer-1 admission",
		"- [ ] External SG",
		"| Layer | Status |",
		"| --- | --- |",
		"| Relay | OK |",
		"> Zero-conflict parallel delivery.",
		"```go\nfmt.Println(\"hello\")\n```",
	}
	for _, want := range checks {
		if !strings.Contains(md, want) {
			t.Errorf("expected converted Markdown to contain %q\ngot:\n%s", want, md)
		}
	}
}

func TestResolveClipboardMarkdownPreservesPlainMarkdownLosslessly(t *testing.T) {
	rawMd := "# Title\r\n\r\n- [x] keep **raw** `markdown`\r\n\r\n$$E = mc^2$$"
	vscodeSpanHTML := "<!--StartFragment--><div style=\"color:#ccc\"><span># Title</span></div><!--EndFragment-->"
	got, fromHTML := ResolveClipboardMarkdown(vscodeSpanHTML, rawMd)
	if fromHTML {
		t.Fatalf("expected styled div/span without semantic tags to preserve plain Markdown losslessly")
	}
	want := "# Title\n\n- [x] keep **raw** `markdown`\n\n$$E = mc^2$$"
	if got != want {
		t.Fatalf("plain Markdown mismatch:\ngot:  %q\nwant: %q", got, want)
	}
}
