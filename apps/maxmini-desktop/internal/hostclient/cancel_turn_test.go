package hostclient

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCancelTurnRequiresExactAcceptedReceipt(t *testing.T) {
	const valid = `{"accepted":true,"sessionId":"s/a","turnId":"t ?"}`
	for _, tc := range []struct {
		name   string
		status int
		body   string
		ok     bool
	}{
		{"accepted", 202, valid, true},
		{"wrong-status", 200, valid, false},
		{"wrong-session", 202, `{"accepted":true,"sessionId":"else","turnId":"t ?"}`, false},
		{"wrong-turn", 202, `{"accepted":true,"sessionId":"s/a","turnId":"else"}`, false},
		{"rejected", 202, `{"accepted":false,"sessionId":"s/a","turnId":"t ?"}`, false},
		{"stale", 409, `{"error":"turn_not_active"}`, false},
		{"malformed", 202, `not-json`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body, err := io.ReadAll(r.Body)
				if err != nil || r.Method != "POST" || r.RequestURI != "/api/v1/bunny/sessions/s%2Fa/turns/t%20%3F/cancel" || r.Header.Get("Content-Type") != "application/json" || string(body) != "{}" {
					t.Errorf("unexpected cancellation: %s %s %s %v", r.Method, r.RequestURI, body, err)
				}
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer srv.Close()
			c := New(srv.URL)
			err := c.CancelTurn(t.Context(), "s/a", "t ?")
			if (err == nil) != tc.ok || IsStatus(err, 409) != (tc.status == 409) || err != nil && strings.Contains(err.Error(), "turn_not_active") {
				t.Fatalf("unexpected error: %v", err)
			}
			if c.CancelTurn(t.Context(), "s/a", " ") == nil || c.CancelTurn(t.Context(), "", "t ?") == nil {
				t.Fatal("accepted a missing owner")
			}
		})
	}
}
