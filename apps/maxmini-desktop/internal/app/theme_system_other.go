//go:build !windows

package app

func detectSystemPrefersLight() bool {
	return false
}
