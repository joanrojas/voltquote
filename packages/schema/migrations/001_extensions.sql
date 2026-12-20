-- VoltQuote MX — extensions required for hybrid matching (BM25/FTS + trigram + vectors)
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS vector;
