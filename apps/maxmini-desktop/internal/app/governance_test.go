package app

import (
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"testing"
)

func TestGovernanceDependencies(t *testing.T) {
	i := &hostclient.GovernanceImpact{Dependencies: []string{"other"}}
	if blockedImpact("archive", i) || !blockedImpact("migrate", i) || !blockedImpact("merge", i) || !blockedImpact("split", i) {
		t.Fatal("cross-space dependency handling")
	}
	i.Pending = []string{"approval"}
	if !blockedImpact("archive", i) || blockedImpact("restore", i) || !blockedImpact("restore", nil) {
		t.Fatal("pending and missing preview handling")
	}
}
