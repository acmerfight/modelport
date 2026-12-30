package main

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestGivenALocalRelayWhenRequestsFailThenClientsReceiveStableCodes(t *testing.T) {
	const host = "127.0.0.1:18741"
	server := httptest.NewServer(handler(host, http.DefaultTransport, new(stats), log.New(io.Discard, "", 0)))
	defer server.Close()
	for _, tc := range []struct {
		path, origin string
		status       int
		code         string
	}{
		{"/models", "", 401, "login_required"},
		{"/models", "https://example.invalid", 403, "local_only"},
		{"/unknown", "", 404, "not_found"},
	} {
		req, err := http.NewRequestWithContext(context.Background(), "GET", server.URL+prefix+tc.path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Host = host
		req.Header.Set("Origin", tc.origin)
		res, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var body struct{ Error struct{ Code string } }
		err = json.NewDecoder(res.Body).Decode(&body)
		res.Body.Close()
		if err != nil || res.StatusCode != tc.status || body.Error.Code != tc.code || res.Header.Get("Cache-Control") != "no-store" {
			t.Errorf("want %d %s, got %d %s", tc.status, tc.code, res.StatusCode, body.Error.Code)
		}
	}
}

type observeTransport func(*http.Request) (*http.Response, error)

func (fn observeTransport) RoundTrip(req *http.Request) (*http.Response, error) { return fn(req) }

func TestGivenAStreamWhenUpstreamTimesOutThenTheRelayReportsADeadline(t *testing.T) {
	const host = "127.0.0.1:18741"
	for _, tc := range []struct {
		path, method string
		upgrade      bool
	}{
		{"/models", "GET", false}, {"/responses", "POST", false}, {"/responses", "GET", true},
	} {
		req := httptest.NewRequest(tc.method, prefix+tc.path, nil)
		req.Host = host
		req.Header.Set("Authorization", "Bearer test")
		if tc.upgrade {
			req.Header.Set("Connection", "Upgrade")
			req.Header.Set("Upgrade", "websocket")
		}
		transport := observeTransport(func(r *http.Request) (*http.Response, error) {
			if _, ok := r.Context().Deadline(); !ok {
				t.Errorf("%s %s missing deadline", tc.method, tc.path)
			}
			return nil, context.DeadlineExceeded
		})
		w := httptest.NewRecorder()
		handler(host, transport, new(stats), log.New(io.Discard, "", 0)).ServeHTTP(w, req)
		var body struct{ Error struct{ Code string } }
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || w.Code != 504 || body.Error.Code != "upstream_timeout" {
			t.Errorf("expected 504 upstream_timeout, got %d %s", w.Code, w.Body)
		}
	}
}
