package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"testing"

	"github.com/liyu1981/pi-durable-assistant/internal/docs"
	"github.com/liyu1981/pi-durable-assistant/internal/runtime"
)

// The first message seeds the conversation title from its text while the title
// is still the "New conversation" placeholder.
func TestFirstMessageSeedsTitle(t *testing.T) {
	client := newTestServer(t)
	id := client.createConversation()

	status, _ := client.do("POST", fmt.Sprintf("/api/conversations/%d/messages", id), map[string]any{
		"text":      "Seed probe message here",
		"requestId": "seed-1",
	})
	if status != http.StatusAccepted {
		t.Fatalf("message: %d", status)
	}

	index, err := runtime.Snapshot[docs.IndexDoc](context.Background(), client.rt, docs.Index)
	if err != nil || index == nil {
		t.Fatalf("index snapshot: %v", err)
	}
	for _, item := range index.Items {
		if item.ID != id {
			continue
		}
		if item.Title != "Seed probe message h" { // seeded from the first 20 runes
			t.Fatalf("title = %q, want the truncated first message text", item.Title)
		}
		if item.TitleSource != "auto" {
			t.Fatalf("titleSource = %q, want auto", item.TitleSource)
		}
		return
	}
	t.Fatal("conversation missing from the index")
}

// A seeded title is replaced by a user rename, and a user title survives later
// messages (it is never overwritten automatically).
func TestUserTitleSurvivesLaterMessages(t *testing.T) {
	client := newTestServer(t)
	id := client.createConversation()

	for i, text := range []string{"first message", "second message"} {
		status, _ := client.do("POST", fmt.Sprintf("/api/conversations/%d/messages", id), map[string]any{
			"text":      text,
			"requestId": fmt.Sprintf("msg-%d", i),
		})
		if status != http.StatusAccepted {
			t.Fatalf("message %d: %d", i, status)
		}
	}
	status, body := client.do("PUT", fmt.Sprintf("/api/conversations/%d/title", id), map[string]any{
		"title": "My title",
	})
	if status != http.StatusOK || body["title"] != "My title" {
		t.Fatalf("rename: %d %v", status, body)
	}

	index, err := runtime.Snapshot[docs.IndexDoc](context.Background(), client.rt, docs.Index)
	if err != nil || index == nil {
		t.Fatalf("index snapshot: %v", err)
	}
	for _, item := range index.Items {
		if item.ID == id {
			if item.Title != "My title" || item.TitleSource != "user" {
				t.Fatalf("after rename: title=%q source=%q", item.Title, item.TitleSource)
			}
			return
		}
	}
	t.Fatal("conversation missing from the index")
}