package coral

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	extast "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/text"
)

var ciCheckNames = []string{"scope_and_counting", "vocabulary_and_meaning", "grammar_and_voice", "instructions_and_conditions", "clarity_and_consistency"}

type ciCheck struct {
	Status string `json:"status"`
	Reason string `json:"reason"`
}

type ciReview struct {
	ContentSHA256 string             `json:"content_sha256"`
	Checks        map[string]ciCheck `json:"checks"`
}

type ciFinding struct {
	Rule       string `json:"rule"`
	Line       int    `json:"line"`
	Column     int    `json:"column"`
	Message    string `json:"message"`
	Suggestion string `json:"suggestion"`
}

type ciSentence struct {
	Line      int    `json:"line"`
	Column    int    `json:"column"`
	WordCount int    `json:"word_count"`
	Mode      string `json:"mode"`
	Limit     int    `json:"limit"`
}

type ciReport struct {
	Status         string       `json:"status"`
	ContentSHA256  string       `json:"content_sha256"`
	Mode           string       `json:"mode"`
	Findings       []ciFinding  `json:"findings"`
	Sentences      []ciSentence `json:"sentence_metrics"`
	RequiredChecks []string     `json:"required_checks"`
	SemanticReview string       `json:"semantic_review"`
	ReviewIssues   []string     `json:"review_issues"`
	Review         *ciReview    `json:"agent_review,omitempty"`
	NextStep       string       `json:"next_step"`
	Limits         string       `json:"limits"`
	lineOffsets    []int
	source         string
}

var ciContraction = regexp.MustCompile(`(?i)\b(?:(?:don|doesn|didn|isn|aren|wasn|weren|hasn|haven|hadn|can|couldn|mustn|needn|shouldn|wouldn|won|shan)['’]t|(?:I|you|we|they|he|she|it)['’](?:m|re|ve|ll|d))\b`)
var ciWord = regexp.MustCompile(`[\p{L}\p{N}]+(?:[-_'’./][\p{L}\p{N}]+)*`)
var ciLiteral = regexp.MustCompile("\"[^\"\n]*\"|“[^”]*”|‘[^’]*’|\\$[^$\\n]+\\$")
var ciCountAtom = regexp.MustCompile(`\b(?:[A-Za-z]\.){2,}|\b[0-9]+(?:[.,][0-9]+)*\s+(?:degrees Celsius|degrees Fahrenheit|kilograms|kilometers|millimeters|centimeters|milliliters|milligrams|seconds|minutes|hours|meters|metres|volts|watts|kg|mg|km|cm|mm|ms|Hz|MHz|kHz|kPa|MPa|mL|ml|rpm|psi|ft|lb|°C|°F|m|s|g|A|V|W|L)\b`)
var ciDirective = regexp.MustCompile(`^<!--\s*ste:mode\s+(procedural|descriptive)\s*-->$`)

func ciBlank(view []byte, start, end int, atom bool) {
	for i := start; i < end; i++ {
		if view[i] != '\n' && view[i] != '\r' {
			view[i] = ' '
		}
	}
	if atom && start < end {
		view[start] = 'X'
	}
}

func (r *ciReport) location(offset int) (int, int) {
	i := sort.Search(len(r.lineOffsets), func(i int) bool { return r.lineOffsets[i] > offset }) - 1
	return i + 1, utf8.RuneCountInString(r.source[r.lineOffsets[i]:offset]) + 1
}

func (r *ciReport) add(rule string, offset int, message, suggestion string) {
	line, column := r.location(offset)
	r.Findings = append(r.Findings, ciFinding{rule, line, column, message, suggestion})
}

func ciInlineView(n ast.Node, source []byte, start, end int) []byte {
	view := bytes.Clone(source[start:end])
	ciBlank(view, 0, len(view), false)
	_ = ast.Walk(n, func(child ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch child := child.(type) {
		case *ast.CodeSpan:
			if first, ok := child.FirstChild().(*ast.Text); ok {
				view[first.Segment.Start-start] = 'X'
			}
			return ast.WalkSkipChildren, nil
		case *ast.Image, *ast.AutoLink:
			return ast.WalkSkipChildren, nil
		case *ast.Text:
			copy(view[child.Segment.Start-start:child.Segment.Stop-start], child.Segment.Value(source))
		}
		return ast.WalkContinue, nil
	})
	for _, span := range ciLiteral.FindAllIndex(view, -1) {
		ciBlank(view, span[0], span[1], true)
	}
	return view
}

func (r *ciReport) scanBlock(view []byte, offset int, mode string, paragraph bool) {
	counter := bytes.Clone(view)
	depth, open := 0, 0
	for i, c := range counter {
		if c == '(' {
			if depth == 0 {
				open = i
			}
			depth++
		} else if c == ')' && depth > 0 {
			depth--
			if depth == 0 {
				ciBlank(counter, open, i+1, true)
			}
		}
	}
	for _, span := range ciCountAtom.FindAllIndex(counter, -1) {
		ciBlank(counter, span[0], span[1], true)
	}
	start, count := 0, 0
	inspect := func(end int) {
		prose := string(view[start:end])
		words := ciWord.FindAllIndex(counter[start:end], -1)
		if len(words) == 0 || strings.ContainsFunc(prose, func(c rune) bool { return unicode.IsLetter(c) && !unicode.In(c, unicode.Latin) }) {
			start = end
			return
		}
		for i, c := range view[start:end] {
			if c == ';' {
				r.add("STE-8.1", offset+start+i, "A semicolon is not permitted in English prose.", "Use a period or rewrite the sentence.")
			}
		}
		for _, span := range ciContraction.FindAllIndex(view[start:end], -1) {
			r.add("STE-4.2", offset+start+span[0], "Use the full form of this contraction.", "Expand the contraction without changing its meaning.")
		}
		limit, rule := 25, "STE-6.3"
		if mode == "procedural" {
			limit, rule = 20, "STE-5.1"
		}
		at := offset + start + words[0][0]
		line, column := r.location(at)
		r.Sentences = append(r.Sentences, ciSentence{line, column, len(words), mode, limit})
		if len(words) > limit {
			r.add(rule, at, fmt.Sprintf("%d words exceed the %d-word %s limit.", len(words), limit, mode), "Split the sentence and preserve its conditions and meaning.")
		}
		count++
		start = end
	}
	for i := 0; i < len(counter); {
		c, size := utf8.DecodeRune(counter[i:])
		end := i + size
		next, _ := utf8.DecodeRune(counter[end:])
		if strings.ContainsRune(".!?。！？", c) && (end == len(counter) || c > 127 || unicode.IsSpace(next)) {
			inspect(end)
		}
		i = end
	}
	if start < len(counter) {
		inspect(len(counter))
	}
	if paragraph && mode == "descriptive" && count > 6 {
		r.add("STE-6.6", offset, fmt.Sprintf("%d English sentences exceed the six-sentence paragraph limit.", count), "Split the paragraph by topic.")
	}
}

func scanDocumentCI(content, mode string) (*ciReport, error) {
	if len(content) > MaxFileBytes || !utf8.ValidString(content) {
		return nil, fail(400, "正文必须是 UTF-8 文本，且不能超过 16 MiB")
	}
	_, body, err := parseMarkdown(content)
	if err != nil {
		return nil, err
	}
	if mode == "" {
		mode = "descriptive"
	}
	r := &ciReport{
		Status: "incomplete", ContentSHA256: digest([]byte(content)), Mode: mode,
		Findings: []ciFinding{}, Sentences: []ciSentence{}, ReviewIssues: []string{},
		RequiredChecks: ciCheckNames, SemanticReview: "pending",
		NextStep:    "Read get_writing_guide(topic=ci). Review and repair this draft in context. Resubmit complete content with ci_review bound to its final SHA-256. The server runs fixed checks again before saving.",
		Limits:      "Fixed checks cover Markdown structure and English STE sentence length, paragraph length, semicolons and contractions. Vocabulary, grammar, clarity and fidelity require agent review in both languages. No restricted STE dictionary is bundled. This is not STE certification.",
		lineOffsets: []int{0}, source: content,
	}
	for i, c := range []byte(content) {
		if c == '\n' {
			r.lineOffsets = append(r.lineOffsets, i+1)
		}
	}
	source := []byte(body)
	base := len(content) - len(body)
	fence, fenceOffset, position := "", 0, 0
	comment := false
	for _, line := range strings.SplitAfter(body, "\n") {
		trim := strings.TrimSpace(line)
		if fence == "" && (comment || strings.HasPrefix(trim, "<!--")) {
			comment = !strings.Contains(trim, "-->")
		} else if mark := fenceStart.FindStringSubmatch(line); mark != nil {
			if fence == "" {
				fence, fenceOffset = mark[1], position
			} else if mark[1][0] == fence[0] && len(mark[1]) >= len(fence) && strings.TrimSpace(mark[2]) == "" {
				fence = ""
			}
		}
		position += len(line)
	}
	if fence != "" {
		r.add("INPUT.MARKUP", base+fenceOffset, "Unclosed fenced code block hides document text.", "Close the code fence before submitting.")
	}
	root := goldmark.New(goldmark.WithExtensions(extension.GFM)).Parser().Parse(text.NewReader(source))
	_ = ast.Walk(root, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		if block, ok := n.(*ast.HTMLBlock); ok {
			start := block.Lines().At(0).Start
			value := strings.TrimSpace(string(block.Text(source)))
			if directive := ciDirective.FindStringSubmatch(value); directive != nil {
				mode = directive[1]
			} else if strings.HasPrefix(value, "<!--") && !strings.Contains(value, "-->") {
				r.add("INPUT.MARKUP", base+start, "Unclosed HTML comment hides document text.", "Close the comment before submitting.")
			} else if strings.HasPrefix(value, "<!-- ste:") {
				r.add("INPUT.DIRECTIVE", base+start, "Unknown STE directive.", "Use ste:mode procedural or ste:mode descriptive.")
			}
		}

		paragraph := n.Kind() == ast.KindParagraph || n.Kind() == ast.KindTextBlock
		if !paragraph && n.Kind() != extast.KindTableCell {
			return ast.WalkContinue, nil
		}
		lines := n.Lines()
		if lines.Len() == 0 {
			return ast.WalkContinue, nil
		}
		start, end := lines.At(0).Start, lines.At(lines.Len()-1).Stop
		view := ciInlineView(n, source, start, end)
		effective := mode
		label := strings.ToUpper(strings.TrimSpace(string(view)))
		if strings.HasPrefix(label, "NOTE:") || strings.HasPrefix(label, "NOTES:") {
			effective = "descriptive"
		} else if strings.HasPrefix(label, "WARNING:") || strings.HasPrefix(label, "CAUTION:") {
			effective = "procedural"
		}
		r.scanBlock(view, base+start, effective, paragraph)
		return ast.WalkSkipChildren, nil
	})
	return r, nil
}

func checkDocumentCI(content, mode string, review any) (*ciReport, error) {
	r, err := scanDocumentCI(content, mode)
	if err != nil {
		return nil, err
	}
	if review != nil {
		var submitted ciReview
		if err := json.Unmarshal(jsonBytes(review), &submitted); err != nil {
			return nil, fail(400, "CI 审查记录格式无效")
		}
		r.Review = &submitted
		r.SemanticReview = "completed"
		if submitted.ContentSHA256 != r.ContentSHA256 {
			r.ReviewIssues = append(r.ReviewIssues, "Review hash does not match the final content. Review the changed text and recompute content_sha256.")
		}
		if len(submitted.Checks) != len(ciCheckNames) {
			r.ReviewIssues = append(r.ReviewIssues, "Review must contain exactly the five required check groups.")
		}
		for _, name := range ciCheckNames {
			check := submitted.Checks[name]
			if strings.TrimSpace(check.Reason) == "" || check.Status != "pass" && check.Status != "not_applicable" {
				r.ReviewIssues = append(r.ReviewIssues, name+": supply a passing or inapplicable result with document-specific evidence.")
			}
			if check.Status == "fail" {
				r.Status = "failed"
			}
		}
		if len(r.ReviewIssues) > 0 {
			r.SemanticReview = "incomplete"
		}
	} else {
		r.ReviewIssues = append(r.ReviewIssues, "Contextual agent review is required before saving, even when the fixed checks pass.")
	}
	if len(r.Findings) > 0 {
		r.Status = "failed"
	} else if r.SemanticReview == "completed" && r.Status != "failed" {
		r.Status = "passed"
		r.NextStep = "Save, then read back the returned URI and version."
	}
	return r, nil
}
