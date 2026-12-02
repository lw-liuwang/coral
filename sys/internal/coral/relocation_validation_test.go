package coral

import (
	"net/url"
	"strings"
	"testing"
)

func TestRelocationValidationOrderAcrossWebAndMCP(t *testing.T) {
	a := uxApp(t)
	r := a.Registry
	d := createTest(t, r, "Original", "Unchanged", "docs")
	directory := ResourceURI("default", "docs")
	for _, c := range []struct {
		tool, uri, name, directory, message string
		status                              int
	}{
		{"rename_document", d.URI, "invalid.txt", "", "文件名称必须保留 .md 或 .markdown 扩展名", 400},
		{"rename_document", d.URI, "valid.md", "", "内容已修改，请刷新后重试", 409},
		{"rename_directory", d.URI, "invalid/name", "", "资源类型不匹配", 400},
		{"rename_document", directory, "invalid/name", "", "资源类型不匹配", 400},
		{"move_document", directory, "", "../outside", "资源类型不匹配", 400},
		{"move_document", d.URI, "", "../outside", "无效的知识库相对路径", 400},
	} {
		t.Run(c.tool+"/"+c.uri+"/"+c.name+c.directory, func(t *testing.T) {
			_, err := r.callTool(c.tool, map[string]any{"uri": c.uri, "name": c.name, "directory": c.directory, "version": "stale"})
			if err == nil || appError(err).Status != c.status || appError(err).Message != c.message {
				t.Fatalf("wanted %d %q, got %v", c.status, c.message, err)
			}
		})
	}
	for _, c := range []struct {
		name, message string
		status        int
	}{
		{"invalid.txt", "文件名称必须保留 .md 或 .markdown 扩展名", 400},
		{"valid.md", "内容已修改，请刷新后重试", 409},
	} {
		t.Run("Web/"+c.name, func(t *testing.T) {
			response := webForm(a, "/rename", url.Values{"uri": {d.URI}, "name": {c.name}, "version": {"stale"}})
			if response.Code != c.status || !strings.Contains(response.Body.String(), c.message) {
				t.Fatalf("wanted %d %q, got %d %s", c.status, c.message, response.Code, response.Body.String())
			}
		})
	}
	current, err := r.Document(d.URI)
	if err != nil || current.Raw != d.Raw {
		t.Fatalf("validation mutated the document: %+v %v", current, err)
	}
}
