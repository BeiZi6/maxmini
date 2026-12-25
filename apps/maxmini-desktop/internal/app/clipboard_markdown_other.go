//go:build !windows

package app

func readNativeClipboardMarkdown(fallbackPlain func() string) (string, bool) {
	if fallbackPlain == nil {
		return "", false
	}
	return normalizeNewlines(fallbackPlain()), false
}
