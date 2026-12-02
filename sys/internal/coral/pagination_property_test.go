package coral

import (
	"context"
	"encoding/json"
	"math"
	"math/big"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestPaginationExtremeParametersAcrossWeb(t *testing.T) {
	a := uxApp(t)
	d := createTest(t, a.Registry, "Boundary", "# Start\n\nNeedle\n\n## Selected\n\n😀", "")
	maximum := strconv.Itoa(math.MaxInt)
	for _, c := range []struct{ query, field string }{
		{"/api/documents?vault=default&cursor=" + maximum + "&limit=100", "documents"},
		{"/api/search?vault=default&q=Needle&cursor=" + maximum + "&limit=100", "results"},
	} {
		t.Run(c.query, func(t *testing.T) {
			response := httptest.NewRecorder()
			a.ServeHTTP(response, httptest.NewRequest("GET", c.query, nil))
			if response.Code != 200 {
				t.Fatalf("an out-of-range cursor must return an empty page: %d %s", response.Code, response.Body.String())
			}
			var page map[string]any
			if err := json.Unmarshal(response.Body.Bytes(), &page); err != nil {
				t.Fatal(err)
			}
			if len(page[c.field].([]any)) != 0 || page["next_cursor"] != nil {
				t.Fatalf("out-of-range cursor did not return an exhausted page: %+v", page)
			}
		})
	}
	query := "/api/document?" + url.Values{"uri": {d.URI}, "heading": {"Selected"}, "offset": {maximum}}.Encode()
	response := httptest.NewRecorder()
	a.ServeHTTP(response, httptest.NewRequest("GET", query, nil))
	if response.Code != 400 {
		t.Fatalf("an out-of-range heading offset must be rejected: %d %s", response.Code, response.Body.String())
	}
}

func FuzzPageBounds(f *testing.F) {
	for _, values := range [][3]uint64{{0, 0, 1}, {1, math.MaxInt, 100}, {math.MaxInt, math.MaxInt, 100}, {math.MaxInt, math.MaxInt - 50, 100}} {
		f.Add(values[0], values[1], values[2])
	}
	f.Fuzz(func(t *testing.T, totalBits, cursorBits, limitBits uint64) {
		total := int(totalBits & uint64(math.MaxInt))
		cursor := int(cursorBits & uint64(math.MaxInt))
		limit := int(limitBits%uint64(math.MaxInt)) + 1
		start, end, next := pageBounds(total, cursor, limit)
		// The oracle uses unbounded integers; cursor+limit may exceed a machine int.
		wantEnd := new(big.Int).Add(big.NewInt(int64(cursor)), big.NewInt(int64(limit)))
		if wantEnd.Cmp(big.NewInt(int64(total))) > 0 {
			wantEnd.SetInt64(int64(total))
		}
		wantStart := cursor
		if cursor > total {
			wantStart = total
		}
		if start != wantStart || int64(end) != wantEnd.Int64() || start < 0 || end < start || end > total || end-start > limit {
			t.Fatalf("invalid page: total=%d cursor=%d limit=%d -> %d:%d (want %d:%s)", total, cursor, limit, start, end, wantStart, wantEnd)
		}
		if end < total {
			if next != end || end <= start {
				t.Fatalf("page did not advance: %d:%d, next=%v", start, end, next)
			}
		} else if next != nil {
			t.Fatalf("exhausted page has next cursor: %v", next)
		}
	})
}

func FuzzMCPNumericCursor(f *testing.F) {
	for _, value := range []float64{0, 1, 100, float64(math.MaxInt), math.MaxFloat64} {
		f.Add(value)
	}
	f.Fuzz(func(t *testing.T, value float64) {
		if math.IsNaN(value) || math.IsInf(value, 0) || value < 0 {
			t.Skip()
		}
		value = math.Trunc(value)
		got := numberArg(map[string]any{"cursor": value}, "cursor", 0)
		if got < 0 || value >= float64(math.MaxInt) && got != math.MaxInt || value < float64(math.MaxInt) && float64(got) != value {
			t.Fatalf("numeric cursor wrapped: %g -> %d", value, got)
		}
	})
}

func TestPaginationExtremeParametersAcrossMCP(t *testing.T) {
	a := uxApp(t)
	d := createTest(t, a.Registry, "Boundary", "# Start\n\nNeedle\n\n## Selected\n\n😀", "")
	server := httptest.NewServer(a)
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	client := mcp.NewClient(&mcp.Implementation{Name: "pagination-property", Version: "1"}, nil)
	session, err := client.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: server.URL + "/mcp"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	for _, c := range []struct{ tool, field string }{{"list_documents", "documents"}, {"search_documents", "results"}, {"browse_directory", "entries"}} {
		for _, cursor := range []float64{float64(math.MaxInt), math.MaxFloat64} {
			args := map[string]any{"vault_id": "default", "cursor": cursor}
			if c.tool == "search_documents" {
				args["query"] = "Needle"
			}
			result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: c.tool, Arguments: args})
			if err != nil || result.IsError {
				t.Fatalf("%s cursor %g failed: %+v %v", c.tool, cursor, result, err)
			}
			var page map[string]any
			if err := jsonUnmarshal(result.StructuredContent, &page); err != nil {
				t.Fatal(err)
			}
			if len(page[c.field].([]any)) != 0 || page["next_cursor"] != nil {
				t.Fatalf("out-of-range cursor did not return an exhausted page: %+v", page)
			}
		}
	}
	result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "read_document", Arguments: map[string]any{"uri": d.URI, "heading": "Selected", "offset": math.MaxFloat64}})
	if err != nil || !result.IsError {
		t.Fatalf("out-of-range heading offset was not rejected: %+v %v", result, err)
	}
}
