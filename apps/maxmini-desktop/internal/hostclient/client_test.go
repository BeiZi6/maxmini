package hostclient

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestDynamicModuleForwardCompatibilityWithUnknownFields(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/dynamic/modules":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"protocolVersion":99,"hostVersion":"1.9.0","capabilities":["dynamic.modules.v1","future.quantum.v2"],"modules":[{"id":"future-mod","title":"Future Smart Relay","description":"Added by future host without touching desktop shell","futureBadge":"beta","fields":[{"key":"enabled","label":"Enabled","type":"boolean"},{"key":"mode","label":"Mode","type":"select","options":[{"value":"auto","label":"Auto"},{"value":"relay","label":"Relay"}]},{"key":"experimentalSlider","label":"Future Widget","type":"future_slider_v9","defaultValue":"42"}],"values":{"enabled":true,"mode":"auto","experimentalSlider":"42"},"actions":[{"id":"future-mod.ping","label":"Ping"}]}]}`))
		case "/api/v1/dynamic/config/future-mod":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "future-mod",
				"title":  "Future Smart Relay",
				"values": body["values"],
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	c := New(srv.URL)
	resp, err := c.GetDynamicModules(context.Background())
	if err != nil {
		t.Fatalf("GetDynamicModules: %v", err)
	}
	if len(resp.Modules) != 1 {
		t.Fatalf("expected 1 module, got %d", len(resp.Modules))
	}
	mod := resp.Modules[0]
	if mod.ID != "future-mod" || len(mod.Fields) != 3 {
		t.Fatalf("unexpected module: %+v", mod)
	}
	if _, ok := mod.RawExtra["futureBadge"]; !ok {
		t.Fatalf("expected unknown field futureBadge preserved in RawExtra")
	}
	saved, err := c.SaveDynamicModuleConfig(context.Background(), "future-mod", map[string]any{"enabled": false, "mode": "relay"})
	if err != nil {
		t.Fatalf("SaveDynamicModuleConfig: %v", err)
	}
	if saved.Values["mode"] != "relay" {
		t.Fatalf("expected saved mode=relay, got %v", saved.Values["mode"])
	}
}
