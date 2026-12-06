package httpapi

import (
	"testing"

	"github.com/MichaelKinsy/PiG/ai"
)

func TestAssistantEntryViewPreservesThinking(t *testing.T) {
	message := ai.AssistantMessage{
		Content: []ai.AssistantContentBlock{
			ai.ThinkingContent{Thinking: "step one "},
			ai.TextContent{Text: "the answer"},
			ai.ThinkingContent{Thinking: "step two"},
		},
	}
	view := assistantEntryView(7, message)
	if view.ID != 7 || view.Kind != "assistant" {
		t.Fatalf("unexpected identity: %+v", view)
	}
	if view.Text != "the answer" {
		t.Fatalf("text = %q", view.Text)
	}
	if view.Thinking != "step one step two" {
		t.Fatalf("thinking = %q", view.Thinking)
	}
}

func TestAssistantEntryViewSkipsRedactedThinking(t *testing.T) {
	message := ai.AssistantMessage{
		Content: []ai.AssistantContentBlock{
			ai.ThinkingContent{Thinking: "secret", Redacted: true},
			ai.TextContent{Text: "visible"},
		},
	}
	view := assistantEntryView(1, message)
	if view.Thinking != "" {
		t.Fatalf("redacted thinking must be dropped, got %q", view.Thinking)
	}
	if view.Text != "visible" {
		t.Fatalf("text = %q", view.Text)
	}
}

func TestAssistantEntryViewNoThinkingOmitsField(t *testing.T) {
	message := ai.AssistantMessage{Content: []ai.AssistantContentBlock{ai.TextContent{Text: "hi"}}}
	view := assistantEntryView(2, message)
	if view.Thinking != "" {
		t.Fatalf("thinking should be empty, got %q", view.Thinking)
	}
}
