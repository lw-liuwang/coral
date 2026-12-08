package coral

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
	"unicode/utf8"
)

func lifecycleName(raw string) string {
	alphabet := []rune("aAz09 _-中文😀!()+%#")
	var out strings.Builder
	out.WriteByte('n')
	for _, b := range []byte(raw) {
		out.WriteRune(alphabet[int(b)%len(alphabet)])
	}
	out.WriteByte('z')
	return out.String()
}

func lifecycleFixture(t *testing.T) (*Registry, Vault) {
	t.Helper()
	t.Setenv("PATH", "")
	r := fixture(t)
	v, err := r.Vault("default")
	if err != nil {
		t.Fatal(err)
	}
	return r, v
}

func lifecycleConflict(t *testing.T, err error) {
	t.Helper()
	if err == nil || appError(err).Status != 409 {
		t.Fatalf("expected conflict without mutation: %v", err)
	}
}

func lifecycleExactBytes(t *testing.T, r *Registry, uri, want string) {
	t.Helper()
	b, _, err := r.Download(uri)
	if err != nil || string(b) != want {
		t.Fatalf("bytes changed for %q: got %q, want %q: %v", uri, b, want, err)
	}
}

func lifecycleFamily(t *testing.T, r *Registry, uri, group, directory string, want map[string]string) Family {
	t.Helper()
	family, err := r.Family(uri)
	if err != nil || !family.Grouped || family.Issue != "" || len(family.Versions) != 2 {
		t.Fatalf("bilingual family became incomplete: %+v: %v", family, err)
	}
	if family.Primary.Metadata["coral_language"] != "zh" {
		t.Fatal("Chinese primary changed", family.Primary)
	}
	seen := map[string]bool{}
	for _, member := range family.Versions {
		language := member.Metadata["coral_language"].(string)
		if seen[language] || member.Metadata["coral_note_id"] != group || path.Dir(member.Relative) != directory {
			t.Fatal("language membership or location changed", member)
		}
		seen[language] = true
		lifecycleExactBytes(t, r, member.URI, want[language])
	}
	return family
}

func FuzzBilingualNoteLifecycle(f *testing.F) {
	f.Add("中文 % +", "source😀")
	f.Add("", "")
	f.Fuzz(func(t *testing.T, seed, body string) {
		if len(seed) > 10 || len(body) > 64 || !utf8.ValidString(body) {
			t.Skip()
		}
		r, v := lifecycleFixture(t)
		stem := lifecycleName(seed)
		d, err := r.Create("default", "Chinese", "Chinese body\n"+body, map[string]any{"custom": seed}, stem, "docs")
		if err != nil {
			t.Fatal(err)
		}
		en, err := r.CreateLanguage(d.URI, "en", "English body\n"+body, d.Version, "zh", "English")
		if err != nil {
			t.Fatal(err)
		}
		family, err := r.Family(en.URI)
		if err != nil {
			t.Fatal(err)
		}
		group := family.Primary.Metadata["coral_note_id"].(string)
		want := map[string]string{}
		for _, member := range family.Versions {
			want[member.Metadata["coral_language"].(string)] = member.Raw
		}
		ordinary := "docs/ordinary.en.md"
		put(t, v.Root, ordinary, "Independent ordinary English file\n"+body)
		lifecycleConflict(t, r.Delete(d.URI, d.Version, "", false))
		put(t, v.Root, "docs/taken.en.md", "incumbent translation")
		_, err = r.Rename(family.Primary.URI, "taken.md", family.Primary.Version, family.Signature, false)
		lifecycleConflict(t, err)
		lifecycleFamily(t, r, d.URI, group, "docs", want)
		lifecycleExactBytes(t, r, ResourceURI("default", "docs/taken.en.md"), "incumbent translation")
		if exists(filepath.Join(v.Root, "docs/taken.md")) {
			t.Fatal("failed family rename partially created its primary")
		}
		renamed, err := r.Rename(family.Primary.URI, "renamed-"+stem+".md", family.Primary.Version, family.Signature, false)
		if err != nil {
			t.Fatal(err)
		}
		family = lifecycleFamily(t, r, renamed.URI, group, "docs", want)
		if err := r.CreateDirectory("default", "", "archive"); err != nil {
			t.Fatal(err)
		}
		var secondary string
		for _, member := range family.Versions {
			if member.Metadata["coral_language"] == "en" {
				secondary = "archive/" + path.Base(member.Relative)
			}
		}
		put(t, v.Root, secondary, "incumbent destination")
		destination := "archive/" + path.Base(family.Primary.Relative)
		_, err = r.Relocate(family.Primary.URI, destination, family.Primary.Version, family.Signature, false)
		lifecycleConflict(t, err)
		lifecycleFamily(t, r, family.Primary.URI, group, "docs", want)
		lifecycleExactBytes(t, r, ResourceURI("default", secondary), "incumbent destination")
		if err := os.Remove(filepath.Join(v.Root, filepath.FromSlash(secondary))); err != nil {
			t.Fatal(err)
		}
		moved, err := r.Relocate(family.Primary.URI, destination, family.Primary.Version, family.Signature, false)
		if err != nil {
			t.Fatal(err)
		}
		family = lifecycleFamily(t, r, moved.URI, group, "archive", want)
		receipt, err := r.DeleteWithReceipt(family.Primary.URI, family.Primary.Version, family.Signature, false)
		if err != nil {
			t.Fatal(err)
		}
		for _, member := range family.Versions {
			if _, err := r.Document(member.URI); err == nil {
				t.Fatal("deleted language remained available", member.URI)
			}
		}
		put(t, v.Root, destination, "restore must not overwrite")
		lifecycleConflict(t, r.RestoreTrash(receipt.VaultID, receipt.EntryID, receipt.Version, false))
		lifecycleExactBytes(t, r, ResourceURI("default", destination), "restore must not overwrite")
		if exists(filepath.Join(v.Root, filepath.FromSlash(secondary))) {
			t.Fatal("failed family restore partially restored its translation")
		}
		if err := os.Remove(filepath.Join(v.Root, filepath.FromSlash(destination))); err != nil {
			t.Fatal(err)
		}
		if err := r.RestoreTrash(receipt.VaultID, receipt.EntryID, receipt.Version, false); err != nil {
			t.Fatal(err)
		}
		lifecycleFamily(t, r, moved.URI, group, "archive", want)
		lifecycleExactBytes(t, r, ResourceURI("default", ordinary), "Independent ordinary English file\n"+body)
		independent, err := r.Family(ResourceURI("default", ordinary))
		if err != nil || independent.Grouped || len(independent.Versions) != 1 {
			t.Fatalf("ordinary .en.md file was associated automatically: %+v: %v", independent, err)
		}
	})
}

func FuzzPlainNoteLifecycle(f *testing.F) {
	f.Add("spaces + %", "original😀", "updated中文")
	f.Add("", "", "")
	f.Fuzz(func(t *testing.T, seed, first, second string) {
		if len(seed) > 10 || len(first)+len(second) > 96 || !utf8.ValidString(first+second) {
			t.Skip()
		}
		r, _ := lifecycleFixture(t)
		stem := lifecycleName(seed)
		d, err := r.Create("default", "Original title", "First\n"+first, map[string]any{"custom": "kept"}, stem, "")
		if err != nil {
			t.Fatal(err)
		}
		duplicate, err := r.Create("default", "Duplicate", "separate bytes", nil, stem, "")
		if err != nil || duplicate.URI == d.URI {
			t.Fatalf("create overwrote an existing note: %+v: %v", duplicate, err)
		}
		lifecycleExactBytes(t, r, d.URI, d.Raw)
		updated, err := r.Update(d.URI, "Second\n"+second, d.Version)
		if err != nil || updated.Metadata["custom"] != "kept" {
			t.Fatalf("versioned update failed: %+v: %v", updated, err)
		}
		_, err = r.Update(d.URI, "stale update", d.Version)
		lifecycleConflict(t, err)
		if err := r.CreateDirectory("default", "", "archive"); err != nil {
			t.Fatal(err)
		}
		destination := "archive/" + path.Base(updated.Relative)
		_, err = r.Relocate(updated.URI, destination, d.Version, "", false)
		lifecycleConflict(t, err)
		moved, err := r.Relocate(updated.URI, destination, updated.Version, "", false)
		if err != nil {
			t.Fatal(err)
		}
		lifecycleExactBytes(t, r, moved.URI, updated.Raw)
		lifecycleConflict(t, r.Delete(moved.URI, d.Version, "", false))
		receipt, err := r.DeleteWithReceipt(moved.URI, moved.Version, "", false)
		if err != nil {
			t.Fatal(err)
		}
		incumbent, err := r.Create("default", "Incumbent", "do not overwrite", nil, stem, "archive")
		if err != nil || incumbent.URI != moved.URI {
			t.Fatalf("incumbent fixture failed: %+v: %v", incumbent, err)
		}
		lifecycleConflict(t, r.RestoreTrash(receipt.VaultID, receipt.EntryID, receipt.Version, false))
		lifecycleExactBytes(t, r, incumbent.URI, incumbent.Raw)
		lifecycleConflict(t, r.RestoreTrash(receipt.VaultID, receipt.EntryID, "stale", false))
		if err := r.Delete(incumbent.URI, incumbent.Version, "", false); err != nil {
			t.Fatal(err)
		}
		if err := r.RestoreTrash(receipt.VaultID, receipt.EntryID, receipt.Version, false); err != nil {
			t.Fatal(err)
		}
		lifecycleExactBytes(t, r, moved.URI, updated.Raw)
		lifecycleExactBytes(t, r, duplicate.URI, duplicate.Raw)
	})
}

func lifecycleSearchURIs(t *testing.T, r *Registry, query string) []string {
	t.Helper()
	result, err := r.Search(query, "default", 100, 0)
	if err != nil {
		t.Fatal(err)
	}
	uris := []string{}
	for _, item := range result["results"].([]any) {
		uris = append(uris, item.(map[string]any)["uri"].(string))
	}
	sort.Strings(uris)
	return uris
}

func FuzzSearchConjunctionInvariants(f *testing.F) {
	f.Add(byte(0), "noise")
	f.Add(byte(3), "中文😀")
	f.Fuzz(func(t *testing.T, selection byte, noise string) {
		if len(noise) > 64 {
			t.Skip()
		}
		r, v := lifecycleFixture(t)
		padding := fmt.Sprintf("noise%x", sha256.Sum256([]byte(noise)))
		bodies := []string{"alpha beta café 中文", "alpha gamma", "beta café", "gamma 中文"}
		for n, body := range bodies {
			put(t, v.Root, fmt.Sprintf("note-%d.md", n), body+"\n"+padding)
		}
		r = r.scoped(true)
		pairs := [][2]string{{"alpha", "beta"}, {"alpha", "cafe"}, {"beta", "cafe"}, {"gamma", "中文"}}
		choice := int(selection) % len(pairs)
		pair := pairs[choice]
		left := lifecycleSearchURIs(t, r, pair[0])
		conjunction := lifecycleSearchURIs(t, r, pair[0]+" "+pair[1])
		want := []string{}
		for _, n := range [][]int{{0}, {0}, {0, 2}, {3}}[choice] {
			want = append(want, ResourceURI("default", fmt.Sprintf("note-%d.md", n)))
		}
		if !reflect.DeepEqual(conjunction, want) {
			t.Fatalf("AND search did not match independently constructed documents: %v != %v", conjunction, want)
		}
		for _, uri := range conjunction {
			position := sort.SearchStrings(left, uri)
			if position == len(left) || left[position] != uri {
				t.Fatal("adding an AND term expanded the result set", left, conjunction)
			}
		}
		for _, query := range []string{pair[1] + " " + pair[0], "\t" + strings.ToUpper(pair[0]) + "  \n" + strings.ToUpper(pair[1]) + "\t", pair[0] + " " + pair[1] + " " + pair[0]} {
			if got := lifecycleSearchURIs(t, r, query); !reflect.DeepEqual(got, conjunction) {
				t.Fatalf("query transformation changed its URI set: %q: %v != %v", query, got, conjunction)
			}
		}
		if got, want := lifecycleSearchURIs(t, r, "CAFÉ"), []string{ResourceURI("default", "note-0.md"), ResourceURI("default", "note-2.md")}; !reflect.DeepEqual(got, want) {
			t.Fatalf("promised Latin case/accent folding changed: %v != %v", got, want)
		}
	})
}

func FuzzRelocationSourceOpacity(f *testing.F) {
	f.Add("中文 % +", "opaque payload")
	f.Add("", "")
	f.Fuzz(func(t *testing.T, seed, payload string) {
		if len(seed) > 10 || len(payload) > 64 || !utf8.ValidString(payload) {
			t.Skip()
		}
		r, v := lifecycleFixture(t)
		stem := lifecycleName(seed)
		relative := "docs/" + stem + ".md"
		oldURI := ResourceURI("default", relative)
		padding := fmt.Sprintf("%x", []byte(payload))
		put(t, v.Root, relative, "Target\n"+padding)
		put(t, v.Root, "docs/image.png", "exact image bytes")
		oldTarget := "[![Alt](docs/image.png)](<" + oldURI + "> \"opaque <" + oldURI + ">\")"
		opaque := "`" + oldTarget + "`\n\n```text\n" + oldTarget + "\n```\n\n```html\n<a href=\"" + oldURI + "\">" + oldTarget + "</a>\n```\n\n<div>" + oldTarget + "</div>\n"
		front := "---\ntitle: Reference\nreference: " + oldURI + "\n---\n"
		put(t, v.Root, "reference.md", front+oldTarget+"\n\n"+opaque)
		ordinary := "ordinary.en.md"
		put(t, v.Root, ordinary, "Independent language-looking note\n"+padding)
		d, err := r.Document(oldURI)
		if err != nil {
			t.Fatal(err)
		}
		entry, err := r.Entry(ResourceURI("default", "docs"))
		if err != nil {
			t.Fatal(err)
		}
		_, err = r.Relocate(entry.URI, "archive", entry.Version, "", true)
		if err != nil {
			t.Fatal(err)
		}
		movedURI := ResourceURI("default", "archive/"+path.Base(relative))
		newTarget := "[![Alt](archive/image.png)](<" + movedURI + "> \"opaque <" + oldURI + ">\")"
		want := front + newTarget + "\n\n" + opaque
		lifecycleExactBytes(t, r, ResourceURI("default", "reference.md"), want)
		lifecycleExactBytes(t, r, movedURI, d.Raw)
		if got := readTest(t, v.Root, "archive/image.png"); got != "exact image bytes" {
			t.Fatal("directory relocation changed its attachment bytes", got)
		}
		lifecycleExactBytes(t, r, ResourceURI("default", ordinary), "Independent language-looking note\n"+padding)
		family, err := r.Family(ResourceURI("default", ordinary))
		if err != nil || family.Grouped || len(family.Versions) != 1 {
			t.Fatalf("ordinary .en.md file was grouped: %+v: %v", family, err)
		}
	})
}
