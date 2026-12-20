#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ ! -f .env && -f .env.example ]]; then
  cp .env.example .env
  echo "Wrote .env from .env.example"
fi

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

if [[ ! -d node_modules ]]; then
  npm ci
fi

npm run db:up
npm run db:migrate
npm run seed

echo "Local stack ready. DATABASE_URL=${DATABASE_URL:-postgresql://voltquote:voltquote@localhost:5432/voltquote}"
