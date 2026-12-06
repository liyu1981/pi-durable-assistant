package httpapi

import (
	"testing"

	"github.com/MichaelKinsy/PiG/ai"
	"github.com/MichaelKinsy/PiG/chord/delta"
)

func TestAssistantEntryViewReportsOutputTokens(t *testing.T) {
	message := ai.AssistantMessage{
		Content: []ai.AssistantContentBlock{ai.TextContent{Text: "hi"}},
		Usage:   ai.Usage{Input: 100, Output: 42, TotalTokens: 142},
	}
	view := assistantEntryView(3, message)
	if view.OutputTokens != 42 {
		t.Fatalf("output tokens = %d, want 42", view.OutputTokens)
	}
}

func TestAggregateModelUsageSumsBuckets(t *testing.T) {
	usage := delta.JsonObjectOf(
		"models", delta.JsonObjectOf(
			"demo/a", delta.JsonObjectOf("input", 100.0, "output", 40.0),
			"demo/b", delta.JsonObjectOf("input", 50.0, "output", 10.0),
		),
		"tools", delta.JsonObjectOf(),
	)
	got := aggregateModelUsage(usage)
	if got["input"] != 150 || got["output"] != 50 || got["total"] != 200 {
		t.Fatalf("aggregate = %v", got)
	}
}

func TestAggregateModelUsageEmpty(t *testing.T) {
	got := aggregateModelUsage(delta.JsonObjectOf())
	if got["input"] != 0 || got["output"] != 0 || got["total"] != 0 {
		t.Fatalf("empty aggregate = %v", got)
	}
}
