#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

DATABASE_URL="${DATABASE_URL:-postgresql://voltquote:voltquote@localhost:5432/voltquote}"
MIGRATIONS_DIR="$ROOT/packages/schema/migrations"

psql_db() {
  if command -v psql >/dev/null 2>&1; then
    psql "$DATABASE_URL" -v ON_ERROR_STOP=1 "$@"
    return
  fi
  docker compose exec -T postgres psql -U voltquote -d voltquote -v ON_ERROR_STOP=1 "$@"
}

wait_for_db() {
  local attempts=30
  for ((i = 1; i <= attempts; i++)); do
    if command -v psql >/dev/null 2>&1 && psql "$DATABASE_URL" -c "SELECT 1" >/dev/null 2>&1; then
      return 0
    fi
    if docker compose exec -T postgres pg_isready -U voltquote -d voltquote >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  echo "Postgres is not ready at $DATABASE_URL" >&2
  exit 1
}

wait_for_db

psql_db -c "CREATE TABLE IF NOT EXISTS schema_migrations (filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());" >/dev/null

shopt -s nullglob
mapfile -t files < <(printf '%s\n' "$MIGRATIONS_DIR"/*.sql | sort)
if [[ ${#files[@]} -eq 0 ]]; then
  echo "No SQL migrations found in $MIGRATIONS_DIR" >&2
  exit 1
fi

for path in "${files[@]}"; do
  filename="$(basename "$path")"
  applied="$(psql_db -t -A -c "SELECT 1 FROM schema_migrations WHERE filename = '$filename'")"
  if [[ "$applied" == "1" ]]; then
    echo "skip $filename"
    continue
  fi
  echo "apply $filename"
  psql_db -f - < "$path"
  psql_db -c "INSERT INTO schema_migrations (filename) VALUES ('$filename');" >/dev/null
done

echo "Migrations applied."
