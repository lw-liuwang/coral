package appruntime

import (
	"context"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"coral/internal/coral"
)

func TestStartFailureDoesNotCreateNotesOrAttachToForeignServer(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	root := filepath.Join(t.TempDir(), "must stay absent")
	if _, err := Start(coral.DefaultConfig(root), listener.Addr().String()); err == nil {
		t.Fatal("occupied port accepted")
	}
	if _, err := os.Stat(root); !os.IsNotExist(err) {
		t.Fatal("failed start created data", err)
	}
}

func TestSharedServerServesEmbeddedAssetsAndGracefullyStops(t *testing.T) {
	server, err := Start(coral.DefaultConfig(t.TempDir()), "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	result := make(chan error, 1)
	go func() { result <- server.Wait(ctx) }()
	response, err := http.Get(server.BrowserURL() + "/static/client.js")
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	bytes, err := io.ReadAll(response.Body)
	response.Body.Close()
	if err != nil || response.StatusCode != 200 || len(bytes) == 0 {
		cancel()
		t.Fatal(response.Status, err)
	}
	cancel()
	select {
	case err := <-result:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(7 * time.Second):
		t.Fatal("server did not stop")
	}
	listener, err := net.Listen("tcp", server.Addr.String())
	if err != nil {
		t.Fatal("server left port occupied", err)
	}
	listener.Close()
}

func TestWildcardBrowserAddressUsesLoopback(t *testing.T) {
	server := &Server{Addr: &net.TCPAddr{IP: net.IPv4zero, Port: 8300}}
	if !strings.HasPrefix(server.BrowserURL(), "http://127.0.0.1:8300") {
		t.Fatal(server.BrowserURL())
	}
}
