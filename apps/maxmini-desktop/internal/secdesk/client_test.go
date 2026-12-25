package secdesk

import "testing"

func TestSecDeskPipeSDDLAndReadOnlyStatus(t *testing.T) {
	if err := ValidateSDDL(PipeSDDL); err != nil {
		t.Fatalf("default PipeSDDL invalid: %v", err)
	}
	if err := ValidateSDDL("D:P(A;;GA;;;WD)"); err == nil {
		t.Fatalf("expected Everyone (WD) SDDL to be rejected")
	}
	st := Status()
	if st.ServiceName != ServiceName || st.PipeName != PipeName {
		t.Fatalf("unexpected service status metadata: %+v", st)
	}
}
