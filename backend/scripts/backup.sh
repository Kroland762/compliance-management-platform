#!/usr/bin/env bash
set -euo pipefail
umask 077
export COPYFILE_DISABLE=1

apply=false
if [[ "${1:-}" == "--apply" ]]; then apply=true; fi

backup_root="${BACKUP_DIR:-./backups}"
# npm starts the local API in backend/. Compose supplies an absolute mount.
backend_dir="$(cd "$(dirname "$0")/.." && pwd)"
upload_root="${UPLOAD_DIR:-uploads}"
[[ "$upload_root" == /* ]] || upload_root="$backend_dir/$upload_root"
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
output_file="${backup_root%/}/compliance-${timestamp}.tar.enc"
encryption_key="${BACKUP_ENCRYPTION_KEY:-}"
if [[ -z "$encryption_key" && -n "${BACKUP_ENCRYPTION_KEY_FILE:-}" ]]; then
  encryption_key="$(<"$BACKUP_ENCRYPTION_KEY_FILE")"
fi
export PGPASSWORD="${DB_PASSWORD:-${PGPASSWORD:-}}"

if [[ -z "${DB_NAME:-}" || -z "${DB_USER:-}" ]]; then
  echo "DB_NAME and DB_USER are required" >&2
  exit 1
fi
if [[ "$apply" != true ]]; then
  echo "DRY RUN: would back up database '${DB_NAME}' and uploads '${upload_root}' to '${output_file}'"
  echo "Run with --apply and BACKUP_ENCRYPTION_KEY_FILE (preferred) or BACKUP_ENCRYPTION_KEY to create the encrypted backup."
  exit 0
fi
if [[ ${#encryption_key} -lt 24 ]]; then
  echo "BACKUP_ENCRYPTION_KEY must contain at least 24 characters" >&2
  exit 1
fi
export BACKUP_ENCRYPTION_KEY="$encryption_key"

if [[ ! -d "$upload_root" || ! -r "$upload_root" || ! -x "$upload_root" ]]; then
  echo "Missing or unreadable upload directory: $upload_root" >&2
  exit 1
fi
mkdir -p "$backup_root"
if [[ "$(cd "$backup_root" && pwd -P)/" == "$(cd "$upload_root" && pwd -P)/"* ]]; then
  echo "BACKUP_DIR must be outside UPLOAD_DIR" >&2
  exit 1
fi
partial="$(mktemp "$backup_root/.backup.XXXXXX")"
work_dir="$(mktemp -d "${TMPDIR:-/tmp}/compliance-backup.XXXXXX")"
trap 'rm -rf "$work_dir"; rm -f "$partial"' EXIT

pg_dump \
  --format=custom \
  --no-owner \
  --no-privileges \
  --host="${DB_HOST:-localhost}" \
  --port="${DB_PORT:-5432}" \
  --username="$DB_USER" \
  --file="$work_dir/database.dump" \
  "$DB_NAME"

tar -C "$upload_root" -cf "$work_dir/uploads.tar" .

(
  cd "$work_dir"
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 database.dump uploads.tar > SHA256SUMS
  else
    sha256sum database.dump uploads.tar > SHA256SUMS
  fi
  tar -cf - database.dump uploads.tar SHA256SUMS
) | openssl enc -aes-256-cbc -salt -pbkdf2 -pass env:BACKUP_ENCRYPTION_KEY -out "$partial"
# Publish only a complete archive and never overwrite a same-second backup.
ln "$partial" "$output_file"

if command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "$output_file" > "${output_file}.sha256"
else
  sha256sum "$output_file" > "${output_file}.sha256"
fi
echo "Backup created: $output_file"
