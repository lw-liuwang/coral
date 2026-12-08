package coral

import (
	"bytes"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"unicode/utf16"
	"unicode/utf8"
)

func propertySegment(raw string) string {
	alphabet := []rune("aAz09 _-中文😀!()'+%#?*")
	var out strings.Builder
	out.WriteByte('n')
	for _, b := range []byte(raw) {
		out.WriteRune(alphabet[int(b)%len(alphabet)])
	}
	return out.String()
}

func FuzzResourceURIRoundTrip(f *testing.F) {
	f.Add("spaces + percent% # fragment", "中文😀")
	f.Add("", "")
	f.Fuzz(func(t *testing.T, directory, name string) {
		if len(directory) > 48 || len(name) > 48 {
			t.Skip()
		}
		relative := propertySegment(directory) + "/" + propertySegment(name) + ".md"
		uri := ResourceURI("default", relative)
		id, got, err := parseURI(uri)
		if err != nil || id != "default" || got != relative {
			t.Fatalf("resource roundtrip %q -> %q -> %q/%q: %v", relative, uri, id, got, err)
		}
		if strings.ContainsAny(uri, "?#") || ResourceURI(id, got) != uri {
			t.Fatalf("resource escaped structural characters incorrectly: %q", uri)
		}
	})
}

func FuzzUnsafeResourceURIRejected(f *testing.F) {
	for n := byte(0); n < 14; n++ {
		f.Add(n, "prefix")
	}
	f.Fuzz(func(t *testing.T, selection byte, prefix string) {
		if len(prefix) > 24 {
			t.Skip()
		}
		segments := []string{"..", "%2e%2e", "%2E%2E", ".hidden", "%2ehidden", "a%2fb", "a%2Fb", "a%5cb", "C%3A", "%00", "%1f", "%7f", "", "%ZZ"}
		uri := "coral://vault/default/" + encodeURI(propertySegment(prefix)) + "/" + segments[int(selection)%len(segments)] + "/sentinel.md"
		r := fixture(t)
		v, err := r.Vault("default")
		if err != nil {
			t.Fatal(err)
		}
		put(t, filepath.Dir(v.Root), "sentinel.md", "outside bytes must stay private")
		if _, err = r.Document(uri); err == nil || appError(err).Status != 400 {
			t.Fatalf("unsafe resource did not fail at its boundary: %q: %v", uri, err)
		}
		if b, _, err := r.Download(uri); err == nil || len(b) != 0 || appError(err).Status != 400 {
			t.Fatalf("download accepted unsafe resource %q: %q: %v", uri, b, err)
		}
	})
}

func FuzzReadUTF16Pagination(f *testing.F) {
	f.Add("中文😀\n# Heading\n𠮷e\u0301", byte(0))
	f.Add("\ufeff---\ntitle: Example\n---\n\n😀", byte(1))
	f.Add("", byte(15))
	f.Fuzz(func(t *testing.T, raw string, size byte) {
		if !utf8.ValidString(raw) || len(raw) > 256 {
			t.Skip()
		}
		r := fixture(t)
		v, err := r.Vault("default")
		if err != nil {
			t.Fatal(err)
		}
		put(t, v.Root, "page.md", raw)
		d, err := r.Document(ResourceURI("default", "page.md"))
		if err != nil {
			t.Fatal(err)
		}
		limit, offset := int(size)%16+1, 0
		total := len(utf16.Encode([]rune(raw)))
		var combined strings.Builder
		for page := 0; ; page++ {
			if page > total+1 {
				t.Fatal("pagination did not terminate")
			}
			part, err := r.Read(d.URI, ReadOptions{Offset: offset, MaxChars: limit, Version: d.Version})
			if err != nil {
				t.Fatal(err)
			}
			text := part["content"].(string)
			units := len(utf16.Encode([]rune(text)))
			if !utf8.ValidString(text) || part["total_chars"] != total || part["offset"] != offset || part["version"] != d.Version {
				t.Fatalf("inconsistent page: %#v", part)
			}
			if part["start_line"] != strings.Count(combined.String(), "\n")+1 || units > limit && !(limit == 1 && units == 2) {
				t.Fatalf("invalid page boundary: %#v", part)
			}
			combined.WriteString(text)
			if part["next_offset"] == nil {
				if part["truncated"] != false || offset+units != total {
					t.Fatalf("inconsistent final page: %#v", part)
				}
				break
			}
			next := part["next_offset"].(int)
			if next <= offset || next != offset+units || next >= total || part["truncated"] != true {
				t.Fatalf("non-progressing or discontinuous page: %#v", part)
			}
			offset = next
		}
		if combined.String() != raw {
			t.Fatalf("pages changed content: got %q, want %q", combined.String(), raw)
		}
	})
}

func FuzzDownloadPreservesUnparsedBytes(f *testing.F) {
	f.Add([]byte("---\ninvalid: [\n---\n# Original body"))
	f.Add([]byte("---\nloop: &loop {self: *loop}\n---\nBody"))
	f.Add([]byte{0xff, 0x00, 0xfe, 0xc0, 0x80})
	f.Add([]byte("\ufeff---\r\ntitle: 中文\r\n---\r\n😀\r\n"))
	f.Fuzz(func(t *testing.T, raw []byte) {
		if len(raw) > 512 {
			t.Skip()
		}
		r := fixture(t)
		v, err := r.Vault("default")
		if err != nil {
			t.Fatal(err)
		}
		put(t, v.Root, "bytes.md", string(raw))
		uri := ResourceURI("default", "bytes.md")
		got, metadata, err := r.Download(uri)
		if err != nil || !bytes.Equal(got, raw) || metadata["size_bytes"] != len(raw) {
			t.Fatalf("download changed disk bytes: got %x, want %x: %v", got, raw, err)
		}
		read, err := r.Read(uri, ReadOptions{MaxChars: 64000})
		if !utf8.Valid(raw) {
			if err == nil || appError(err).Status != 400 {
				t.Fatalf("non-UTF8 text read was not rejected: %v", err)
			}
		} else if err != nil || read["content"] != string(raw) || read["version"] != metadata["version"] {
			t.Fatalf("text read changed raw content or version: %#v: %v", read, err)
		}
	})
}

func FuzzVersionedExternalWritePreservesBytes(f *testing.F) {
	f.Add("old", "new😀", false)
	f.Add("---\ntitle: Before\n---\n", "external\x00data", true)
	f.Fuzz(func(t *testing.T, old, external string, duringReplace bool) {
		if !utf8.ValidString(old) || !utf8.ValidString(external) || len(old)+len(external) > 512 {
			t.Skip()
		}
		old, external = "Original:\n"+old, "External:\n"+external
		r := fixture(t)
		v, err := r.Vault("default")
		if err != nil {
			t.Fatal(err)
		}
		put(t, v.Root, "version.md", old)
		d, err := r.Document(ResourceURI("default", "version.md"))
		if err != nil {
			t.Fatal(err)
		}
		if duringReplace {
			r.testHook = func(phase string) error {
				if phase == "before-replace" {
					return os.WriteFile(filepath.Join(v.Root, "version.md"), []byte(external), 0644)
				}
				return nil
			}
		} else {
			put(t, v.Root, "version.md", external)
		}
		if _, err := r.Update(d.URI, "attempted overwrite", d.Version); err == nil || appError(err).Status != 409 {
			t.Fatalf("stale update was not rejected: %v", err)
		}
		r.testHook = nil
		if _, err := r.Read(d.URI, ReadOptions{Version: d.Version}); err == nil || appError(err).Status != 409 {
			t.Fatalf("stale read was not rejected: %v", err)
		}
		if err := r.Delete(d.URI, d.Version, "", false); err == nil || appError(err).Status != 409 {
			t.Fatalf("stale deletion was not rejected: %v", err)
		}
		b, _, err := r.Download(d.URI)
		if err != nil || !bytes.Equal(b, []byte(external)) {
			t.Fatalf("external bytes changed: %q: %v", b, err)
		}
	})
}

func propertyMetadata(value string, number int) map[string]any {
	return map[string]any{"title": "Existing title", "created": "2000-01-02", "custom": value,
		"nested": map[string]any{"enabled": true, "number": number}, "tags": []any{value, "中文", nil}}
}

func FuzzMetadataSerializationRoundTrip(f *testing.F) {
	f.Add("2026-12-01", 42)
	f.Add("<&>\nquote: \"😀\"\x00", -1)
	f.Fuzz(func(t *testing.T, value string, number int) {
		if !utf8.ValidString(value) || len(value) > 512 {
			t.Skip()
		}
		want := propertyMetadata(value, number)
		raw, err := serialize(want, "# Body\n\n"+value)
		if err != nil {
			t.Fatal(err)
		}
		got, _, err := parseMarkdown(string(raw))
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("metadata roundtrip changed types or values: got %#v, want %#v: %v", got, want, err)
		}
	})
}

func FuzzBodyOnlyUpdatePreservesMetadata(f *testing.F) {
	f.Add("2026-12-01", "Replacement😀", 7)
	f.Add("null", "\n---\nnot frontmatter", -2)
	f.Fuzz(func(t *testing.T, value, body string, number int) {
		if !utf8.ValidString(value) || !utf8.ValidString(body) || len(value)+len(body) > 512 {
			t.Skip()
		}
		// Git is optional; this campaign exercises the supported no-Git write path.
		t.Setenv("PATH", "")
		r := fixture(t)
		v, err := r.Vault("default")
		if err != nil {
			t.Fatal(err)
		}
		want := propertyMetadata(value, number)
		raw, err := serialize(want, "Original body")
		if err != nil {
			t.Fatal(err)
		}
		put(t, v.Root, "metadata.md", string(raw))
		d, err := r.Document(ResourceURI("default", "metadata.md"))
		if err != nil {
			t.Fatal(err)
		}
		body = "Updated body\n" + body
		updated, err := r.Update(d.URI, body, d.Version)
		if err != nil {
			t.Fatal(err)
		}
		if updated.Body != body || updated.Relative != d.Relative || updated.Metadata["updated"] == nil {
			t.Fatalf("body-only update changed its contract: %#v", updated)
		}
		got := make(map[string]any, len(updated.Metadata))
		for key, value := range updated.Metadata {
			if key != "updated" {
				got[key] = value
			}
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("body-only update changed metadata: got %#v, want %#v", got, want)
		}
		if updated.Version == d.Version {
			t.Fatalf("changed content retained its old version: %s", updated.Version)
		}
	})
}
