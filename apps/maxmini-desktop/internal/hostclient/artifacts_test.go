package hostclient

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestArtifactVersionBindingAndRevocation(t *testing.T) {
	f := Artifact{ID: "item", SessionID: "root", Version: "ba7816bf8f01cfea", Size: 3}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("expectedVersion") != f.Version {
			w.WriteHeader(400)
			return
		}
		if r.URL.Path == bunny+"artifact-links/gone" {
			w.WriteHeader(410)
			return
		}
		w.Header().Set("X-Artifact-Version", f.Version)
		if r.URL.Path == f.route("download") {
			fmt.Fprint(w, "bad")
		} else {
			fmt.Fprint(w, "abc")
		}
	}))
	defer server.Close()
	c := New(server.URL)
	ctx := context.Background()
	if b, e := c.FetchArtifact(ctx, f, true, ""); e != nil || string(b) != "abc" {
		t.Fatal(e)
	}
	if _, e := c.FetchArtifact(ctx, f, false, ""); e == nil {
		t.Fatal("changed bytes accepted")
	}
	if _, e := c.FetchArtifact(ctx, f, false, "gone"); !IsStatus(e, 410) {
		t.Fatal(e)
	}
	f.Revoked = true
	if _, e := c.FetchArtifact(ctx, f, true, ""); e == nil {
		t.Fatal("revoked file accepted")
	}
}
