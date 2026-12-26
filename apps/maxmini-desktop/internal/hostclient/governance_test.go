package hostclient

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestGovernancePreviewNeverFallsBack(t *testing.T) {
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var body GovernanceInput
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || r.Method != "POST" || r.URL.Path != "/api/v1/bunny/spaces/governance/preview" || body.SourceSpaceID != "a" || !body.Preview {
			t.Errorf("unexpected preview: %s %+v", r.URL.Path, body)
		}
		w.WriteHeader(404)
	}))
	defer s.Close()
	rev := int64(2)
	_, err := New(s.URL).Govern(t.Context(), GovernanceInput{OperationID: "id", OpKind: "archive", SourceSpaceID: "a", Preview: true, SourceRevision: &rev})
	if err == nil || calls.Load() != 1 {
		t.Fatal("unavailable preview must fail without retry")
	}
}
func TestGovernanceVersions(t *testing.T) {
	rev, next := int64(2), int64(3)
	empty := []string{}
	in := GovernanceInput{OperationID: "op", SourceSpaceID: "a", TargetSpaceID: "b", OpKind: "merge", SourceRevision: &rev, TargetRevision: &rev, Preview: true}
	out := GovernanceResult{OK: true, OperationID: "op", SourceSpaceID: "a", TargetSpaceID: "b", SourceRevision: &rev, TargetRevision: &rev, Preview: true, Impact: &GovernanceImpact{SourceContextRevision: "src", TargetContextRevision: "dst", Pending: empty, Active: empty, SessionIDs: empty, Reports: empty, Artifacts: empty, Schedules: empty, Dependencies: empty}}
	if !validGovernanceResult(in, out) {
		t.Fatal("valid preview rejected")
	}
	bad := out
	bad.TargetRevision = &next
	if validGovernanceResult(in, bad) {
		t.Fatal("stale target accepted")
	}
	bad = out
	bad.SourceSpaceID = "other"
	if validGovernanceResult(in, bad) {
		t.Fatal("foreign receipt accepted")
	}
	in.Preview = false
	in.SourceContextRevision = "src"
	in.TargetContextRevision = "dst"
	out.Preview = false
	if validGovernanceResult(in, out) {
		t.Fatal("unchanged revision accepted")
	}
	out.SourceRevision = &next
	out.TargetRevision = &next
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/bunny/spaces/a/govern" || r.Method != "POST" {
			t.Errorf("wrong commit route: %s", r.URL.Path)
		}
		json.NewEncoder(w).Encode(out)
	}))
	defer s.Close()
	if _, err := New(s.URL).Govern(t.Context(), in); err != nil {
		t.Fatal(err)
	}
}
