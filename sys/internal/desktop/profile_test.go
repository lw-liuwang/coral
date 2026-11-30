package desktop

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"coral/internal/coral"
)

func clearConfigEnvironment(t *testing.T) {
	t.Helper()
	for _, name := range []string{"CORAL_CONFIG", "CORAL_DATA_DIR", "CORAL_HOST", "CORAL_PORT"} {
		t.Setenv(name, "")
	}
}

func TestDefaultProfileSeparatesProgramAndNotesAndReinstallPreservesChoice(t *testing.T) {
	clearConfigEnvironment(t)
	home := filepath.Join(t.TempDir(), "用户 配置")
	if err := Configure(home, "", ""); err != nil {
		t.Fatal(err)
	}
	p, err := ReadProfile(home)
	if err != nil {
		t.Fatal(err)
	}
	config, err := coral.LoadConfig(p.Config)
	if err != nil {
		t.Fatal(err)
	}
	if config.DataDir != filepath.Join(home, "data") || config.Server.Host != "127.0.0.1" || config.Server.Port != 8300 {
		t.Fatal(config)
	}
	if _, err := os.Stat(filepath.Join(config.DataDir, "obsdian")); !os.IsNotExist(err) {
		t.Fatalf("profile configuration must not start a vault: %v", err)
	}
	before, _ := os.ReadFile(p.Config)
	if err := Configure(home, filepath.Join(home, "not-there.yaml"), ""); err != nil {
		t.Fatal(err)
	}
	after, _ := os.ReadFile(p.Config)
	if !bytes.Equal(before, after) {
		t.Fatal("reinstall rewrote configuration")
	}
	again, _ := ReadProfile(home)
	if again != p {
		t.Fatal("reinstall changed selected configuration")
	}
}

func TestExistingConfigurationKeepsRelativePathsAndOriginalBytes(t *testing.T) {
	clearConfigEnvironment(t)
	root := t.TempDir()
	legacy := filepath.Join(root, "legacy")
	if err := os.Mkdir(legacy, 0700); err != nil {
		t.Fatal(err)
	}
	configFile := filepath.Join(legacy, "config.yaml")
	raw := []byte("# keep my comment\ndata_dir: .\nvaults:\n  project:\n    path: ../external\n")
	if err := os.WriteFile(configFile, raw, 0600); err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(root, "desktop")
	if err := Configure(home, configFile, ""); err != nil {
		t.Fatal(err)
	}
	p, _ := ReadProfile(home)
	config, err := coral.LoadConfig(p.Config)
	if err != nil {
		t.Fatal(err)
	}
	if config.DataDir != legacy || config.Vaults["project"].Path != filepath.Join(root, "external") {
		t.Fatal(config)
	}
	after, _ := os.ReadFile(configFile)
	if !bytes.Equal(after, raw) {
		t.Fatal("existing config was rewritten")
	}
}

func TestExistingDataDoesNotMoveOrOverwriteNotes(t *testing.T) {
	clearConfigEnvironment(t)
	root := t.TempDir()
	data := filepath.Join(root, "旧 笔记")
	if err := os.MkdirAll(filepath.Join(data, "obsdian", "default"), 0700); err != nil {
		t.Fatal(err)
	}
	note := filepath.Join(data, "obsdian", "default", "note.md")
	if err := os.WriteFile(note, []byte("keep me"), 0600); err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(root, "new installation")
	if err := Configure(home, "", data); err != nil {
		t.Fatal(err)
	}
	p, _ := ReadProfile(home)
	config, err := coral.LoadConfig(p.Config)
	if err != nil || config.DataDir != data {
		t.Fatal(config, err)
	}
	after, _ := os.ReadFile(note)
	if string(after) != "keep me" {
		t.Fatal("notes changed")
	}
}

func TestInvalidConfigurationDoesNotPublishProfile(t *testing.T) {
	clearConfigEnvironment(t)
	home := t.TempDir()
	if err := Configure(home, filepath.Join(home, "missing.yaml"), ""); err == nil {
		t.Fatal("missing config accepted")
	}
	if _, err := ReadProfile(home); !os.IsNotExist(err) {
		t.Fatal("invalid profile published", err)
	}
	if err := Configure(home, "anything", "anything"); err == nil {
		t.Fatal("ambiguous location accepted")
	}
}

func TestInterruptedPublicationLeavesNoPartialFileAndPreservesOriginal(t *testing.T) {
	root := t.TempDir()
	name := filepath.Join(root, "desktop.json")
	interrupted := errors.New("interrupted before publication")
	err := writeNewWithPublisher(name, []byte(`{"config":"complete"}`), func(temporary, target string) error {
		if _, err := os.Stat(target); !os.IsNotExist(err) {
			t.Fatal("partial final name visible", err)
		}
		bytes, err := os.ReadFile(temporary)
		if err != nil || string(bytes) != `{"config":"complete"}` {
			t.Fatal("replacement not complete", err)
		}
		return interrupted
	})
	if !errors.Is(err, interrupted) {
		t.Fatal(err)
	}
	entries, _ := os.ReadDir(root)
	if len(entries) != 0 {
		t.Fatal("interrupted publication leaked temporary/final file", entries)
	}
	if err := os.WriteFile(name, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := writeNew(name, []byte("replacement")); !os.IsExist(err) {
		t.Fatal("existing destination should win", err)
	}
	bytes, _ := os.ReadFile(name)
	if string(bytes) != "original" {
		t.Fatal("original was replaced")
	}
	entries, _ = os.ReadDir(root)
	if len(entries) != 1 {
		t.Fatal("failed publication leaked temporary", entries)
	}
}

func TestSimultaneousFirstLaunchesPublishOneCompleteProfile(t *testing.T) {
	clearConfigEnvironment(t)
	home := filepath.Join(t.TempDir(), "simultaneous")
	start := make(chan struct{})
	errors := make(chan error, 24)
	var workers sync.WaitGroup
	for range 24 {
		workers.Add(1)
		go func() {
			defer workers.Done()
			<-start
			if err := Configure(home, "", ""); err != nil {
				errors <- err
				return
			}
			p, err := ReadProfile(home)
			if err != nil {
				errors <- err
				return
			}
			_, err = coral.LoadConfig(p.Config)
			errors <- err
		}()
	}
	close(start)
	workers.Wait()
	close(errors)
	for err := range errors {
		if err != nil {
			t.Fatal(err)
		}
	}
	entries, err := os.ReadDir(home)
	if err != nil || len(entries) != 2 {
		t.Fatal("expected only durable config and profile", entries, err)
	}
}
