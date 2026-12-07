package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSanitizeDownloadNames(t *testing.T) {
	if got := sanitizeFilename("vídeo.mp4"); got != "vídeo.mp4" {
		t.Fatalf("got %q", got)
	}
	if got := sanitizeFilename("a/b\\c:d.mp4"); got != "c_d.mp4" {
		t.Fatalf("got %q", got)
	}
	if got := sanitizeFilename("  . . "); got != "download" {
		t.Fatalf("got %q", got)
	}
	if got := sanitizeFilename(""); got != "download" {
		t.Fatalf("got %q", got)
	}
}

func TestMimeGuessAndIsVideo(t *testing.T) {
	if guessMime("clip.mp4") != "video/mp4" {
		t.Fatal("mp4")
	}
	if guessMime("anim.WEBM") != "video/webm" {
		t.Fatal("webm")
	}
	if guessMime("foto.png") != "image/png" {
		t.Fatal("png")
	}
	if guessMime("doc.pdf") != "application/octet-stream" {
		t.Fatal("pdf")
	}
	if !isVideo("video/mp4") || !isVideo("video/webm; codecs=vp9") {
		t.Fatal("isVideo true")
	}
	if isVideo("image/png") || isVideo("application/octet-stream") {
		t.Fatal("isVideo false")
	}
}

func TestRestorePrunesExpiredAndPartial(t *testing.T) {
	root := filepath.Join(os.TempDir(), "arty-test-restore-"+strings.ReplaceAll(time.Now().Format("150405.000000000"), ".", ""))
	_ = os.RemoveAll(root)
	defer os.RemoveAll(root)
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	b := &Backend{root: root, entries: map[string]Entry{}}
	st, err := b.stage("foto.png", "WA", "image/png")
	if err != nil {
		t.Fatal(err)
	}
	dir, _ := st["dir"].(string)
	p, _ := st["path"].(string)
	if err := os.WriteFile(p, []byte("photo"), 0o644); err != nil {
		t.Fatal(err)
	}
	b2 := &Backend{root: root, entries: map[string]Entry{}}
	done, err := b2.complete(dir, "foto.png", "WA", "image/png")
	if err != nil {
		t.Fatal(err)
	}
	if done.Filename != "foto.png" {
		t.Fatalf("filename %q", done.Filename)
	}
	// partial dir without metadata
	if err := os.MkdirAll(filepath.Join(root, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "file"), 0o755); err != nil {
		t.Fatal(err)
	}
	live := restore(root)
	if _, ok := live[dir]; !ok {
		t.Fatal("recent entry missing")
	}
	if len(live) != 1 {
		t.Fatalf("len=%d", len(live))
	}
}

func TestSaveCopyUniqueThenOverwrite(t *testing.T) {
	root := filepath.Join(os.TempDir(), "arty-test-save-"+strings.ReplaceAll(time.Now().Format("150405.000000000"), ".", ""))
	_ = os.RemoveAll(root)
	defer os.RemoveAll(root)
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	b := &Backend{root: root, entries: map[string]Entry{}}
	st, err := b.stage("rel.mp4", "WA", "video/mp4")
	if err != nil {
		t.Fatal(err)
	}
	dir, _ := st["dir"].(string)
	p, _ := st["path"].(string)
	if err := os.WriteFile(p, []byte("bytes"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := b.complete(dir, "rel.mp4", "WA", "video/mp4"); err != nil {
		t.Fatal(err)
	}
	destDir := filepath.Join(root, "out")
	t1, err := b.save(dir, filepath.Join(destDir, "rel.mp4"), false)
	if err != nil {
		t.Fatal(err)
	}
	// explicit target without overwrite must refuse (mirrors always-ask flow)
	if _, err := b.save(dir, filepath.Join(destDir, "rel.mp4"), false); err == nil {
		t.Fatal("expected already-exists error")
	}
	// overwrite replaces in place
	t3, err := b.save(dir, filepath.Join(destDir, "rel.mp4"), true)
	if err != nil {
		t.Fatal(err)
	}
	if t3 != t1 {
		t.Fatalf("overwrite path changed: %q vs %q", t3, t1)
	}
	// empty target auto-uniquifies (mirrors direct-save flow)
	t.Setenv("ARTYPLEXER_DOWNLOAD_DIR", destDir)
	u1, err := b.save(dir, "", false)
	if err != nil {
		t.Fatal(err)
	}
	u2, err := b.save(dir, "", false)
	if err != nil {
		t.Fatal(err)
	}
	if u1 == u2 {
		t.Fatal("expected unique paths")
	}
	if !strings.HasSuffix(u1, "rel (1).mp4") {
		t.Fatalf("u1=%s", u1)
	}
	if !strings.HasSuffix(u2, "rel (2).mp4") {
		t.Fatalf("u2=%s", u2)
	}
}
