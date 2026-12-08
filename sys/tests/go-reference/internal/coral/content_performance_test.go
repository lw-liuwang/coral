package coral

import (
	"strings"
	"testing"
)

var (
	benchmarkURI   string
	benchmarkUTF16 int
)

func TestUTF16Length(t *testing.T) {
	for _, test := range []struct {
		text string
		want int
	}{
		{"", 0}, {"plain ASCII", 11}, {"中文", 2}, {"a😀中", 4},
		{"e\u0301", 2}, {"\x80\xff", 2}, {"\xed\xa0\x80", 3},
	} {
		if got := utf16Len(test.text); got != test.want {
			t.Errorf("utf16Len(%q) = %d, want %d", test.text, got, test.want)
		}
	}
}

func BenchmarkContentEncoding(b *testing.B) {
	b.Run("URI", func(b *testing.B) {
		for b.Loop() {
			benchmarkURI = ResourceURI("default", "笔记/性能 profiling (1).md")
		}
	})
	for _, test := range []struct{ name, text string }{
		{"ASCII", strings.Repeat("A technical paragraph with links and code. ", 256)},
		{"Unicode", strings.Repeat("中文 English 😀 e\u0301\n", 256)},
	} {
		b.Run(test.name, func(b *testing.B) {
			b.SetBytes(int64(len(test.text)))
			for b.Loop() {
				benchmarkUTF16 = utf16Len(test.text)
			}
		})
	}
}
