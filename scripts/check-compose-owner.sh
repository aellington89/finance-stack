#!/bin/sh
# Refuses when any container of the finance-stack project was started from another
# folder (Issue #133). `make up` and `make down` run it first: the release bundle
# uses the same project name as a checkout, so Compose would replace or stop an
# installed stack on the same machine without asking.
#
# It only reads. A stack that was taken down has no containers left to tell whose
# it was, so that one passes.
set -u
# With it set, `cd` can go somewhere else, and prints where.
unset CDPATH

refuse() {
  printf '%s\n' "check-compose-owner: $*" >&2
  exit 1
}

here=$(cd "$(dirname "$0")/.." && pwd -P) || refuse "this checkout's folder can't be read."

# -a, because `docker compose up` replaces stopped containers too.
label=com.docker.compose.project
containers=$(docker ps -a --filter "label=$label=finance-stack" \
  --format "{{.Names}} {{.Label \"$label.working_dir\"}}") ||
  refuse "docker couldn't list the containers, so nothing was changed."

while read -r name folder; do
  [ -n "$name" ] || continue # The one empty line there is with no containers.
  # The Windows docker, which WSL runs when Docker Desktop's integration is off,
  # records a Windows path. wslpath fails for one in another WSL distro.
  case $folder in
    \\\\* | [A-Za-z]:*) path=$(wslpath -u "$folder" 2>/dev/null) ;;
    *) path=$folder ;;
  esac
  # Compose records a folder as it was typed, so resolve its symlinks too. One that's
  # gone can't be this checkout, and nor can a blank one, though `cd ""` stays here.
  case $path in
    /*) started=$(cd "$path" 2>/dev/null && pwd -P) ;;
    *) started= ;;
  esac
  [ "$started" = "$here" ] ||
    refuse "the $name container was started from ${folder:-an unknown folder}, not from $here." \
      "Nothing was changed. Run docker compose there, or see README.md, \"Make targets\"."
done <<EOF
$containers
EOF
