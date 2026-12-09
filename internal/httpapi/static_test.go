package httpapi

import (
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	webassets "github.com/liyu1981/pi-durable-assistant/web"
)

// Deep SPA links such as /c/773 must serve the HTML shell, not the shell bytes
// labelled application/octet-stream (which makes browsers download "773").
func TestStaticSPAFallbackServesHTML(t *testing.T) {
	assets := fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte("<!doctype html><div id=root></div>")},
	}
	server := &Server{Assets: assets}

	recorder := httptest.NewRecorder()
	server.serveStatic(recorder, httptest.NewRequest("GET", "/c/773", nil))
	response := recorder.Result()
	body, _ := io.ReadAll(response.Body)

	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.StatusCode)
	}
	if got := response.Header.Get("content-type"); !strings.HasPrefix(got, "text/html") {
		t.Fatalf("content-type = %q, want text/html", got)
	}
	if !strings.Contains(string(body), "<!doctype html>") {
		t.Fatalf("body = %q, want the HTML shell", body)
	}
}

// Unknown files with an extension must still 404, not fall back to the shell.
func TestStaticMissingFileStill404s(t *testing.T) {
	assets := fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte("shell")},
	}
	server := &Server{Assets: assets}

	recorder := httptest.NewRecorder()
	server.serveStatic(recorder, httptest.NewRequest("GET", "/missing.js", nil))
	if recorder.Result().StatusCode != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", recorder.Result().StatusCode)
	}
}

// The embedded dist tree must satisfy the same fallback contract.
func TestStaticFallbackOnRealAssets(t *testing.T) {
	assets, err := fs.Sub(webassets.Dist, "dist")
	if err != nil {
		t.Skipf("no embedded assets: %v", err)
	}
	server := &Server{Assets: assets}
	recorder := httptest.NewRecorder()
	server.serveStatic(recorder, httptest.NewRequest("GET", "/c/1", nil))
	if got := recorder.Result().Header.Get("content-type"); !strings.HasPrefix(got, "text/html") {
		t.Fatalf("content-type = %q, want text/html", got)
	}
}