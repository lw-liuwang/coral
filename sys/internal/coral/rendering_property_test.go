package coral

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"math/big"
	"math/rand"
	"reflect"
	"slices"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// 5863227 introduced numeric filename ordering; ties must remain deterministic
// so changing filesystem enumeration cannot change pagination.
func TestGeneratedNaturalOrderLaws(t *testing.T) {
	parts := []string{"", "a", "A", "z", "Z", "0", "00", "01", "1", "9", "10", "100", "中文", "あ", "한", "Ä", "ä", "Σ", "σ", "ς", "😀", "\xff"}
	for seed := int64(1); seed <= 64; seed++ {
		rng := rand.New(rand.NewSource(seed))
		names := append([]string{}, parts...)
		for range 32 {
			var name strings.Builder
			for n := rng.Intn(6) + 1; n > 0; n-- {
				name.WriteString(parts[rng.Intn(len(parts))])
			}
			names = append(names, name.String())
		}
		for _, a := range names {
			if naturalLess(a, a) {
				t.Fatalf("seed=%d irreflexivity failed for %q", seed, a)
			}
			for _, b := range names {
				if (a != b) != (naturalLess(a, b) != naturalLess(b, a)) {
					t.Fatalf("seed=%d total/asymmetric ordering failed for %q, %q", seed, a, b)
				}
			}
		}
		for range 2000 {
			a, b, c := names[rng.Intn(len(names))], names[rng.Intn(len(names))], names[rng.Intn(len(names))]
			if naturalLess(a, b) && naturalLess(b, c) && !naturalLess(a, c) {
				t.Fatalf("seed=%d transitivity failed: %q < %q < %q", seed, a, b, c)
			}
		}
		less := func(i, j int) bool { return naturalLess(names[i], names[j]) }
		sort.Slice(names, less)
		want := append([]string{}, names...)
		for range 4 {
			rng.Shuffle(len(names), func(i, j int) { names[i], names[j] = names[j], names[i] })
			sort.Slice(names, less)
			if !slices.Equal(names, want) {
				t.Fatalf("seed=%d ordering depends on enumeration", seed)
			}
		}
	}
}

func TestGeneratedNaturalNumericValuesAndTies(t *testing.T) {
	for seed := int64(1); seed <= 512; seed++ {
		rng := rand.New(rand.NewSource(seed))
		number := func() string {
			var s strings.Builder
			for n := rng.Intn(120) + 1; n > 0; n-- {
				s.WriteByte(byte('0' + rng.Intn(10)))
			}
			return s.String()
		}
		a, b := number(), number()
		if seed%3 == 0 {
			b = strings.Repeat("0", rng.Intn(12)+1) + a
		}
		av, _ := new(big.Int).SetString(a, 10)
		bv, _ := new(big.Int).SetString(b, 10)
		left, right := "chapter"+a+".md", "chapter"+b+".md"
		want := av.Cmp(bv) < 0 || av.Cmp(bv) == 0 && left < right
		if naturalLess(left, right) != want {
			t.Fatalf("seed=%d numeric ordering failed: %q, %q", seed, left, right)
		}
		upper, lower := "Chapter"+a+".md", "chapter"+a+".md"
		if naturalLess(upper, lower) != (upper < lower) {
			t.Fatalf("seed=%d case tie lost bytewise fallback", seed)
		}
	}
}

// d7de640 reserves index precedence for files; an index-like directory must
// retain its ordinary traversal position in scans and paginated document lists.
func TestGeneratedIndexPrecedenceExcludesDirectories(t *testing.T) {
	for seed := int64(1); seed <= 9; seed++ {
		t.Run(fmt.Sprintf("seed=%d", seed), func(t *testing.T) {
			r := fixture(t)
			v, err := r.Vault("default")
			if err != nil {
				t.Fatal(err)
			}
			indexFile := []string{"INDEX.MARKDOWN", "Index.markdown", "index.MARKDOWN"}[(seed-1)/3]
			indexDirectory := []string{"index.md", "Index.MD", "INDEX.md"}[(seed-1)%3]
			want := []string{indexFile}
			for _, number := range []string{"0", "01", "1", "2", "9", "10", "11", "99", "100"} {
				want = append(want, number+"-note.md")
			}
			rootCount := len(want)
			want = append(want, "docs/Index.MD", "docs/00-child.md", indexDirectory+"/nested.md")
			creation := append([]string{}, want...)
			rand.New(rand.NewSource(seed)).Shuffle(len(creation), func(i, j int) { creation[i], creation[j] = creation[j], creation[i] })
			for i, name := range creation {
				put(t, v.Root, name, fmt.Sprintf("---\ntitle: Unrelated title %d\n---\nBody", len(creation)-i))
			}
			scan, err := r.Scan("default")
			if err != nil {
				t.Fatal(err)
			}
			paths := []string{}
			for _, d := range scan.Documents {
				paths = append(paths, d.Relative)
			}
			if !slices.Equal(paths, want) {
				t.Fatalf("index directory changed traversal: got %v, want %v", paths, want)
			}
			browsed, err := r.Browse("default", "")
			if err != nil {
				t.Fatal(err)
			}
			paths = nil
			for _, d := range browsed.Documents {
				paths = append(paths, d.Relative)
			}
			if !slices.Equal(paths, want[:rootCount]) || len(browsed.Directories) != 2 || browsed.Directories[0].Name != "docs" {
				t.Fatal("browsing changed file or folder order", paths, browsed.Directories)
			}
			paths = nil
			for cursor, limit := 0, int(seed%4)+1; ; {
				page, err := r.ListDocuments("default", "", cursor, limit)
				if err != nil {
					t.Fatal(err)
				}
				for _, entry := range page["documents"].([]any) {
					paths = append(paths, entry.(map[string]any)["path"].(string))
				}
				if page["next_cursor"] == nil {
					break
				}
				cursor = page["next_cursor"].(int)
				if len(paths) > len(want) {
					t.Fatal("pagination repeated documents")
				}
			}
			if !slices.Equal(paths, want) {
				t.Fatalf("pagination changed traversal: got %v, want %v", paths, want)
			}
		})
	}
}

func TestGeneratedLanguageFamilyPartitions(t *testing.T) {
	type declaration struct {
		language any
		primary  any
		warning  string
	}
	cases := []struct {
		name    string
		members []declaration
		grouped bool
	}{
		{"Chinese primary", []declaration{{"zh", true, ""}, {"en", false, ""}}, true},
		{"Chinese preference over legacy flag", []declaration{{"en", true, ""}, {"zh", false, ""}}, true},
		{"surviving English", []declaration{{"en", false, ""}}, true},
		{"surviving Chinese", []declaration{{"zh", false, ""}}, true},
		{"duplicate language", []declaration{{"zh", true, ""}, {"zh", false, ""}}, false},
		{"two primaries", []declaration{{"zh", true, ""}, {"en", true, ""}}, false},
		{"missing primary", []declaration{{"zh", false, ""}, {"en", false, ""}}, false},
		{"nonboolean primary", []declaration{{"zh", true, ""}, {"en", "false", ""}}, false},
		{"unknown language", []declaration{{"zh", true, ""}, {"fr", false, ""}}, false},
		{"missing language", []declaration{{"zh", true, ""}, {nil, false, ""}}, false},
		{"malformed YAML", []declaration{{"zh", true, "YAML warning"}, {"en", false, ""}}, false},
		{"excess members", []declaration{{"zh", true, ""}, {"en", false, ""}, {"en", false, ""}}, false},
	}
	for seed := int64(1); seed <= 32; seed++ {
		for _, tc := range cases {
			t.Run(fmt.Sprintf("seed=%d/%s", seed, tc.name), func(t *testing.T) {
				id := fmt.Sprintf("%08x-0000-4000-8000-%012x", seed, seed)
				documents := []Document{}
				for _, vault := range []string{"default", "other"} {
					for index, member := range tc.members {
						groupID := id
						if index%2 == 0 {
							groupID = strings.ToUpper(id)
						}
						relative := fmt.Sprintf("notes/%d-%d.en.md", seed, index)
						documents = append(documents, Document{URI: ResourceURI(vault, relative), VaultID: vault,
							Relative: relative, Version: strconv.Itoa(index), Warning: member.warning,
							Metadata: map[string]any{"coral_note_id": groupID, "coral_language": member.language, "coral_primary": member.primary}})
					}
					// A language-like filename and malformed IDs remain independent files.
					for index, metadata := range []map[string]any{{}, {"coral_note_id": "invalid", "coral_language": "en", "coral_primary": false}} {
						relative := fmt.Sprintf("standalone-%d.en.md", index)
						documents = append(documents, Document{URI: ResourceURI(vault, relative), VaultID: vault, Relative: relative, Metadata: metadata})
					}
				}
				original := groupNotes(documents)
				for order := 0; order < 4; order++ {
					rand.New(rand.NewSource(seed+int64(order))).Shuffle(len(documents), func(i, j int) { documents[i], documents[j] = documents[j], documents[i] })
					snapshot := func() []byte {
						rows := []any{}
						for _, d := range documents {
							rows = append(rows, []any{d, d.Metadata, d.Raw, d.Body})
						}
						return jsonBytes(rows)
					}
					input := snapshot()
					groups := groupNotes(documents)
					if len(groups) != len(documents) {
						t.Fatal("family discovery lost physical files")
					}
					coverage := map[string]int{}
					for _, d := range documents {
						f := groups[d.URI]
						if f.Primary.VaultID != d.VaultID {
							t.Fatal("group crossed vault boundary")
						}
						if f.Primary.URI != original[d.URI].Primary.URI || signature(f) != signature(original[d.URI]) {
							t.Fatal("family identity depends on enumeration")
						}
						isDeclared := strings.HasPrefix(d.Relative, "notes/")
						if f.Grouped != (isDeclared && tc.grouped) {
							t.Fatalf("incorrect family validity for %s", d.URI)
						}
						if !f.Grouped && (f.Primary.URI != d.URI || len(f.Versions) != 1) {
							t.Fatal("malformed or ambiguous metadata hid a file")
						}
						if f.Grouped {
							want := "en"
							for _, member := range tc.members {
								if member.language == "zh" {
									want = "zh"
								}
							}
							if f.Primary.Metadata["coral_language"] != want || len(f.Versions) != len(tc.members) {
								t.Fatal("valid family lost its preferred primary or a version")
							}
						}
						if f.Primary.URI == d.URI {
							for _, member := range f.Versions {
								coverage[member.URI]++
							}
						}
					}
					for _, d := range documents {
						if coverage[d.URI] != 1 {
							t.Fatalf("file %s is reachable through %d logical notes", d.URI, coverage[d.URI])
						}
					}
					if !bytes.Equal(input, snapshot()) {
						t.Fatal("grouping mutated its input")
					}
				}
			})
		}
	}
}

type renderingPropertyTokens struct {
	text     string
	codes    []string
	elements []xml.StartElement
}

func renderingPropertyParse(t *testing.T, source string) renderingPropertyTokens {
	t.Helper()
	decoder := xml.NewDecoder(strings.NewReader("<root>" + source + "</root>"))
	decoder.Strict, decoder.Entity, decoder.AutoClose = false, xml.HTMLEntity, xml.HTMLAutoClose
	var out renderingPropertyTokens
	var all, code strings.Builder
	depth, codeDepth := 0, 0
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("cannot inspect generated HTML: %v\n%s", err, source)
		}
		switch token := token.(type) {
		case xml.StartElement:
			depth++
			out.elements = append(out.elements, token)
			if token.Name.Local == "code" {
				codeDepth = depth
				code.Reset()
			}
		case xml.EndElement:
			if depth == codeDepth {
				out.codes = append(out.codes, code.String())
				codeDepth = 0
			}
			depth--
		case xml.CharData:
			all.Write(token)
			if codeDepth != 0 {
				code.Write(token)
			}
		}
	}
	out.text = all.String()
	return out
}

func renderingPropertyRender(t *testing.T, source string) (RenderedMarkdown, renderingPropertyTokens) {
	t.Helper()
	rendered, err := RenderMarkdown(source, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	return rendered, renderingPropertyParse(t, rendered.HTML)
}

func TestGeneratedRawHTMLAndFenceOpacity(t *testing.T) {
	for seed := int64(1); seed <= 96; seed++ {
		rng := rand.New(rand.NewSource(seed))
		payload := fmt.Sprintf(`<script data-seed="%d" data-text="a&b">alert('中文😀');</script>`, seed)
		_, raw := renderingPropertyRender(t, payload)
		if strings.TrimSpace(raw.text) != payload {
			t.Fatalf("seed=%d raw HTML changed visible source: %q", seed, raw.text)
		}
		for _, element := range raw.elements {
			if element.Name.Local == "script" {
				t.Fatalf("seed=%d raw HTML became executable", seed)
			}
		}
		fence := strings.Repeat(string([]byte{'`', '~'}[rng.Intn(2)]), 4+rng.Intn(4))
		code := payload + "\n# Not an article heading\n$$\nx_i^2\n$$\n\\[\ny_i\n\\]\n**参考答案：**不能。\n[[ghost]]\n```\n"
		for _, info := range []string{"text", "latex", "html source", "html", "mermaid"} {
			source := fence + info + "\n" + code + fence + "\n"
			if mathBlocks(source) != source {
				t.Fatalf("seed=%d info=%s math preprocessor changed fenced source", seed, info)
			}
			rendered, tokens := renderingPropertyRender(t, source)
			if !reflect.DeepEqual(tokens.codes, []string{code}) {
				t.Fatalf("seed=%d info=%s fenced source changed: %#v", seed, info, tokens.codes)
			}
			if len(rendered.Headings) != 0 || len(rendered.WikiTargets) != 0 || strings.Contains(rendered.HTML, "data-tex=") {
				t.Fatalf("seed=%d info=%s fenced text activated Markdown or math", seed, info)
			}
			if strings.Contains(rendered.HTML, "data-html") != (info == "html") || strings.Contains(rendered.HTML, "data-mermaid") != (info == "mermaid") {
				t.Fatalf("seed=%d info=%s source-only fence became interactive or diagram became plain source", seed, info)
			}
			for _, element := range tokens.elements {
				if slices.Contains([]string{"script", "style", "iframe", "button", "strong", "em", "a"}, element.Name.Local) {
					t.Fatalf("seed=%d info=%s source became live <%s>", seed, info, element.Name.Local)
				}
			}
		}
	}
}

func TestGeneratedMathDelimitersKeepTeXInertAndCodeLiteral(t *testing.T) {
	for seed := 1; seed <= 96; seed++ {
		formula := fmt.Sprintf(`x_{%d} + \text{"<script>& 中文😀"}`, seed)
		for _, delimiters := range [][2]string{{"$$", "$$"}, {`\[`, `\]`}} {
			_, tokens := renderingPropertyRender(t, delimiters[0]+"\n"+formula+"\n"+delimiters[1]+"\n")
			found := 0
			for _, element := range tokens.elements {
				if element.Name.Local == "script" {
					t.Fatalf("seed=%d formula injected HTML", seed)
				}
				for _, attribute := range element.Attr {
					if attribute.Name.Local == "data-tex" {
						found++
						if attribute.Value != formula {
							t.Fatalf("seed=%d escaped TeX changed: %q", seed, attribute.Value)
						}
					}
				}
			}
			if found != 1 {
				t.Fatalf("seed=%d missing display formula", seed)
			}
		}
		literal := fmt.Sprintf("$x_%d$ [[ghost]] **重点：**不能。", seed)
		rendered, tokens := renderingPropertyRender(t, "`"+literal+"`")
		if !reflect.DeepEqual(tokens.codes, []string{literal}) || strings.Contains(rendered.HTML, "data-tex=") || len(rendered.WikiTargets) != 0 {
			t.Fatalf("seed=%d inline code activated math or links", seed)
		}
		currency, _ := renderingPropertyRender(t, fmt.Sprintf(`Price \$%d and $%d, then $%d.`, seed, seed+1, seed+2))
		if strings.Contains(currency.HTML, "data-tex=") {
			t.Fatalf("seed=%d currency became a formula", seed)
		}
	}
}

func TestGeneratedCJKPunctuationEmphasisBoundaries(t *testing.T) {
	scripts := []string{"中", "あ", "ア", "한", "𠮷"}
	punctuation := []string{"：", ":", "，", ",", "！", "!", "。", ".", ")", "」", "”"}
	for seed := int64(1); seed <= 128; seed++ {
		rng := rand.New(rand.NewSource(seed))
		before, after := scripts[rng.Intn(len(scripts))], scripts[rng.Intn(len(scripts))]
		label := scripts[rng.Intn(len(scripts))] + "答案" + punctuation[rng.Intn(len(punctuation))]
		for _, marker := range []string{"*", "**"} {
			tag := "em"
			if len(marker) == 2 {
				tag = "strong"
			}
			for _, content := range []string{label, "“" + label + "”"} {
				source := before + marker + content + marker + after
				rendered, _ := renderingPropertyRender(t, source)
				want := "<p>" + before + "<" + tag + ">" + content + "</" + tag + ">" + after + "</p>\n"
				if rendered.HTML != want {
					t.Fatalf("seed=%d source=%q wanted %q, got %q", seed, source, want, rendered.HTML)
				}
				escaped, tokens := renderingPropertyRender(t, strings.ReplaceAll(source, "*", `\*`))
				if strings.TrimSuffix(tokens.text, "\n") != source || strings.Contains(escaped.HTML, "<strong>") || strings.Contains(escaped.HTML, "<em>") {
					t.Fatalf("seed=%d escaped markers activated emphasis", seed)
				}
				for _, invalid := range []string{
					before + marker + " " + content + marker + after,
					before + marker + content + " " + marker + after,
					before + marker + content + after,
				} {
					literal, _ := renderingPropertyRender(t, invalid)
					if strings.Contains(literal.HTML, "<"+tag+">") {
						t.Fatalf("seed=%d invalid delimiter boundary activated emphasis: %q", seed, invalid)
					}
				}
			}
		}
	}
}
