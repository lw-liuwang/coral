package coral

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func transferEditorReplace(t *testing.T, filename string, content []byte) {
	t.Helper()
	temp, err := os.CreateTemp(filepath.Dir(filename), "editor-*.tmp")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = temp.Write(content); err != nil {
		t.Fatal(err)
	}
	if err = temp.Close(); err != nil {
		t.Fatal(err)
	}
	if err = os.Rename(temp.Name(), filename); err != nil {
		t.Fatal(err)
	}
}

func transferContains(t *testing.T, root string, content []byte) bool {
	t.Helper()
	found := false
	err := filepath.WalkDir(root, func(filename string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.Type().IsRegular() {
			b, err := os.ReadFile(filename)
			if err != nil {
				return err
			}
			found = found || bytes.Equal(b, content)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return found
}

func transferHolding(t *testing.T, root string) string {
	t.Helper()
	paths, err := filepath.Glob(filepath.Join(root, ".coral-transfer-*.tmp"))
	if err != nil || len(paths) != 1 {
		t.Fatalf("expected one owned holding directory: %v %v", paths, err)
	}
	return paths[0]
}

func transferCheckRecovery(t *testing.T, root string, err error, completed bool) {
	t.Helper()
	if err == nil {
		t.Fatal("concurrent transfer unexpectedly succeeded")
	}
	recovery, ok := appError(err).Details["transfer_recovery"].(map[string]any)
	if !ok || recovery["partial"] != true || recovery["completed"] != completed {
		t.Fatalf("missing exact transfer recovery: %v %#v", err, recovery)
	}
	paths, ok := recovery["retained_paths"].([]string)
	if !ok || len(paths) == 0 {
		t.Fatalf("missing retained paths: %#v", recovery)
	}
	for _, rel := range paths {
		if filepath.IsAbs(rel) || rel == ".." || strings.HasPrefix(rel, "../") || !exists(filepath.Join(root, filepath.FromSlash(rel))) {
			t.Fatalf("invalid or missing retained path %q: %#v", rel, recovery)
		}
		if !strings.Contains(err.Error(), rel) {
			t.Fatalf("recovery path is absent from the actionable error: %q %v", rel, err)
		}
	}
}

func FuzzTransferConcurrentEditors(f *testing.F) {
	for scenario := byte(0); scenario < 8; scenario++ {
		f.Add("中文😀\r\noriginal body", scenario)
	}
	f.Fuzz(func(t *testing.T, raw string, selection byte) {
		if len(raw) > 512 {
			t.Skip()
		}
		root := t.TempDir()
		source, target := filepath.Join(root, "source.md"), filepath.Join(root, "target.md")
		original := []byte("original:" + raw)
		external := []byte("external-one:" + raw)
		newer := []byte("external-two:" + raw)
		if err := os.WriteFile(source, original, 0644); err != nil {
			t.Fatal(err)
		}
		scenario := selection % 8
		var written [][]byte
		hook := func(phase string) error {
			switch {
			case scenario == 1 && phase == "after-link":
				transferEditorReplace(t, source, external)
				written = append(written, external)
			case scenario == 2 && phase == "after-source-capture":
				transferEditorReplace(t, source, external)
				written = append(written, external)
			case scenario == 3 && phase == "after-source-capture":
				transferEditorReplace(t, target, external)
				written = append(written, external)
			case (scenario == 4 || scenario == 5) && phase == "after-link":
				return fail(500, "injected transfer failure")
			case (scenario == 4 || scenario == 5) && phase == "before-target-rollback":
				transferEditorReplace(t, target, external)
				written = append(written, external)
			case scenario == 5 && phase == "after-target-capture":
				transferEditorReplace(t, target, newer)
				written = append(written, newer)
			case scenario == 6 && phase == "after-source-capture":
				// A writer retaining the original inode may edit the staged file.
				if err := os.WriteFile(filepath.Join(transferHolding(t, root), "source"), external, 0644); err != nil {
					t.Fatal(err)
				}
				written = append(written, external)
			case scenario == 7 && phase == "before-holding-cleanup":
				if err := os.WriteFile(filepath.Join(transferHolding(t, root), "extra"), external, 0644); err != nil {
					t.Fatal(err)
				}
				written = append(written, external)
			}
			return nil
		}
		err := transferCaptured(root, source, target, digest(original), hook)
		if scenario == 0 {
			if err != nil || exists(source) || !transferContains(t, root, original) {
				t.Fatalf("normal move failed: %v", err)
			}
			entries, err := os.ReadDir(root)
			if err != nil || len(entries) != 1 || entries[0].Name() != "target.md" {
				t.Fatalf("successful transfer left staging state: %+v %v", entries, err)
			}
			return
		}
		transferCheckRecovery(t, root, err, scenario == 7)
		for _, content := range written {
			if !transferContains(t, root, content) {
				t.Fatalf("scenario %d lost external bytes %q: %v", scenario, content, err)
			}
		}
		if scenario != 6 && !transferContains(t, root, original) {
			t.Fatalf("scenario %d lost original recovery bytes: %v", scenario, err)
		}
		if scenario == 1 || scenario == 2 {
			if got, err := os.ReadFile(source); err != nil || !bytes.Equal(got, external) {
				t.Fatalf("source replacement was overwritten: %q %v", got, err)
			}
		}
		if scenario == 5 {
			if got, err := os.ReadFile(target); err != nil || !bytes.Equal(got, newer) {
				t.Fatalf("rollback overwrote a recreated target: %q %v", got, err)
			}
		}
	})
}

func TestTransferWrappersPreserveBytesAndNoOverwrite(t *testing.T) {
	for _, internal := range []bool{false, true} {
		for seed := 0; seed < 16; seed++ {
			t.Run(fmt.Sprintf("internal=%v/seed=%d", internal, seed), func(t *testing.T) {
				root := t.TempDir()
				from, to := fmt.Sprintf("中文-%d%%.md", seed), fmt.Sprintf("moved-%d#.md", seed)
				content := []byte(fmt.Sprintf("\ufeff# Note %d\r\n😀\x00", seed))
				put(t, root, from, string(content))
				put(t, root, to, "incumbent")
				move := transferFile
				if internal {
					move = transferFileInternal
				}
				if err := move(root, from, to, digest(content)); err == nil {
					t.Fatal("overwrote incumbent target")
				}
				if got := readTest(t, root, to); got != "incumbent" {
					t.Fatal("failed move changed incumbent", got)
				}
				if err := os.Remove(filepath.Join(root, to)); err != nil {
					t.Fatal(err)
				}
				if err := move(root, from, to, "stale"); err == nil || appError(err).Status != 409 {
					t.Fatal("stale move accepted", err)
				}
				if err := move(root, from, to, digest(content)); err != nil {
					t.Fatal(err)
				}
				if got := readTest(t, root, to); got != string(content) || exists(filepath.Join(root, from)) {
					t.Fatal("normal move changed bytes or retained source", got)
				}
				if err := move(root, to, from, digest(content)); err != nil {
					t.Fatal("rollback failed", err)
				}
				if got := readTest(t, root, from); got != string(content) || exists(filepath.Join(root, to)) {
					t.Fatal("rollback changed bytes or retained target", got)
				}
			})
		}
	}
}

func TestTransferBatchRollbackPreservesRecreatedSource(t *testing.T) {
	for seed := 0; seed < 16; seed++ {
		t.Run(fmt.Sprint(seed), func(t *testing.T) {
			root := t.TempDir()
			original := fmt.Sprintf("original-%d", seed)
			external := fmt.Sprintf("external-%d-中文😀", seed)
			put(t, root, "first.md", original)
			put(t, root, "second.md", "unchanged second")
			calls := 0
			r := &Registry{testHook: func(phase string) error {
				if phase == "before-transfer" {
					calls++
					if calls == 2 {
						transferEditorReplace(t, filepath.Join(root, "first.md"), []byte(external))
						return fail(500, "injected second-file failure")
					}
				}
				return nil
			}}
			err := r.transferBatch(Vault{ID: "default", Root: root}, []fileMove{
				{"first.md", ".trash/batch/first.md", digest([]byte(original))},
				{"second.md", ".trash/batch/second.md", digest([]byte("unchanged second"))},
			}, "batch")
			if err == nil || appError(err).Details["recovery"].(map[string]any)["partial"] != true {
				t.Fatal("blocked rollback did not report partial recovery", err)
			}
			if readTest(t, root, "first.md") != external || readTest(t, root, ".trash/batch/first.md") != original || readTest(t, root, "second.md") != "unchanged second" {
				t.Fatal("batch rollback lost concurrent or recoverable bytes")
			}
		})
	}
}

func TestTransferRecoveryPathsPreserveConfiguredRootAlias(t *testing.T) {
	physical := t.TempDir()
	alias := filepath.Join(t.TempDir(), "configured-root")
	if err := os.Symlink(physical, alias); err != nil {
		t.Skipf("directory symlinks are unavailable: %v", err)
	}
	put(t, physical, "nested/source.md", "original")
	source, err := internalPath(alias, "nested/source.md")
	if err != nil {
		t.Fatal(err)
	}
	target, err := internalPath(alias, "nested/target.md")
	if err != nil {
		t.Fatal(err)
	}
	err = transferCaptured(alias, source, target, digest([]byte("original")), func(phase string) error {
		if phase == "after-link" {
			transferEditorReplace(t, source, []byte("external replacement"))
		}
		return nil
	})
	transferCheckRecovery(t, alias, err, false)
	recovery := appError(err).Details["transfer_recovery"].(map[string]any)
	if recovery["from"] != "nested/source.md" || recovery["to"] != "nested/target.md" {
		t.Fatalf("configured alias lost its relative directories: %#v", recovery)
	}
	for _, rel := range recovery["retained_paths"].([]string) {
		if !strings.HasPrefix(rel, "nested/") {
			t.Fatalf("recovery path lost its nested directory: %q", rel)
		}
	}
}
