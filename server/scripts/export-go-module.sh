#!/usr/bin/env bash
# Exports server/go into the layout of its own repository, github.com/clikgate/clikgate-go: the module at the
# root, with server/go's own history (git subtree split, so every export is a fast-forward of the last one).
#
#   server/scripts/export-go-module.sh <empty or new folder> [--tag] [--fresh]
#
# --tag also makes the annotated tag v<Version> (Version from server/go/version.go) in the exported copy.
# --fresh exports server/go as one new commit ("clikgate-go v<Version>") with no earlier history, so no branch
# names or working commit messages reach the module's repository. Use it for the first public release.
# The script never pushes. Pushing the copy and its tag is a separate, deliberate step:
#   git -C <folder> push <clikgate-go remote> main refs/tags/v<Version>
#
# It exports what is committed (HEAD), never uncommitted changes. The module's tests read the shared conformance
# cases, vectors and SPEC.md from this repository, so they run here, in server/go, not in the exported copy; the
# script checks that the copy builds and vets on its own.
set -euo pipefail

usage() { echo "usage: $0 <empty or new folder> [--tag] [--fresh]" >&2; exit 2; }
[ $# -ge 1 ] || usage
out=$1
shift
tag=false
fresh=false
for arg in "$@"; do
  case "$arg" in
    --tag) tag=true ;;
    --fresh) fresh=true ;;
    *) usage ;;
  esac
done

repo=$(git rev-parse --show-toplevel)
module=github.com/clikgate/clikgate-go
version=$(sed -n 's/^const Version = "\(.*\)"$/\1/p' "$repo/server/go/version.go")
if ! printf '%s' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$'; then
  echo "server/go/version.go has no semantic Version constant" >&2; exit 1
fi
if [ -e "$out" ] && [ -n "$(ls -A "$out")" ]; then
  echo "$out is not empty" >&2; exit 1
fi
if [ -n "$(git -C "$repo" status --porcelain -- server/go)" ]; then
  echo "note: server/go has uncommitted changes; they are not exported" >&2
fi

split=$(git -C "$repo" subtree split -q --prefix=server/go HEAD)
mkdir -p "$out"
git -C "$out" init -q -b main
# a temporary ref, because a repository serves only named refs to a fetch
git -C "$repo" update-ref refs/export/go-module "$split"
trap 'git -C "$repo" update-ref -d refs/export/go-module' EXIT
git -C "$out" fetch -q "$repo" refs/export/go-module
git -C "$out" reset -q --hard FETCH_HEAD
if $fresh; then
  git -C "$out" checkout -q --orphan fresh
  git -C "$out" -c user.name=clikgate-admin -c user.email=348139953+clikgate-admin@users.noreply.github.com \
    commit -q -m "clikgate-go v$version"
  git -C "$out" branch -q -D main
  git -C "$out" branch -q -m main
  git -C "$out" reflog expire --expire=now --all
  git -C "$out" gc -q --prune=now
fi

# The copy must be the module, with no dependencies, and must build and vet on its own
if [ "$(sed -n 's/^module //p' "$out/go.mod")" != "$module" ]; then echo "go.mod is not module $module" >&2; exit 1; fi
if grep -q '^require' "$out/go.mod"; then echo "go.mod must have no require lines" >&2; exit 1; fi
(cd "$out" && test -z "$(gofmt -l .)" && go build ./... && go vet ./...)

if $tag; then
  git -C "$out" -c user.name=clikgate-admin -c user.email=348139953+clikgate-admin@users.noreply.github.com \
    tag -a "v$version" -m "clikgate-go v$version"
  echo "exported $module v$version to $out (commit $(git -C "$out" rev-parse --short HEAD), tag v$version); nothing was pushed"
else
  echo "exported $module v$version to $out (commit $(git -C "$out" rev-parse --short HEAD)); nothing was pushed"
fi
