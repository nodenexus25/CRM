#!/usr/bin/env bash
# Publishes the marketing site's static export (apps/marketing/out).
#
#   scripts/marketing-publish.sh s3 <bucket> [cloudfront-distribution-id]
#   scripts/marketing-publish.sh rsync <user@host:/path/to/deploy/vps/marketing>
#   scripts/marketing-publish.sh dir <local directory>
#
# Build first, with the environment's public URLs (docs/DEPLOYMENT.md §Marketing):
#   NEXT_PUBLIC_SITE_URL=https://talentflow.app NEXT_PUBLIC_APP_URL=https://app.talentflow.app \
#   NEXT_PUBLIC_API_URL=https://app.talentflow.app MARKETING_API_URL=https://app.talentflow.app \
#   MARKETING_INDEXABLE=true pnpm --filter @talentflow/marketing build
#
# Hashed assets (_next/static) are cached for a year; HTML, feeds and the
# sitemap are revalidated on every request so a publish shows at once.
set -euo pipefail

OUT="$(cd "$(dirname "$0")/.." && pwd)/apps/marketing/out"
[[ -f "$OUT/index.html" && -f "$OUT/404.html" ]] || { echo "No export at $OUT: run the marketing build first" >&2; exit 1; }

mode="${1:-}"
case "$mode" in
  s3)
    bucket="${2:?bucket name required}"
    distribution="${3:-}"
    # 1. Immutable, content-hashed assets first, so new HTML never points at a missing
    #    file. No --delete: tabs still open on the old HTML keep loading their chunks
    #    (old chunks are small; prune with a lifecycle rule if they ever matter).
    aws s3 sync "$OUT/_next/static" "s3://$bucket/_next/static" \
      --cache-control "public, max-age=31536000, immutable" --only-show-errors
    # 2. Everything else, revalidated on every request; pages that no longer exist go.
    aws s3 sync "$OUT" "s3://$bucket" --delete --exclude "_next/static/*" \
      --cache-control "public, max-age=0, must-revalidate" --only-show-errors
    if [[ -n "$distribution" ]]; then
      aws cloudfront create-invalidation --distribution-id "$distribution" --paths "/*" --query 'Invalidation.Id' --output text
    fi
    echo "Published to s3://$bucket"
    ;;
  rsync)
    dest="${2:?destination required, e.g. deploy@host:/opt/talentflow/deploy/vps/marketing}"
    rsync -az --delete --checksum "$OUT/" "$dest/"
    echo "Published to $dest (Caddy serves it as-is; no restart needed)"
    ;;
  dir)
    dest="${2:?destination directory required}"
    mkdir -p "$dest"
    rsync -a --delete "$OUT/" "$dest/"
    echo "Copied to $dest"
    ;;
  *)
    sed -n '2,13p' "$0" >&2
    exit 64
    ;;
esac
