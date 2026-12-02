package coral

import (
	"fmt"
	"strings"
	"testing"
)

func relocationLinkSource(count int) string {
	var source strings.Builder
	for i := range count {
		fmt.Fprintf(&source, "[Note %d](notes/note-%d.md)\n\n", i, i)
	}
	return source.String()
}

func BenchmarkSourceDestinations(b *testing.B) {
	for _, count := range []int{100, 1000, 10000, 20000} {
		b.Run(fmt.Sprint(count), func(b *testing.B) {
			source := relocationLinkSource(count)
			b.SetBytes(int64(len(source)))
			b.ReportAllocs()
			b.ResetTimer()
			for b.Loop() {
				if got := sourceDestinations(source); len(got) != count {
					b.Fatalf("wanted %d destinations, got %d", count, len(got))
				}
			}
		})
	}
}

func TestSourceDestinationsPreserveEquivalentTargets(t *testing.T) {
	for _, c := range []struct {
		name, source string
		targets      []string
		unlocated    int
	}{
		{"escaped", `[space](docs/a%20b.md) [punctuation](docs/a\!b.md)`, []string{"docs/a%20b.md", `docs/a\!b.md`}, 0},
		{"unlocated duplicate", "> [first][n]\n> [second][n]\n>\n> [n]:\n>   docs/old.md\n", []string{">", "docs/old.md"}, 1},
		{"decoded equivalent", "[normal](docs/a%20b.md)\n\n> [ref][n]\n>\n> [n]:\n>   <docs/a b.md>\n", []string{"docs/a%20b.md", ">"}, 0},
	} {
		t.Run(c.name, func(t *testing.T) {
			got := sourceDestinations(c.source)
			if len(got) != len(c.targets) {
				t.Fatalf("wanted %v, got %+v", c.targets, got)
			}
			unlocated := 0
			for i, d := range got {
				if d.Target != c.targets[i] {
					t.Fatalf("wanted target %q, got %+v", c.targets[i], d)
				}
				if d.Start < 0 {
					unlocated++
				} else if c.source[d.Start:d.End] != d.Target {
					t.Fatalf("destination does not preserve its source span: %+v", d)
				}
			}
			if unlocated != c.unlocated {
				t.Fatalf("wanted %d unlocated destinations, got %+v", c.unlocated, got)
			}
		})
	}
}
