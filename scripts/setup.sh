#!/bin/bash
set -euo pipefail
cd "$(dirname -- "$0")/.."

# Bible Notes App - Development Setup Script
# Run this once after cloning the repository

echo "🛠️  Bible Notes App - Development Setup"
echo "========================================"

# Check for required tools
command -v node >/dev/null 2>&1 || { echo "❌ Node.js is required. Install v24+ from https://nodejs.org"; exit 1; }
command -v pnpm >/dev/null 2>&1 || { echo "❌ pnpm is required. Install with: npm install -g pnpm"; exit 1; }

NODE_VERSION=$(node -v | cut -d'v' -f2 | cut -d'.' -f1)
if [ "$NODE_VERSION" -lt 24 ]; then
  echo "⚠️  Node.js v24+ is recommended (current: $(node -v))"
fi

echo ""
echo "📦 Installing dependencies..."
pnpm install

echo ""
echo "🏗️  Building shared packages..."
pnpm --filter @bible-notes/shared build
pnpm --filter @bible-notes/pocketbase-client build

echo ""
echo "🗄️  Setting up PocketBase..."
PB_DIR="server"
PB_VERSION=$("$PB_DIR/download-pocketbase.sh" --version)
PB_LISTEN="127.0.0.1:8090"

if [[ -x "$PB_DIR/pocketbase" ]] &&
   [[ "$("$PB_DIR/pocketbase" --version)" == *"version $PB_VERSION" ]]; then
  echo "  ✅ PocketBase $PB_VERSION already installed"
elif [[ -f "$PB_DIR/pb_data/data.db" ]]; then
  echo "  ❌ Existing PocketBase data needs a backup and upgrade rehearsal first." >&2
  echo "     See docs/pocketbase-upgrade-0.43.md, then re-run setup." >&2
  exit 1
else
  echo "  Downloading and verifying PocketBase $PB_VERSION..."
  "$PB_DIR/download-pocketbase.sh" "$PB_DIR"
fi

echo ""
echo "🚀 Starting PocketBase..."
if curl --fail --silent --max-time 2 "http://$PB_LISTEN/api/health" >/dev/null; then
  echo "  ❌ PocketBase is already listening on $PB_LISTEN. Stop only your local development instance before running setup." >&2
  exit 1
fi
"$PB_DIR/pocketbase" serve --http="$PB_LISTEN" --dir="$PB_DIR/pb_data" \
  --hooksDir="$PB_DIR/hooks" --migrationsDir="$PB_DIR/pb_migrations" \
  --publicDir="$PB_DIR/pb_public" >"$PB_DIR/pocketbase.log" 2>&1 &
PB_PID=$!
for _ in $(seq 1 20); do
  if ! kill -0 "$PB_PID" 2>/dev/null; then break; fi
  if curl --fail --silent --max-time 2 "http://$PB_LISTEN/api/health" >/dev/null; then
    echo "  ✅ PocketBase running on http://$PB_LISTEN (PID: $PB_PID)"
    break
  fi
  sleep 1
done
if ! kill -0 "$PB_PID" 2>/dev/null ||
   ! curl --fail --silent --max-time 2 "http://$PB_LISTEN/api/health" >/dev/null; then
  kill "$PB_PID" 2>/dev/null || true
  echo "  ❌ PocketBase failed to start. Check $PB_DIR/pocketbase.log." >&2
  exit 1
fi

echo ""
echo "📝 Creating .env file if it doesn't exist..."
if [ ! -f ".env" ]; then
  cp .env.example .env
  echo "  ✅ .env created from .env.example"
  echo "  ⚠️  Update .env with your PocketBase admin credentials"
else
  echo "  ✅ .env already exists"
fi

echo ""
echo "✅ Setup complete!"
echo ""
echo "Next steps:"
echo "  1. Open http://localhost:8090/_/ to create your PocketBase admin account"
echo "  2. The migration will auto-run when PocketBase starts"
echo "  3. Start the web app: pnpm --filter @bible-notes/web dev"
echo "  4. Open http://localhost:3000"
echo ""
echo "To stop PocketBase: kill $PB_PID"
