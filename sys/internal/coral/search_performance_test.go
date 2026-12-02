package coral

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestSearchTokenNormalizationAndOffsets(t *testing.T) {
	for _, tc := range []struct {
		text string
		want []searchToken
	}{
		{"Coral_123", []searchToken{{"coral", 0, 5}, {"123", 6, 9}}},
		{"Café", []searchToken{{"cafe", 0, 5}}},
		{"Cafe\u0301!", []searchToken{{"cafe", 0, 6}}},
		{"\u0301A\u0301", []searchToken{{"a", 2, 5}}},
		{"ſtraße", []searchToken{{"straße", 0, 8}}},
		{"ΑΒΓ", []searchToken{{"αβγ", 0, 6}}},
		{"ﬀ", []searchToken{{"ﬀ", 0, 3}}},
		{"\ue000tag", []searchToken{{"\ue000tag", 0, 6}}},
		{"中文，ＡＢ", []searchToken{{"中", 0, 3}, {"文", 3, 6}, {"，", 6, 9}, {"ａ", 9, 12}, {"ｂ", 12, 15}}},
		{"a😀B", []searchToken{{"a", 0, 1}, {"b", 5, 6}}},
	} {
		t.Run(tc.text, func(t *testing.T) {
			if got := searchTokens(tc.text); !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("tokens = %#v, want %#v", got, tc.want)
			}
		})
	}
}

func TestSearchLongTokenPreservesWholeValueAndFollowingSnippet(t *testing.T) {
	r := fixture(t)
	v, err := r.Vault("default")
	if err != nil {
		t.Fatal(err)
	}
	token := strings.Repeat("Ab12", 65536)
	put(t, v.Root, "payload.md", token+"\n\nSearchable conclusion")
	result, err := r.Search("conclusion", "default", 20, 0)
	if err != nil || result["total"] != 1 {
		t.Fatal(result, err)
	}
	hit := result["results"].([]any)[0].(map[string]any)
	if !strings.Contains(hit["snippet"].(string), "Searchable conclusion") || hit["start_line"] != 1 {
		t.Fatal("incorrect snippet after long token", hit)
	}
	d, err := r.Document(ResourceURI("default", "payload.md"))
	if err != nil {
		t.Fatal(err)
	}
	first := d.searchIndex().body[0]
	if first.Value != strings.ToLower(token) || first.Start != 0 || first.End != len(token) {
		t.Fatal("long token was truncated or split")
	}
}

func BenchmarkSearchTokens(b *testing.B) {
	for name, text := range map[string]string{
		"prose":      strings.Repeat("Coral searches Markdown documents and technical notes. ", 1200),
		"unicode":    strings.Repeat("Coral 搜索知识库 Café naïve Ελληνικά. ", 1200),
		"long-token": strings.Repeat("Ab12", 16384),
	} {
		b.Run(name, func(b *testing.B) {
			b.ReportAllocs()
			b.SetBytes(int64(len(text)))
			for b.Loop() {
				if len(searchTokens(text)) == 0 {
					b.Fatal("no tokens")
				}
			}
		})
	}
}

func BenchmarkSearchFirstLargeToken(b *testing.B) {
	root := b.TempDir()
	cfg := DefaultConfig(root)
	vault := filepath.Join(root, "obsdian", "default")
	if err := os.MkdirAll(vault, 0755); err != nil {
		b.Fatal(err)
	}
	content := "---\ntitle: Large technical payload\n---\n" + strings.Repeat("Ab12", 65536) + "\nSearchable conclusion"
	if err := os.WriteFile(filepath.Join(vault, "payload.md"), []byte(content), 0644); err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	b.SetBytes(int64(len(content)))
	for b.Loop() {
		r, err := NewRegistry(cfg)
		if err != nil {
			b.Fatal(err)
		}
		result, err := r.Search("conclusion", "default", 20, 0)
		if err != nil || result["total"] != 1 {
			b.Fatal(fmt.Sprint(result), err)
		}
	}
}
