//go:build !windows

package hotupdate

import "os"

func AtomicReplaceFile(target, replacement string) error {
	return os.Rename(replacement, target)
}
