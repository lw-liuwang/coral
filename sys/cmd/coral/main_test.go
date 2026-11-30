package main

import (
	"bytes"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPrintURLsHonorsConfigurationEnvironmentAndListenWithoutStarting(t *testing.T) {
	for _, name := range []string{"CORAL_CONFIG", "CORAL_DATA_DIR", "CORAL_HOST", "CORAL_PORT"} {
		t.Setenv(name, "")
	}
	root := t.TempDir()
	notes := filepath.Join(root, "notes must remain absent")
	config := filepath.Join(root, "config.yaml")
	if err := os.WriteFile(config, []byte("data_dir: './notes must remain absent'\nserver:\n  host: 127.0.0.1\n  port: 9345\n"), 0600); err != nil {
		t.Fatal(err)
	}
	var output bytes.Buffer
	if err := runArgs([]string{"--config", config, "--print-urls"}, &output); err != nil {
		t.Fatal(err)
	}
	if output.String() != "coral: http://127.0.0.1:9345\nMCP: http://127.0.0.1:9345/mcp\n" {
		t.Fatal(output.String())
	}
	t.Setenv("CORAL_HOST", "offline-host.invalid")
	t.Setenv("CORAL_PORT", "9467")
	output.Reset()
	if err := runArgs([]string{"--config", config, "--print-urls"}, &output); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(output.String(), "http://offline-host.invalid:9467/mcp") {
		t.Fatal(output.String())
	}
	// An occupied port is still printable: the diagnostic must never bind it.
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	output.Reset()
	if err := runArgs([]string{"--config", config, "--listen", listener.Addr().String(), "--print-urls", "--data-dir", notes}, &output); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(output.String(), "http://"+listener.Addr().String()+"/mcp") {
		t.Fatal(output.String())
	}
	if _, err := os.Stat(notes); !os.IsNotExist(err) {
		t.Fatal("URL printing created notes", err)
	}
	entries, err := os.ReadDir(root)
	if err != nil || len(entries) != 1 {
		t.Fatal("URL printing wrote files", entries, err)
	}
}

func TestPrintURLsCannotPolluteStdioProtocol(t *testing.T) {
	var output bytes.Buffer
	err := runArgs([]string{"--stdio", "--print-urls"}, &output)
	if err == nil || !strings.Contains(err.Error(), "cannot be used together") || output.Len() != 0 {
		t.Fatal(output.String(), err)
	}
}
