package state

import (
	"fmt"
	"time"

	bolt "go.etcd.io/bbolt"
)

var bucket = []byte("hashes")

type Store struct {
	db *bolt.DB
}

func Open(path string) (*Store, error) {
	db, err := bolt.Open(path, 0o600, &bolt.Options{Timeout: 2 * time.Second})
	if err != nil {
		return nil, err
	}
	err = db.Update(func(tx *bolt.Tx) error {
		_, err := tx.CreateBucketIfNotExists(bucket)
		return err
	})
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	return &Store{db: db}, nil
}

func (s *Store) Close() error { return s.db.Close() }

func key(entityType, pk string) []byte {
	return []byte(entityType + ":" + pk)
}

func (s *Store) Get(entityType, pk string) (string, error) {
	var out string
	err := s.db.View(func(tx *bolt.Tx) error {
		v := tx.Bucket(bucket).Get(key(entityType, pk))
		if v != nil {
			out = string(v)
		}
		return nil
	})
	return out, err
}

func (s *Store) Put(entityType, pk, hash string) error {
	return s.db.Update(func(tx *bolt.Tx) error {
		return tx.Bucket(bucket).Put(key(entityType, pk), []byte(hash))
	})
}

func (s *Store) Changed(entityType, pk, hash string) (bool, error) {
	prev, err := s.Get(entityType, pk)
	if err != nil {
		return false, err
	}
	return prev != hash, nil
}

func PathDefault() string {
	return fmt.Sprintf("state.db")
}
