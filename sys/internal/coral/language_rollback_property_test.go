package coral

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

func FuzzLanguageRollbackPreservesTranslations(f *testing.F) {
	for scenario := byte(0); scenario < 3; scenario++ {
		f.Add("中文😀\r\nbody", scenario)
	}
	f.Fuzz(func(t *testing.T, raw string, selection byte) {
		if !utf8.ValidString(raw) || len(raw) > 256 {
			t.Skip()
		}
		r := fixture(t)
		v, err := r.Vault("default")
		if err != nil {
			t.Fatal(err)
		}
		source := "# Source\n" + raw
		put(t, v.Root, "original.md", source)
		d, err := r.Document(ResourceURI("default", "original.md"))
		if err != nil {
			t.Fatal(err)
		}
		target := filepath.Join(v.Root, "original.en.md")
		external := []byte("external translated bytes:" + raw)
		incumbent := []byte("existing recovery bytes:" + raw)
		var created []byte
		var withdrawn string
		calls := 0
		scenario := selection % 3
		r.testHook = func(phase string) error {
			if phase != "before-replace" {
				return nil
			}
			calls++
			created, err = os.ReadFile(target)
			if err != nil {
				t.Fatal(err)
			}
			operations, err := os.ReadDir(filepath.Join(v.Root, ".coral-backups"))
			if err != nil || len(operations) != 1 {
				t.Fatalf("expected one language backup operation: %+v %v", operations, err)
			}
			withdrawn = filepath.Join(v.Root, ".coral-backups", operations[0].Name(), "withdrawn-language.md")
			if scenario == 1 {
				transferEditorReplace(t, target, external)
			} else if scenario == 2 {
				if err := os.WriteFile(withdrawn, incumbent, 0644); err != nil {
					t.Fatal(err)
				}
			}
			return &AppError{Status: 500, Message: "injected source-save failure", Details: map[string]any{"original_detail": "preserved"}}
		}
		_, err = r.CreateLanguage(d.URI, "en", "# Translation\n"+raw, d.Version, "zh", "Translation")
		if err == nil || calls != 1 || appError(err).Status != 500 || appError(err).Details["original_detail"] != "preserved" {
			t.Fatalf("missing original failure/details: calls=%d err=%v", calls, err)
		}
		if got := readTest(t, v.Root, "original.md"); got != source {
			t.Fatal("language rollback changed original bytes", got)
		}
		recovery := appError(err).Details["recovery"].(map[string]any)
		if recovery["partial"] != (scenario != 0) {
			t.Fatalf("incorrect rollback completeness: %#v", recovery)
		}
		if scenario == 0 {
			if exists(target) {
				t.Fatal("withdrawn translation remains public")
			}
			if got, err := os.ReadFile(withdrawn); err != nil || !bytes.Equal(got, created) {
				t.Fatalf("withdrawal lost created translation bytes: %q %v", got, err)
			}
		} else {
			want := created
			if scenario == 1 {
				want = external
			}
			if got, err := os.ReadFile(target); err != nil || !bytes.Equal(got, want) {
				t.Fatalf("cleanup overwrote a retained translation: %q %v", got, err)
			}
			conflicts := recovery["conflicts"].([]map[string]string)
			if len(conflicts) != 1 || !strings.Contains(conflicts[0]["reason"], "original.en.md") || !strings.Contains(conflicts[0]["reason"], "withdrawn-language.md") {
				t.Fatalf("cleanup failed without actionable paths: %#v", conflicts)
			}
			if scenario == 2 {
				if got, err := os.ReadFile(withdrawn); err != nil || !bytes.Equal(got, incumbent) {
					t.Fatalf("cleanup overwrote existing recovery bytes: %q %v", got, err)
				}
			}
		}
	})
}
