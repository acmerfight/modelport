// Local-only relay for Codex's first-party ChatGPT inference requests.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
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
			http.Error(w, "upstream transport failed", 502)
		},
		ModifyResponse: func(r *http.Response) error {
			logger.Printf("upstream %s %s -> %d", r.Request.Method, r.Request.URL.Path, r.StatusCode)
			if r.StatusCode >= 300 && r.StatusCode < 400 {
				return fmt.Errorf("unexpected redirect")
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
			http.Error(w, "local clients only", 403)
			return
		}
		valid := (r.URL.Path == prefix+"/models" && r.Method == "GET" && !ws) ||
			(r.URL.Path == prefix+"/responses" && ((r.Method == "POST" && !ws) || (r.Method == "GET" && ws)))
		if !valid || (!ws && r.Header.Get("Upgrade") != "") {
			http.NotFound(w, r)
			return
		}
		if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") {
			http.Error(w, "sign in with Codex", 401)
			return
		}
		logger.Printf("relay %s %s websocket=%t", r.Method, r.URL.Path, ws)
		proxy.ServeHTTP(w, r)
	})
}

func probe(ctx context.Context, base string, s *stats, httpOnly bool) error {
	status, err := exec.CommandContext(ctx, "codex", "login", "status").CombinedOutput()
	if err != nil || !bytes.Contains(status, []byte("Logged in using ChatGPT")) {
		return fmt.Errorf("expected codex login via ChatGPT")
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
	var out, diagnostic bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &diagnostic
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
		output := bytes.ToLower(append(out.Bytes(), diagnostic.Bytes()...))
		for _, kind := range []string{"unsupported", "unauthorized", "401", "403", "429", "timed out", "failed to connect", "disconnected", "certificate", "not available", "config", "authentication", "not supported"} {
			if bytes.Contains(output, []byte(kind)) {
				fmt.Printf("diagnostic keyword: %s\n", kind)
			}
		}
		return fmt.Errorf("probe failed (CLI: %v)", err)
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
		return fmt.Errorf("use -sse only for one-shot probes")
	}
	if *port < 0 || *port > 65535 {
		return fmt.Errorf("bad port")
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
	server := &http.Server{Handler: handler(host, tr, s, log.Default()), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 90 * time.Second, ErrorLog: log.New(io.Discard, "", 0)}
	defer server.Close()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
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
