#!/usr/bin/env bash
# Software factory: create labels, milestones and issues on GitHub.
#   bash scripts/factory-bootstrap.sh            # create everything missing
#   DRY_RUN=1 bash scripts/factory-bootstrap.sh  # print what would be created
# Reads .github/factory.env (AREAS, AGENTS). Issues come from backlog/BACKLOG.md if it exists
# (format documented at the top of that file). Idempotent: skips labels/milestones/issues that
# already exist (issues by backlog ID, e.g. M2-06, else by title). Requires: gh (authenticated), awk.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$ROOT/.github/factory.env"
BACKLOG="$ROOT/backlog/BACKLOG.md"
[[ -f "$ENV_FILE" ]] || { echo "missing $ENV_FILE" >&2; exit 1; }
# shellcheck disable=SC1090
source "$ENV_FILE"
if grep -q '{{' "$ENV_FILE"; then echo "unfilled placeholder in $ENV_FILE" >&2; exit 1; fi

REPO="${REPO:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}"
DRY="${DRY_RUN:-}"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
run() { if [[ -n "$DRY" ]]; then echo "DRY: $*" >&2; else "$@"; fi; }  # DRY lines on stderr so >/dev/null never hides them

# ---------- labels ----------
existing_labels="$(gh label list -R "$REPO" --limit 500 --json name -q '.[].name')"
made=0
label() { # name color description
  grep -qxF "$1" <<<"$existing_labels" && return 0
  run gh label create "$1" -R "$REPO" --color "$2" --description "$3" >/dev/null; made=$((made+1))
}
for t in feature:1d76db bug:d73a4a chore:cfd3d7 spike:5319e7 docs:0075ca; do label "type:${t%%:*}" "${t##*:}" "Issue type"; done
for a in $AREAS; do label "area:$a" fbca04 "Area: $a"; done
label P0 b60205 "Must have"; label P1 d93f0b "Should have"; label P2 e99695 "Nice to have"
for s in ready:0e8a16 in-progress:1d76db in-review:5319e7 blocked:b60205; do label "status:${s%%:*}" "${s##*:}" "Workflow status"; done
for g in $AGENTS; do label "agent:$g" c5def5 "Suggested owner agent"; done
label review:approved 0e8a16 "Reviewer gate passed (see 'Reviewed at <sha>' comment)"
label review:changes d93f0b "Reviewer requested changes"
label human-gate 000000 "Needs the human"
label needs-design f9d0c4 "Architect must design first"
echo "labels: $made new"

[[ -f "$BACKLOG" ]] || { echo "no backlog/BACKLOG.md — labels only. Done."; exit 0; }

# ---------- milestones ----------
existing_ms="$(gh api "repos/$REPO/milestones?state=all&per_page=100" -q '.[].title')"
while read -r ms; do
  [[ -z "$ms" ]] && continue
  grep -qxF "$ms" <<<"$existing_ms" || run gh api "repos/$REPO/milestones" -f title="$ms" >/dev/null
done < <(grep -E '^## M[0-9]+ ' "$BACKLOG" | sed 's/^## //')

# ---------- issues ----------
# One temp file per ### item: line 1 milestone, 2 title, 3 labels, rest body. Code fences are copied verbatim.
awk -v dir="$TMP" '
  /^```/ { fence = !fence; if (out) print > out; next }
  fence  { if (out) print > out; next }
  /^## M[0-9]+ / { ms = substr($0, 4); out = ""; next }
  /^## /   { out = ""; next }
  /^### /  { n++; out = sprintf("%s/%04d", dir, n); print ms > out; print substr($0, 5) > out; haslab = 0; next }
  out && !haslab && /^[[:space:]]*$/ { next }
  out && /^labels:/  { sub(/^labels: */, ""); print > out; haslab = 1; next }
  out && !haslab { print "" > out; haslab = 1 }
  out && /^depends:/ { sub(/^depends: */, ""); print "**Depends on:** " $0 "\n" > out; next }
  out { print > out }
' "$BACKLOG"

existing_issues="$(gh issue list -R "$REPO" --state all --limit 1000 --json title -q '.[].title')"
created=0
for f in "$TMP"/*; do
  [[ -e "$f" ]] || continue
  ms="$(sed -n 1p "$f")"; title="$(sed -n 2p "$f")"; labels="$(sed -n 3p "$f" | sed 's/, */,/g')"
  # Match on the backlog ID (first word, e.g. "M2-06") so issues renamed on GitHub (epics, splits)
  # aren't recreated; fall back to the full title when there's no ID.
  id="${title%% *}"
  if [[ "$id" =~ ^[A-Za-z]+[0-9]*-[0-9]+[a-z]?$ ]]; then
    if grep -qE "^${id}( |$)" <<<"$existing_issues"; then echo "skip: $title"; continue; fi
  elif grep -qxF "$title" <<<"$existing_issues"; then echo "skip: $title"; continue; fi
  body="$(sed -n '4,$p' "$f")
---
Process: \`docs/FACTORY.md\`."
  status="status:ready"
  [[ "$labels" == *human-gate* || "$labels" == *needs-design* ]] && status="status:blocked"
  args=(--title "$title" --label "${labels:+$labels,}$status" --body "$body")
  [[ -n "$ms" ]] && args+=(--milestone "$ms")
  run gh issue create -R "$REPO" "${args[@]}"; created=$((created+1))
done
echo "issues: $created new. Done."
