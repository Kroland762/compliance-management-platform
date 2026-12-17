#!/usr/bin/env bash
set -euo pipefail
umask 077
export COPYFILE_DISABLE=1
cd "$(dirname "$0")/.."
out="${1:?Provide an absolute output path ending in .tar.gz}"
[[ "$out" == /*.tar.gz && ! -e "$out" && ! -e "$out.sha256" ]] || {
  echo "Expected a new absolute .tar.gz path" >&2
  exit 1
}
tmp="$(mktemp -d "$(dirname "$out")/.release.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT

# Preserve the working tree without changing what the developer has staged.
{
  git ls-files -z --cached
  git ls-files -z --others --exclude-standard -- backend/src backend/tests frontend/src frontend/e2e deploy backend/scripts .nvmrc
} | while IFS= read -r -d '' file; do
  case "/$file" in
    */.env.example|*/.env.docker.example) ;;
    *" 2.ts"|*" 2.tsx"|*" 2.js"|*/.env*|*/node_modules/*|*/uploads/*|*/backups/*|*/dist/*|*/.playwright-cli/*|*.dump|*.enc|*.pem|*.key|*.log) continue ;;
  esac
  [[ ! -L "$file" ]] || { echo "Unexpected link: $file" >&2; exit 1; }
  if [[ -f "$file" ]]; then printf '%s\0' "$file"; fi
done > "$tmp/list"
tar -czf "$tmp/source.tar.gz" --null -T "$tmp/list"
tar -tzf "$tmp/source.tar.gz" > "$tmp/contents"
for file in backend/package-lock.json frontend/package-lock.json docker-compose.yml backend/scripts/{backup,restore}.sh; do
  grep -Fxq "$file" "$tmp/contents" || { echo "Missing $file" >&2; exit 1; }
done
ln "$tmp/source.tar.gz" "$out"
cd "$(dirname "$out")"
if command -v shasum >/dev/null; then
  shasum -a 256 "$(basename "$out")" > "$out.sha256"
else
  sha256sum "$(basename "$out")" > "$out.sha256"
fi
echo "$out"
