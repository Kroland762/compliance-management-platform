#!/usr/bin/env bash
# Only disposable CI data. Never use the application's configured uploads or secrets.
set -euo pipefail
[[ "${DB_HOST:-}" == 127.0.0.1 && "${DB_NAME:-}" == compliance_ci ]] || {
  echo "Requires a local compliance_ci test database" >&2
  exit 1
}
cd "$(dirname "$0")"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export PGHOST="$DB_HOST" PGPORT="${DB_PORT:?}" PGUSER="${DB_USER:?}" PGPASSWORD="${DB_PASSWORD:?}"
export BACKUP_DIR="$tmp/archives" UPLOAD_DIR="$tmp/uploads" RESTORE_UPLOAD_DIR="$tmp/extracted"
export RESTORE_DB_NAME="ci_restore_$$"
export RESTORE_CONFIRM_DB="$RESTORE_DB_NAME"
unset BACKUP_ENCRYPTION_KEY_FILE
BACKUP_ENCRYPTION_KEY="$(openssl rand -hex 32)"
export BACKUP_ENCRYPTION_KEY
if ./backup.sh --apply; then echo 'Missing uploads accepted' >&2; exit 1; fi
mkdir -p "$UPLOAD_DIR/tenant_ci"
printf 'test evidence\n' > "$UPLOAD_DIR/tenant_ci/证据.txt"
./backup.sh --apply
archives=("$BACKUP_DIR"/*.tar.enc)
export BACKUP_FILE="${archives[0]}"
createdb "$RESTORE_DB_NAME"
trap 'dropdb "$RESTORE_DB_NAME"; rm -rf "$tmp"' EXIT
./restore.sh --apply
diff -r "$UPLOAD_DIR" "$RESTORE_UPLOAD_DIR"
for table in public.tenants public.schema_migrations tenant_ci.account_problems; do
  sql="SELECT count(*) FROM $table"
  source_count="$(psql -XAt -v ON_ERROR_STOP=1 -d "$DB_NAME" -c "$sql")"
  restored_count="$(psql -XAt -v ON_ERROR_STOP=1 -d "$RESTORE_DB_NAME" -c "$sql")"
  [[ "$source_count" == "$restored_count" ]]
done
if RESTORE_UPLOAD_DIR="$tmp/second" ./restore.sh --apply; then
  echo 'Occupied restore target accepted' >&2
  exit 1
fi
[[ ! -e "$tmp/second" ]]
echo 'Backup round trip passed'
