#!/usr/bin/env bash
# Proves deploy/deploy.sh's env_file_get reads a value the way Compose's
# env-file parser does (Issue #485). Each case is checked twice: against the
# value written here, and against what `docker compose config --environment`
# reads from the same file, so a change in Compose shows up here too.
#
# Only the function is loaded, never the whole script: deploy.sh deploys when
# it runs. Needs Docker Compose; deploy-smoke.yml runs it on every change to
# deploy.sh.
#
# Usage: scripts/test-env-file-get.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FUNC="$(sed -n '/^env_file_get() {$/,/^}$/p' "${REPO_ROOT}/deploy/deploy.sh")"
if [ -z "$FUNC" ]; then
    echo "::error::env_file_get() not found in deploy/deploy.sh" >&2
    exit 1
fi
eval "$FUNC"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
printf 'services: {}\n' > "${WORK}/compose.yml"

# The process environment overrides the env file in Compose's output.
PROBE=ENV_FILE_GET_PROBE
unset "$PROBE"

FAILURES=0
# check <label> <expected> <file contents, printf format>
check() {
    local label="$1" expected="$2" contents="$3" ours theirs
    # shellcheck disable=SC2059 # the contents are a printf format on purpose (\r, \n)
    printf "$contents" > "${WORK}/case.env"
    ours="$(env_file_get "${WORK}/case.env" "$PROBE")"
    # An unterminated quote is a parse error to Compose, which then reads nothing.
    theirs="$(docker compose -f "${WORK}/compose.yml" --env-file "${WORK}/case.env" \
        config --environment 2>"${WORK}/compose.err" | sed -n "s/^${PROBE}=//p" || true)"
    if [ -s "${WORK}/compose.err" ] && ! grep -q 'unterminated quoted value' "${WORK}/compose.err"; then
        echo "::error::docker compose config failed on the '${label}' case:" >&2
        cat "${WORK}/compose.err" >&2
        exit 1
    fi
    if [ "$ours" = "$expected" ] && [ "$theirs" = "$expected" ]; then
        printf 'ok    %-28s %q\n' "$label" "$ours"
    else
        printf 'FAIL  %-28s env_file_get=%q compose=%q expected=%q\n' \
            "$label" "$ours" "$theirs" "$expected"
        FAILURES=$((FAILURES + 1))
    fi
}

check 'inline comment'          x       "${PROBE}=x  # note\n"
check 'trailing blanks'         x       "${PROBE}=x   \n"
check 'CRLF ending'             x       "${PROBE}=x\r\n"
check 'double quotes'           x       "${PROBE}=\"x\"\n"
check 'single quotes'           x       "${PROBE}='x'\n"
check 'quoted, then comment'    x       "${PROBE}=\"x\"  # note\n"
check 'quoted inner #'          'a # b' "${PROBE}=\"a # b\"\n"
check 'single-quoted inner #'   'a # b' "${PROBE}='a # b'\n"
check 'last line wins'          second  "${PROBE}=first\n${PROBE}=second\n"
check '# with no blank before'  'a#b'   "${PROBE}=a#b\n"
check 'leading blanks'          x       "${PROBE}= x\n"
check 'text after the quotes'   x       "${PROBE}=\"x\" y\n"
check 'quoted, CRLF ending'     x       "${PROBE}=\"x\"\r\n"
check 'tab before # kept'        "$(printf 'x\t# c')" "${PROBE}=x\t# c\n"
check 'trailing tab'            x       "${PROBE}=x\t\n"
check 'quoted, tab, comment'    x       "${PROBE}=\"x\"\t# c\n"
check 'blank, then # only'      '# c'   "${PROBE}=  # c\n"
check 'unterminated quote'      ''      "${PROBE}=\"abc\n"
check 'inner blanks kept'       'a b'   "${PROBE}=a b\n"
check 'empty'                   ''      "${PROBE}=\n"
check 'commented-out line'      ''      "# ${PROBE}=x\n"

if [ "$FAILURES" -ne 0 ]; then
    echo "::error::${FAILURES} case(s) where env_file_get and Compose disagree" >&2
    exit 1
fi
echo "✓ env_file_get reads every case the way Compose does"
