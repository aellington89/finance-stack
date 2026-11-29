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
FUNC="$(sed -nE '/^env_file_(read|get)\(\) \{$/,/^\}$/p' "${REPO_ROOT}/deploy/deploy.sh")"
eval "$FUNC"
if ! declare -F env_file_read env_file_get >/dev/null; then
    echo "::error::env_file_read() or env_file_get() not found in deploy/deploy.sh" >&2
    exit 1
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
printf 'services: {}\n' > "${WORK}/compose.yml"

# The process environment overrides the env file in Compose's output.
PROBE=ENV_FILE_GET_PROBE
unset "$PROBE"

FAILURES=0
# check <label> <expected> <file contents, printf format> [rejected]
# `rejected` marks a file Compose must refuse to read, for an unclosed quote;
# env_file_read must then fail, and env_file_get read it as empty.
check() {
    local label="$1" expected="$2" contents="$3" rejected="${4:-}" ours theirs read_ok=yes
    # shellcheck disable=SC2059 # the contents are a printf format on purpose (\r, \n)
    printf "$contents" > "${WORK}/case.env"
    # Each capture ends in a sentinel, so a value's trailing newlines survive.
    ours="$(env_file_get "${WORK}/case.env" "$PROBE"; printf .)"
    ours="${ours%.}"
    env_file_read "${WORK}/case.env" "$PROBE" >/dev/null || read_ok=no
    if docker compose -f "${WORK}/compose.yml" --env-file "${WORK}/case.env" \
        config --environment >"${WORK}/compose.out" 2>"${WORK}/compose.err"; then
        # A multi-line value prints over several lines, up to the next NAME= line.
        theirs="$(awk -v p="${PROBE}=" '
            index($0, p) == 1 { on = 1; printf "%s", substr($0, length(p) + 1); next }
            on && /^[^=[:space:]]+=/ { exit }
            on { printf "\n%s", $0 }' "${WORK}/compose.out"; printf .)"
        theirs="${theirs%.}"
        [ -z "$rejected" ] || theirs="<accepted by Compose>"
    elif [ -n "$rejected" ] && grep -q 'unterminated quoted value' "${WORK}/compose.err"; then
        theirs=""
    else
        echo "::error::docker compose config failed on the '${label}' case:" >&2
        cat "${WORK}/compose.err" >&2
        exit 1
    fi
    if [ "$ours" = "$expected" ] && [ "$theirs" = "$expected" ] \
        && [ "$read_ok" = "$([ -n "$rejected" ] && echo no || echo yes)" ]; then
        printf 'ok    %-28s %q\n' "$label" "$ours"
    else
        printf 'FAIL  %-28s env_file_get=%q compose=%q expected=%q env_file_read ok=%s\n' \
            "$label" "$ours" "$theirs" "$expected" "$read_ok"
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
check 'unterminated quote'      ''      "${PROBE}=\"abc\n" rejected
check 'multi-line double quotes' "$(printf 'a\nb')" "${PROBE}=\"a\nb\"\n"
check 'multi-line single quotes' "$(printf 'a\nb\nc')" "${PROBE}='a\nb\nc'\n"
check 'multi-line, then comment' "$(printf 'a\n b')" "${PROBE}=\"a\n b\"  # c\nOTHER=1\n"
check 'multi-line, CRLF endings' "$(printf 'a\r\nb')" "${PROBE}=\"a\r\nb\"\r\n"
check 'trailing newline kept'   $'a\n' "${PROBE}=\"a\n\"\nOTHER=1\n"
check 'quote never closed'      ''      "${PROBE}=\"a\nb\nOTHER=1\n" rejected
check 'escaped double quote'    'a"b'   "${PROBE}=\"a\\\\\"b\"\n"
check 'escaped single quote'    "a'b"   "${PROBE}='a\\\\'b' # c\n"
check 'single quotes keep backslashes' 'a\\b\n' "${PROBE}='a\\\\\\\\b\\\\n'\n"
check 'double-quote escapes'    "$(printf 'a\\b\tc$d"')" "${PROBE}=\"a\\\\\\\\b\\\\tc\\\\\$d\\\\\"\"\n"
check 'escaped quote not closing' '' "${PROBE}=\"ab\\\\\"\n" rejected
check 'inner blanks kept'       'a b'   "${PROBE}=a b\n"
check 'empty'                   ''      "${PROBE}=\n"
check 'empty quotes'            ''      "${PROBE}=\"\"\n"
check 'commented-out line'      ''      "# ${PROBE}=x\n"

if [ "$FAILURES" -ne 0 ]; then
    echo "::error::${FAILURES} case(s) where env_file_get and Compose disagree" >&2
    exit 1
fi
echo "✓ env_file_get reads every case the way Compose does"
