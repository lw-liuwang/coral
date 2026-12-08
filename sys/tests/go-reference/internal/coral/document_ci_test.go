package coral

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func fixtureCIReview(content string) map[string]any {
	checks := map[string]any{}
	for _, name := range ciCheckNames {
		checks[name] = map[string]any{"status": "pass", "reason": "This synthetic fixture supplies the expected text and source context."}
	}
	return map[string]any{"content_sha256": digest([]byte(content)), "checks": checks}
}

func TestDocumentCIFixedRulesAndMarkdownScope(t *testing.T) {
	for _, tc := range []struct {
		name, content, mode, rule string
	}{
		{"descriptive boundary", strings.Repeat("word ", 24) + "end.", "", ""},
		{"long description", strings.Repeat("word ", 25) + "end.", "", "STE-6.3"},
		{"procedural boundary", strings.Repeat("word ", 19) + "end.", "procedural", ""},
		{"long procedure", strings.Repeat("word ", 20) + "end.", "procedural", "STE-5.1"},
		{"count exceptions", strings.Repeat("word ", 18) + "`read the source` (retain the original version) 20 ms.", "", ""},
		{"Unicode sentence boundary", strings.Repeat("word ", 20) + "end.\u00a0Read the source.", "", ""},
		{"paragraph", strings.Repeat("The file exists. ", 7), "", "STE-6.6"},
		{"contraction", "Do not wait. You don't need this file.", "", "STE-4.2"},
		{"semicolon", "Read the file; retain its version.", "", "STE-8.1"},
		{"Chinese", strings.Repeat("保留条件、数字和术语；不要改变事实。", 30), "", ""},
		{"protected spans", "---\ntitle: Don't; change\n---\n# Don't; change\n\n`don't; change` and \"don't; change\".\n\n```go\n// don't; change\n```\n\n![don't; change](a.png)\n\n[Read](https://example.com/don't;change).", "", ""},
		{"list", "- Don't change the source.", "", "STE-4.2"},
		{"blockquote", "> Don't change the source.", "", "STE-4.2"},
		{"table", "| Action |\n| --- |\n| Don't change the source. |", "", "STE-4.2"},
		{"directive", "<!-- ste:mode procedural -->\n\n" + strings.Repeat("word ", 20) + "end.", "", "STE-5.1"},
		{"note", "NOTE: " + strings.Repeat("word ", 20) + "end.", "procedural", ""},
		{"warning", "WARNING: " + strings.Repeat("word ", 19) + "end.", "", "STE-5.1"},
		{"unclosed code", "Text.\n\n```go\nDon't hide this.", "", "INPUT.MARKUP"},
		{"unclosed empty code", "```", "", "INPUT.MARKUP"},
		{"unclosed comment", "<!-- Don't hide this.", "", "INPUT.MARKUP"},
		{"code directive", "```html\n<!-- ste:mode procedural -->\n```\n\n" + strings.Repeat("word ", 20) + "end.", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r, err := checkDocumentCI(tc.content, tc.mode, fixtureCIReview(tc.content))
			if err != nil {
				t.Fatal(err)
			}
			if tc.rule == "" {
				if r.Status != "passed" || len(r.Findings) != 0 {
					t.Fatalf("unexpected rejection: %+v", r)
				}
				return
			}
			for _, finding := range r.Findings {
				if finding.Rule == tc.rule && r.Status == "failed" {
					return
				}
			}
			t.Fatalf("missing %s: %+v", tc.rule, r)
		})
	}
}

func TestDocumentCIReviewAndSourceLocations(t *testing.T) {
	content := "\ufeff---\r\ntitle: Source\r\n---\r\n\r\n中文。 Don't alter the source.\r\n"
	r, err := checkDocumentCI(content, "", fixtureCIReview(content))
	if err != nil || len(r.Findings) != 1 || r.Findings[0].Line != 5 || r.Findings[0].Column != 5 {
		t.Fatalf("incorrect source location: %v %+v", err, r)
	}
	for _, state := range []string{"missing", "stale", "blocked", "failed", "empty reason", "missing group"} {
		t.Run(state, func(t *testing.T) {
			content := "保留原文中的 20 ms 限制。"
			var review any = fixtureCIReview(content)
			m := review.(map[string]any)
			checks := m["checks"].(map[string]any)
			switch state {
			case "missing":
				review = nil
			case "stale":
				m["content_sha256"] = digest([]byte("Different content"))
			case "blocked", "failed":
				checks["clarity_and_consistency"] = map[string]any{"status": map[string]string{"blocked": "blocked", "failed": "fail"}[state], "reason": "Source evidence is missing."}
			case "empty reason":
				checks["clarity_and_consistency"] = map[string]any{"status": "pass", "reason": " \n "}
			case "missing group":
				delete(checks, "scope_and_counting")
			}
			r, err := checkDocumentCI(content, "", review)
			if err != nil || r.Status == "passed" {
				t.Fatalf("incomplete review passed: %v %+v", err, r)
			}
		})
	}
}

func TestMCPDocumentCIRequiresReviewAndRechecksEverySubmission(t *testing.T) {
	r := fixture(t)
	app, err := NewApp(r.Config)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(app)
	defer server.Close()
	ctx := context.Background()
	client := mcp.NewClient(&mcp.Implementation{Name: "ci-test", Version: "1"}, nil)
	session, err := client.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: server.URL + "/mcp"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	call := func(name string, args map[string]any, saved bool) map[string]any {
		t.Helper()
		result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		var value map[string]any
		if err := json.Unmarshal(jsonBytes(result.StructuredContent), &value); err != nil {
			t.Fatal(err)
		}
		if result.IsError == saved || value["saved"] != saved {
			t.Fatalf("unexpected write result: %+v", result)
		}
		return value
	}
	bad := "Don't change the source; retain its version."
	args := map[string]any{"vault_id": "default", "title": "CI draft", "content": bad, "directory": "drafts"}
	first := call("create_document", args, false)
	if first["ci"].(map[string]any)["status"] != "failed" {
		t.Fatal(first)
	}
	v, _ := r.Vault("default")
	if _, err := securePath(v.Root, "drafts", true); err == nil {
		t.Fatal("first submission created the destination")
	}
	args["ci_review"] = fixtureCIReview(bad)
	call("create_document", args, false)
	content := "Read the source. Retain its version."
	args["content"] = content
	call("create_document", args, false)
	args["ci_review"] = fixtureCIReview(content)
	created := call("create_document", args, true)
	uri, version := stringValue(created["uri"]), stringValue(created["version"])
	original, err := r.Document(uri)
	if err != nil || !strings.Contains(original.Raw, content) {
		t.Fatal(err, original)
	}
	update := map[string]any{"uri": uri, "version": version, "content": "保留原文中的条件和数字。"}
	call("update_document", update, false)
	after, _ := r.Document(uri)
	if after.Raw != original.Raw {
		t.Fatal("pending review changed the document")
	}
	update["ci_review"] = fixtureCIReview(stringValue(update["content"]))
	call("update_document", update, true)
	stale, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "update_document", Arguments: update})
	if err != nil || !stale.IsError || !strings.Contains(string(jsonBytes(stale)), "已被修改") {
		t.Fatal("stale version was accepted", err, stale)
	}
	current, _ := r.Document(uri)
	translation := "Read the source."
	language := map[string]any{"uri": uri, "version": current.Version, "language": "en", "content": translation}
	call("create_language_version", language, false)
	unchanged, _ := r.Document(uri)
	if unchanged.Raw != current.Raw {
		t.Fatal("pending translation changed the source metadata")
	}
	language["ci_review"] = fixtureCIReview(translation)
	translated := call("create_language_version", language, true)
	stored, err := r.Document(stringValue(translated["uri"]))
	if err != nil || !strings.Contains(stored.Raw, translation) || strings.Contains(stored.Raw, "ci_review") {
		t.Fatal(err, stored)
	}
	guide, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "get_writing_guide", Arguments: map[string]any{"topic": "ci"}})
	if err != nil || guide.IsError || strings.Contains(string(jsonBytes(guide)), "coral://vault/agent/") || !strings.Contains(string(jsonBytes(guide)), "ci_review") {
		t.Fatal(err, guide)
	}
}

func FuzzDocumentCI(f *testing.F) {
	for _, content := range []string{
		"中文。 Don't change the source.",
		"| Action |\n| --- |\n| `code` and **text**. |",
		"- > `code\n  text` and a [link](note.md).",
		"---\ntitle: test\n---\n\n```html\n<!-- literal -->\n```",
		"Read this file.\u00a0Retain its version.",
	} {
		f.Add(content)
	}
	f.Fuzz(func(t *testing.T, content string) {
		if len(content) > 65536 || !utf8.ValidString(content) {
			t.Skip()
		}
		report, err := checkDocumentCI(content, "", nil)
		if err != nil {
			return
		}
		if report.Status == "passed" {
			t.Fatal("an unreviewed draft passed")
		}
		lines := strings.Split(content, "\n")
		for _, finding := range report.Findings {
			if finding.Line < 1 || finding.Line > len(lines) || finding.Column < 1 || finding.Column > utf8.RuneCountInString(lines[finding.Line-1])+1 {
				t.Fatalf("finding points outside the source: %+v", finding)
			}
		}
	})
}
