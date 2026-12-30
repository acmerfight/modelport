// Local-only relay for Codex's first-party ChatGPT inference requests.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"

	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"sync/atomic"
	"time"
)

const prefix = "/backend-api/codex"
const upstream = "chatgpt.com"

type stats struct{ upgraded, posted atomic.Int32 }

func reject(w http.ResponseWriter, status int, code string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": code}})
}

func transportFailure(err error) (int, string) {
	var network net.Error
	switch {
	case errors.Is(err, context.Canceled):
		return 499, "cancelled"
	case errors.Is(err, context.DeadlineExceeded) || errors.As(err, &network) && network.Timeout():
		return http.StatusGatewayTimeout, "upstream_timeout"
	default:
		return http.StatusBadGateway, "upstream_unavailable"
	}
}

func handler(host string, transport http.RoundTripper, s *stats, logger *log.Logger) http.Handler {
	target := &url.URL{Scheme: "https", Host: upstream}
	proxy := &httputil.ReverseProxy{
		Rewrite: func(p *httputil.ProxyRequest) {
			p.SetURL(target)
			p.Out.URL.RawQuery = p.In.URL.RawQuery
		},
		Transport:     transport,
		FlushInterval: -1,
		ErrorLog:      log.New(io.Discard, "", 0),
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			logger.Printf("upstream transport failed (%T)", err)
			status, code := transportFailure(err)
			reject(w, status, code)
		},
		ModifyResponse: func(r *http.Response) error {
			logger.Printf("upstream %s %s -> %d", r.Request.Method, r.Request.URL.Path, r.StatusCode)
			if r.StatusCode >= 300 && r.StatusCode < 400 {
				return errors.New("upstream_redirect")
			}
			if r.Request.URL.Path == prefix+"/responses" {
				if r.StatusCode == 101 {
					s.upgraded.Add(1)
				}
				if r.StatusCode == 200 && r.Request.Method == "POST" {
					s.posted.Add(1)
				}
			}
			return nil
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws := strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
		if r.Host != host || r.URL.IsAbs() || r.Header.Get("Origin") != "" || r.URL.RawPath != "" {
			reject(w, http.StatusForbidden, "local_only")
			return
		}
		valid := (r.URL.Path == prefix+"/models" && r.Method == "GET" && !ws) ||
			(r.URL.Path == prefix+"/responses" && ((r.Method == "POST" && !ws) || (r.Method == "GET" && ws)))
		if !valid || (!ws && r.Header.Get("Upgrade") != "") {
			reject(w, http.StatusNotFound, "not_found")
			return
		}
		if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") {
			reject(w, http.StatusUnauthorized, "login_required")
			return
		}
		logger.Printf("relay %s %s websocket=%t", r.Method, r.URL.Path, ws)
		// A response can keep sending headers or tiny frames indefinitely.
		// Bound the whole exchange, including an upgraded WebSocket.
		limit := 30 * time.Minute
		if r.URL.Path == prefix+"/models" {
			limit = 30 * time.Second
		}
		ctx, cancel := context.WithTimeout(r.Context(), limit)
		defer cancel()
		proxy.ServeHTTP(w, r.WithContext(ctx))
	})
}

// Ask the active CLI for the account kind without requesting credentials.
func chatGPTAccount(parent context.Context) error {
	ctx, cancel := context.WithTimeout(parent, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "codex", "app-server")
	cmd.WaitDelay = 2 * time.Second
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	defer func() { in.Close(); cancel(); _ = cmd.Wait() }()
	if _, err = io.WriteString(in, `{"id":1,"method":"initialize","params":{"clientInfo":{"name":"modelport","version":"1"}}}`+"\n"); err != nil {
		return err
	}
	reader := json.NewDecoder(io.LimitReader(out, 1<<20))
	for {
		var reply struct {
			ID     int
			Result struct{ Account struct{ Type string } }
			Error  json.RawMessage
		}
		if err = reader.Decode(&reply); err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return errors.New("account_unavailable")
		}
		if len(reply.Error) > 0 {
			return errors.New("account_unavailable")
		}
		switch reply.ID {
		case 1:
			if _, err = io.WriteString(in, `{"method":"initialized","params":{}}
{"id":2,"method":"account/read","params":{"refreshToken":false}}
`); err != nil {
				return err
			}
		case 2:
			if reply.Result.Account.Type != "chatgpt" {
				return errors.New("chatgpt_login_required")
			}
			return nil
		}
	}
}

func probe(ctx context.Context, base string, s *stats, httpOnly bool) error {
	if err := chatGPTAccount(ctx); err != nil {
		return fmt.Errorf("probe_account: %w", err)
	}
	dir, err := os.MkdirTemp("", "modelport-relay-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	token := make([]byte, 6)
	if _, err = rand.Read(token); err != nil {
		return err
	}
	expect := "relay-ok-" + hex.EncodeToString(token)
	ctx, cancel := context.WithTimeout(ctx, 100*time.Second)
	defer cancel()
	args := []string{"exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check",
		"--sandbox", "read-only", "--json", "-c", "web_search=\"disabled\""}
	if httpOnly {
		args = append(args, "-c", `model_provider="relay"`, "-c",
			fmt.Sprintf(`model_providers.relay={name="Local Relay",base_url=%q,wire_api="responses",requires_openai_auth=true,supports_websockets=false}`, base))
	} else {
		args = append(args, "-c", fmt.Sprintf("openai_base_url=%q", base))
	}
	args = append(args, "Reply with exactly "+expect+". No punctuation. Do not use tools or inspect files.")
	cmd := exec.CommandContext(ctx, "codex", args...)
	cmd.Dir = dir
	cmd.WaitDelay = 2 * time.Second
	cmd.Env = make([]string, 0)
	for _, v := range os.Environ() {
		key, _, _ := strings.Cut(v, "=")
		switch key {
		case "OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "CODEX_THREAD_ID", "CODEX_SESSION_ID", "CODEX_INTERNAL_ORIGINATOR_OVERRIDE":
			continue
		}
		cmd.Env = append(cmd.Env, v)
	}
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = io.Discard
	err = cmd.Run()
	var reply string
	var completed bool
	for _, line := range bytes.Split(out.Bytes(), []byte("\n")) {
		var e struct {
			Type string
			Item struct{ Type, Text string }
		}
		if json.Unmarshal(line, &e) != nil {
			continue
		}
		if e.Type == "item.completed" && e.Item.Type == "agent_message" {
			reply = strings.TrimSpace(e.Item.Text)
		}
		if e.Type == "turn.completed" {
			completed = true
		}
	}
	ws, sse := s.upgraded.Load(), s.posted.Load()
	fmt.Printf("websocket_101=%d post_200=%d turn_completed=%t exact_reply=%t\n", ws, sse, completed, reply == expect)
	if err != nil || !completed || reply != expect || ws+sse == 0 || (httpOnly && sse == 0) {
		if ctx.Err() != nil {
			return fmt.Errorf("probe_incomplete: %w", ctx.Err())
		}
		if err != nil {
			return fmt.Errorf("cli_failed: %w", err)
		}
		return errors.New("probe_incomplete")
	}
	fmt.Printf("PASS %s\n", expect)
	return nil
}

func run() error {
	serve := flag.Bool("serve", false, "keep local relay running instead of making a one-shot probe")
	httpOnly := flag.Bool("sse", false, "probe with Codex HTTP/SSE transport only")
	port := flag.Int("port", 0, "loopback port, default auto")
	flag.Parse()
	if *serve && *httpOnly {
		return errors.New("invalid_probe_mode")
	}
	if *port < 0 || *port > 65535 {
		return errors.New("invalid_port")
	}
	listener, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", *port))
	if err != nil {
		return err
	}
	defer listener.Close()
	host := listener.Addr().String()
	base := "http://" + host + prefix
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = nil
	tr.DisableCompression = true
	tr.ResponseHeaderTimeout = 90 * time.Second
	defer tr.CloseIdleConnections()
	s := new(stats)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	server := &http.Server{BaseContext: func(net.Listener) context.Context { return ctx }, Handler: handler(host, tr, s, log.Default()), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 90 * time.Second, ErrorLog: log.New(io.Discard, "", 0)}
	defer server.Close()
	errs := make(chan error, 1)
	go func() { errs <- server.Serve(listener) }()
	fmt.Println("local relay:", base)
	if !*serve {
		return probe(ctx, base, s, *httpOnly)
	}
	fmt.Printf("codex -c 'openai_base_url=\"%s\"'\n", base)
	select {
	case <-ctx.Done():
		return nil
	case err := <-errs:
		return err
	}
}
func main() {
	if err := run(); err != nil {
		log.Print(err)
		os.Exit(1)
	}
}
