// artyplexer-media: Artyplexer media backend (temp store with 7-day retention).
//
// Speaks newline-delimited JSON on stdin/stdout:
//
//	{"id":1,"op":"stage","filename":"..","service":"..","mime":"..","ext_hint":".mp4"}
//	{"id":2,"op":"complete","dir":"<uuid32>","filename":".."}
//	{"id":3,"op":"list"}
//	{"id":4,"op":"open","dir":"<uuid32>"}
//	{"id":5,"op":"save","dir":"<uuid32>","target":"/path/optional"}
//	{"id":6,"op":"prune"}
//	{"id":7,"op":"shutdown"}
//
// Responses echo the request id: {"id":1,"ok":true,...} or {"id":1,"ok":false,"error":"..."}.
//
// Go port of the former rust-helper: identical protocol, store layout, and
// retention semantics so existing media-downloads directories keep working.
package main

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"
)

const retentionSecs int64 = 7 * 24 * 3600

// Request mirrors the Electron sidecar protocol. Unknown fields are ignored.
type Request struct {
	ID        uint64 `json:"id"`
	Op        string `json:"op"`
	Filename  string `json:"filename"`
	Service   string `json:"service"`
	Mime      string `json:"mime"`
	ExtHint   string `json:"ext_hint"`
	Dir       string `json:"dir"`
	Target    string `json:"target"`
	Overwrite bool   `json:"overwrite"`
}

// Entry is the serializable form of a completed download.
type Entry struct {
	Directory   string `json:"directory"`
	Filename    string `json:"filename"`
	ServiceName string `json:"service_name"`
	CompletedAt int64  `json:"completed_at"`
	ExpiresAt   int64  `json:"expires_at"`
	MimeType    string `json:"mime_type"`
	IsVideo     bool   `json:"is_video"`
	Size        uint64 `json:"size"`
}

func nowSecs() int64 {
	// Unix seconds; matches the Rust SystemTime-based implementation.
	return int64(uint64Now())
}

func uint64Now() int64 {
	// Split out for testability; returns time.Now().Unix().
	return wallNow()
}

func wallNow() int64 { return time.Now().Unix() }

func dataDir() string {
	if d := os.Getenv("ARTYPLEXER_DATA_DIR"); d != "" {
		return d
	}
	base := os.Getenv("XDG_DATA_HOME")
	if base == "" {
		home, err := os.UserHomeDir()
		if err != nil || home == "" {
			home = os.Getenv("HOME")
			if home == "" {
				home = "."
			}
		}
		base = filepath.Join(home, ".local", "share")
	}
	return filepath.Join(base, "artyplexer", "data")
}

func storeRoot() string {
	return filepath.Join(dataDir(), "media-downloads")
}

func sanitizeFilename(name string) string {
	// Take the final path segment on either separator, like Rust's
	// rsplit(['/', '\\']).
	base := name
	if i := strings.LastIndexAny(base, "/\\"); i >= 0 {
		base = base[i+1:]
	}
	var b strings.Builder
	for _, r := range base {
		switch {
		case r == '<' || r == '>' || r == ':' || r == '"' || r == '|' || r == '?' || r == '*':
			b.WriteRune('_')
		case r <= 0x1f:
			b.WriteRune('_')
		default:
			b.WriteRune(r)
		}
	}
	clean := strings.Trim(b.String(), " .")
	if clean == "" {
		return "download"
	}
	return clean
}

func guessMime(filename string) string {
	ext := strings.ToLower(strings.TrimPrefix(filepath.Ext(filename), "."))
	switch ext {
	case "mp4", "m4v", "mov":
		return "video/mp4"
	case "webm":
		return "video/webm"
	case "ogv", "ogg":
		return "video/ogg"
	case "mkv":
		return "video/x-matroska"
	case "png":
		return "image/png"
	case "jpg", "jpeg":
		return "image/jpeg"
	case "gif":
		return "image/gif"
	case "webp":
		return "image/webp"
	default:
		return "application/octet-stream"
	}
}

func isVideo(mime string) bool {
	base := strings.TrimSpace(strings.SplitN(mime, ";", 2)[0])
	return strings.HasPrefix(strings.ToLower(base), "video/")
}

func newID() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("cannot generate download ID: %w", err)
	}
	return hex.EncodeToString(b[:]), nil
}

func isHex32(s string) bool {
	if len(s) != 32 {
		return false
	}
	for _, c := range s {
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return false
		}
	}
	return true
}

func entryFromDir(dir string) (*Entry, bool) {
	metaRaw, err := os.ReadFile(filepath.Join(dir, "download.json"))
	if err != nil {
		return nil, false
	}
	var meta map[string]string
	if err := json.Unmarshal(metaRaw, &meta); err != nil {
		return nil, false
	}
	filename, ok := meta["filename"]
	if !ok || sanitizeFilename(filename) != filename {
		return nil, false
	}
	completedStr, ok := meta["completed_at"]
	if !ok {
		return nil, false
	}
	completedAt, err := strconv.ParseInt(strings.TrimSpace(completedStr), 10, 64)
	if err != nil {
		return nil, false
	}
	if completedAt+retentionSecs <= nowSecs() {
		return nil, false
	}
	st, err := os.Stat(filepath.Join(dir, "file", filename))
	if err != nil || !st.Mode().IsRegular() {
		return nil, false
	}
	mime := meta["mime"]
	return &Entry{
		Directory:   filepath.Base(dir),
		Filename:    filename,
		ServiceName: meta["service_name"],
		CompletedAt: completedAt,
		ExpiresAt:   completedAt + retentionSecs,
		MimeType:    mime,
		IsVideo:     isVideo(mime),
		Size:        uint64(st.Size()),
	}, true
}

// restore returns live entries, deleting expired/partial ones.
func restore(root string) map[string]Entry {
	out := map[string]Entry{}
	rd, err := os.ReadDir(root)
	if err != nil {
		return out
	}
	for _, ent := range rd {
		name := ent.Name()
		if !ent.IsDir() || !isHex32(name) {
			continue
		}
		dir := filepath.Join(root, name)
		if e, ok := entryFromDir(dir); ok {
			out[name] = *e
		} else {
			_ = os.RemoveAll(dir)
		}
	}
	return out
}

func targetExists(p string) bool {
	_, statErr := os.Stat(p)
	_, lstatErr := os.Lstat(p)
	return statErr == nil || lstatErr == nil
}

func uniqueTarget(target string) string {
	if _, err := os.Stat(target); err != nil {
		if _, err2 := os.Lstat(target); err2 != nil {
			return target
		}
	}
	parent := filepath.Dir(target)
	base := filepath.Base(target)
	ext := filepath.Ext(base)
	stem := strings.TrimSuffix(base, ext)
	if stem == "" || stem == "." {
		stem = "file"
	}
	for i := 1; ; i++ {
		var cand string
		if ext == "" {
			cand = filepath.Join(parent, fmt.Sprintf("%s (%d)", stem, i))
		} else {
			cand = filepath.Join(parent, fmt.Sprintf("%s (%d)%s", stem, i, ext))
		}
		if _, err := os.Lstat(cand); err != nil {
			return cand
		}
	}
}

func openNative(path string) error {
	var prog string
	var args []string
	switch runtime.GOOS {
	case "windows":
		prog = "rundll32"
		args = []string{"url.dll,FileProtocolHandler", path}
	case "darwin":
		prog = "open"
		args = []string{path}
	default:
		prog = "xdg-open"
		args = []string{path}
	}
	cmd := exec.Command(prog, args...)
	cmd.Stdin = nil
	cmd.Stdout = nil
	cmd.Stderr = nil
	return cmd.Start()
}

func defaultDownloadDir() string {
	if d := os.Getenv("XDG_DOWNLOAD_DIR"); d != "" {
		return d
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		home = os.Getenv("HOME")
		if home == "" {
			home = "."
		}
	}
	return filepath.Join(home, "Downloads")
}

// Backend owns the temp media store.
type Backend struct {
	root    string
	entries map[string]Entry
}

func newBackend() *Backend {
	root := storeRoot()
	_ = os.MkdirAll(root, 0o755)
	return &Backend{root: root, entries: restore(root)}
}

func (b *Backend) stage(filename, service, mime string) (map[string]any, error) {
	name := sanitizeFilename(filename)
	if name == "download" {
		if strings.HasPrefix(mime, "image/") {
			name = "download.png"
		} else {
			name = "download.mp4"
		}
	}
	id, err := newID()
	if err != nil {
		return nil, err
	}
	dir := filepath.Join(b.root, id)
	if err := os.MkdirAll(filepath.Join(dir, "file"), 0o755); err != nil {
		return nil, err
	}
	return map[string]any{
		"dir":  id,
		"path": filepath.Join(dir, "file", name),
	}, nil
}

func (b *Backend) complete(dir, filename, service, mime string) (*Entry, error) {
	name := sanitizeFilename(filename)
	d := filepath.Join(b.root, dir)
	st, err := os.Stat(d)
	if err != nil || !st.IsDir() {
		return nil, fmt.Errorf("unknown staging dir")
	}
	// Chromium may have saved under a different name; find the single file.
	rd, err := os.ReadDir(filepath.Join(d, "file"))
	if err != nil {
		return nil, err
	}
	actual := ""
	for _, ent := range rd {
		if ent.IsDir() {
			continue
		}
		info, err := ent.Info()
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		actual = ent.Name()
		break
	}
	if actual == "" {
		return nil, fmt.Errorf("empty download")
	}
	if mime == "" || mime == "application/octet-stream" {
		mime = guessMime(actual)
	}
	from := filepath.Join(d, "file", actual)
	to := filepath.Join(d, "file", name)
	if actual != name {
		if err := os.Rename(from, to); err != nil {
			return nil, err
		}
	}
	meta := map[string]string{
		"filename":     name,
		"service_name": service,
		"completed_at": strconv.FormatInt(nowSecs(), 10),
		"mime":         mime,
	}
	raw, err := json.Marshal(meta)
	if err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(d, "download.json"), raw, 0o644); err != nil {
		return nil, err
	}
	e, ok := entryFromDir(d)
	if !ok {
		return nil, fmt.Errorf("complete failed")
	}
	b.entries[dir] = *e
	return e, nil
}

func (b *Backend) list() []Entry {
	v := make([]Entry, 0, len(b.entries))
	for _, e := range b.entries {
		v = append(v, e)
	}
	sort.Slice(v, func(i, j int) bool { return v[i].CompletedAt > v[j].CompletedAt })
	return v
}

func (b *Backend) save(dir, target string, overwrite bool) (string, error) {
	e, ok := b.entries[dir]
	if !ok {
		return "", fmt.Errorf("expired")
	}
	src := filepath.Join(b.root, dir, "file", e.Filename)
	var dst string
	if target == "" {
		base := os.Getenv("ARTYPLEXER_DOWNLOAD_DIR")
		if base == "" {
			base = defaultDownloadDir()
		}
		dst = uniqueTarget(filepath.Join(base, e.Filename))
	} else {
		t := target
		if targetExists(t) {
			if !overwrite {
				return "", fmt.Errorf("already exists: %s", target)
			}
			if st, err := os.Stat(t); err == nil && st.IsDir() {
				return "", fmt.Errorf("is a directory: %s", target)
			}
			if err := os.Remove(t); err != nil {
				return "", err
			}
		}
		if parent := filepath.Dir(t); parent != "" {
			if err := os.MkdirAll(parent, 0o755); err != nil {
				return "", err
			}
		}
		dst = t
	}
	// Prefer hardlink, fall back to copy.
	if err := os.Link(src, dst); err != nil {
		if err := copyFile(src, dst); err != nil {
			return "", err
		}
	}
	return dst, nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	defer out.Close()
	_, err = io.Copy(out, in)
	return err
}

func writeJSON(w *bufio.Writer, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	_, err = w.Write(raw)
	if err != nil {
		return err
	}
	return w.Flush()
}

func main() {
	backend := newBackend()
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 1024*1024), 16*1024*1024)
	out := bufio.NewWriter(os.Stdout)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var req Request
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			_ = writeJSON(out, map[string]any{"id": 0, "ok": false, "error": fmt.Sprintf("bad request: %v", err)})
			continue
		}
		if req.Op == "shutdown" {
			_ = writeJSON(out, map[string]any{"id": req.ID, "ok": true})
			break
		}
		var resp map[string]any
		switch req.Op {
		case "stage":
			m, err := backend.stage(req.Filename, req.Service, req.Mime)
			if err != nil {
				resp = map[string]any{"id": req.ID, "ok": false, "error": err.Error()}
			} else {
				m["id"] = req.ID
				m["ok"] = true
				resp = m
			}
		case "complete":
			e, err := backend.complete(req.Dir, req.Filename, req.Service, req.Mime)
			if err != nil {
				resp = map[string]any{"id": req.ID, "ok": false, "error": err.Error()}
			} else {
				resp = map[string]any{"id": req.ID, "ok": true, "entry": e}
			}
		case "list":
			resp = map[string]any{"id": req.ID, "ok": true, "entries": backend.list()}
		case "open":
			e, ok := backend.entries[req.Dir]
			if !ok {
				resp = map[string]any{"id": req.ID, "ok": false, "error": "expired"}
			} else if err := openNative(filepath.Join(backend.root, req.Dir, "file", e.Filename)); err != nil {
				resp = map[string]any{"id": req.ID, "ok": false, "error": err.Error()}
			} else {
				resp = map[string]any{"id": req.ID, "ok": true}
			}
		case "save":
			p, err := backend.save(req.Dir, req.Target, req.Overwrite)
			if err != nil {
				resp = map[string]any{"id": req.ID, "ok": false, "error": err.Error()}
			} else {
				resp = map[string]any{"id": req.ID, "ok": true, "path": p}
			}
		case "prune":
			backend.entries = restore(backend.root)
			resp = map[string]any{"id": req.ID, "ok": true, "entries": backend.list()}
		default:
			resp = map[string]any{"id": req.ID, "ok": false, "error": fmt.Sprintf("unknown op: %s", req.Op)}
		}
		if err := writeJSON(out, resp); err != nil {
			break
		}
	}
}
