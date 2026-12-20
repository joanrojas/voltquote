package spool

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

const DefaultMaxBytes int64 = 500 * 1024 * 1024

type Queue struct {
	dir      string
	maxBytes int64
	mu       sync.Mutex
}

func Open(dir string, maxBytes int64) (*Queue, error) {
	if maxBytes <= 0 {
		maxBytes = DefaultMaxBytes
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	return &Queue{dir: dir, maxBytes: maxBytes}, nil
}

func (q *Queue) Enqueue(name string, payload []byte) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	if err := q.evictIfNeeded(int64(len(payload))); err != nil {
		return err
	}
	tmp := filepath.Join(q.dir, name+".tmp")
	final := filepath.Join(q.dir, name+".chunk")
	if err := os.WriteFile(tmp, payload, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, final)
}

func (q *Queue) List() ([]string, error) {
	entries, err := os.ReadDir(q.dir)
	if err != nil {
		return nil, err
	}
	var names []string
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".chunk") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	return names, nil
}

func (q *Queue) Read(name string) ([]byte, error) {
	return os.ReadFile(filepath.Join(q.dir, name))
}

func (q *Queue) Remove(name string) error {
	return os.Remove(filepath.Join(q.dir, name))
}

func (q *Queue) Depth() (int, error) {
	names, err := q.List()
	return len(names), err
}

func (q *Queue) evictIfNeeded(incoming int64) error {
	for {
		size, files, err := q.diskUsage()
		if err != nil {
			return err
		}
		if size+incoming <= q.maxBytes {
			return nil
		}
		if len(files) == 0 {
			return fmt.Errorf("spool full and empty")
		}
		// Evict oldest stale stock chunks first, then oldest remaining.
		victim := files[0]
		for _, f := range files {
			if strings.Contains(f, "STOCK") {
				victim = f
				break
			}
		}
		if err := os.Remove(filepath.Join(q.dir, victim)); err != nil {
			return err
		}
	}
}

func (q *Queue) diskUsage() (int64, []string, error) {
	names, err := q.List()
	if err != nil {
		return 0, nil, err
	}
	var size int64
	for _, name := range names {
		info, err := os.Stat(filepath.Join(q.dir, name))
		if err != nil {
			return 0, nil, err
		}
		size += info.Size()
	}
	return size, names, nil
}
