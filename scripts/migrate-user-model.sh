#!/usr/bin/env bash
# Migration script: Create user-model.json for all existing users who don't have one.
# Run once after deploying the user-model upgrade.
#
# Usage: bash scripts/migrate-user-model.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(dirname "$SCRIPT_DIR")"
TEMPLATE="$REPO_DIR/groups/_template/user-model.json"
USERS_DIR="$REPO_DIR/gateway/data/users"

if [ ! -f "$TEMPLATE" ]; then
  echo "ERROR: Template not found at $TEMPLATE"
  exit 1
fi

if [ ! -d "$USERS_DIR" ]; then
  echo "No users directory at $USERS_DIR — nothing to migrate."
  exit 0
fi

migrated=0
skipped=0

for user_dir in "$USERS_DIR"/*/; do
  [ -d "$user_dir" ] || continue
  group_dir="${user_dir}group"
  target="${group_dir}/user-model.json"

  if [ -f "$target" ]; then
    skipped=$((skipped + 1))
    continue
  fi

  # Ensure group dir exists
  mkdir -p "$group_dir"
  cp "$TEMPLATE" "$target"
  migrated=$((migrated + 1))
  user_id=$(basename "$user_dir")
  echo "Created user-model.json for ${user_id:0:8}..."
done

echo "Migration complete: $migrated created, $skipped already had user-model.json"
