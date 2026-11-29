#!/usr/bin/env bash
# Proves deploy/deploy.sh's env_file_get reads a value the way Compose's
# env-file parser does (Issue #485). Each case is checked twice: against the
# value written here, and against what `docker compose config --format json`
# reads from the same file, so a change in Compose shows up here too. Also
# checks that require_env_quotes stops on the forms the reader refuses, and
# passes deploy/.env.example.
#
# Only these functions are loaded, never the whole script: deploy.sh deploys
# when it runs. Needs Docker Compose and python3; deploy-smoke.yml runs it on every
# change to deploy.sh.
#
# Usage: scripts/test-env-file-get.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FUNC="$(sed -nE '/^(env_file_[a-z_]+|require_env_quotes)\(\) \{$/,/^\}$/p' "${REPO_ROOT}/deploy/deploy.sh")"
eval "$FUNC"
if ! declare -F env_file_get env_file_read env_file_read_line require_env_quotes >/dev/null; then
    echo "::error::env_file_get, env_file_read, env_file_read_line or require_env_quotes not found in deploy/deploy.sh" >&2
    exit 1
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# Compose's value comes back through a service's environment as JSON, which
# can't be confused with the next variable the way --environment's lines can.
cat > "${WORK}/compose.yml" <<'YAML'
services:
  probe:
    image: scratch
    environment:
      V: "${ENV_FILE_GET_PROBE-}"
YAML

# The process environment overrides the env file in Compose's output.
PROBE=ENV_FILE_GET_PROBE
unset "$PROBE"

FAILURES=0
# check <label> <expected> <file contents, printf format> [rejected | refused]
# `rejected` marks a file Compose refuses to read; `refused` one that Compose
# reads as <expected> but env_file_read refuses, being stricter. Either way,
# env_file_read must fail and env_file_get read the value as empty.
check() {
    local label="$1" expected="$2" contents="$3" mode="${4:-}" ours theirs read_ok=yes
    # shellcheck disable=SC2059 # the contents are a printf format on purpose (\r, \n)
    printf "$contents" > "${WORK}/case.env"
    # Each capture ends in a sentinel, so a value's trailing newlines survive.
    ours="$(env_file_get "${WORK}/case.env" "$PROBE"; printf .)"
    ours="${ours%.}"
    env_file_read "${WORK}/case.env" "$PROBE" >/dev/null || read_ok=no
    if docker compose -f "${WORK}/compose.yml" --env-file "${WORK}/case.env" \
        config --format json >"${WORK}/compose.out" 2>"${WORK}/compose.err"; then
        # config writes each $ as $$.
        theirs="$(python3 -I -c 'import json, sys
v = json.load(open(sys.argv[1]))["services"]["probe"]["environment"]["V"]
sys.stdout.write(v.replace("$$", "$") + ".")' "${WORK}/compose.out")"
        theirs="${theirs%.}"
        [ "$mode" != rejected ] || theirs="<accepted by Compose>"
    # A parse error names the line, whatever Compose's wording for it.
    elif [ "$mode" = rejected ] && grep -qE 'case\.env: line [0-9]+:' "${WORK}/compose.err"; then
        theirs=""
    else
        echo "::error::docker compose config failed on the '${label}' case:" >&2
        cat "${WORK}/compose.err" >&2
        exit 1
    fi
    local want_ours="$expected" want_read=yes
    if [ -n "$mode" ]; then want_ours=""; want_read=no; fi
    if [ "$ours" = "$want_ours" ] && [ "$theirs" = "$expected" ] && [ "$read_ok" = "$want_read" ]; then
        printf 'ok    %-30s %q\n' "$label" "$ours"
    else
        printf 'FAIL  %-30s env_file_get=%q compose=%q expected=%q env_file_read ok=%s\n' \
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
check 'text after the quotes'   x       "${PROBE}=\"x\" y\n" refused
check 'assignment after quotes' x       "${PROBE}=\"x\" OTHER=1\n" refused
check 'stray quote after quotes' ''     "${PROBE}=\"a\"b\"\n" rejected
check 'single-quoted, stray quote' ''   "${PROBE}='x'y'\n" rejected
check '# right after the quotes' x      "${PROBE}=\"x\"#c\n"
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
check 'backslash ends a line'    "$(printf 'x\\\nB=y')" "${PROBE}=\"x\\\\\nB=y\"\n"
check 'quote never closed'      ''      "${PROBE}=\"a\nb\nOTHER=1\n" rejected
check 'escaped double quote'    'a"b'   "${PROBE}=\"a\\\\\"b\"\n"
check 'escaped single quote'    "a'b"   "${PROBE}='a\\\\'b' # c\n"
check 'single quotes keep backslashes' 'a\\b\n' "${PROBE}='a\\\\\\\\b\\\\n'\n"
# shellcheck disable=SC2016 # the $ is a literal character of the value
check 'double-quote escapes'    "$(printf 'a\\b\tc$d"')" "${PROBE}=\"a\\\\\\\\b\\\\tc\\\\\$d\\\\\"\"\n"
check 'escaped quote not closing' '' "${PROBE}=\"ab\\\\\"\n" rejected
check 'inner blanks kept'       'a b'   "${PROBE}=a b\n"
check 'empty'                   ''      "${PROBE}=\n"
check 'empty quotes'            ''      "${PROBE}=\"\"\n"
check 'commented-out line'      ''      "# ${PROBE}=x\n"

# require_env_quotes checks every NAME= line, so an unclosed quote on an earlier
# line stops the deploy although a later line for the same name reads cleanly.
# quotes_ok <label> <want: pass | stop> <file contents, printf format>
quotes_ok() {
    local label="$1" want="$2" got=pass
    # shellcheck disable=SC2059 # the contents are a printf format on purpose
    printf "$3" > "${WORK}/case.env"
    # shellcheck disable=SC2329 # require_env_quotes, loaded by eval, calls die
    ( die() { exit 1; }; require_env_quotes "${WORK}/case.env" ) || got=stop
    if [ "$got" = "$want" ]; then
        printf 'ok    %-30s %s\n' "$label" "$got"
    else
        printf 'FAIL  %-30s require_env_quotes: %s, expected %s\n' "$label" "$got" "$want"
        FAILURES=$((FAILURES + 1))
    fi
}
quotes_ok 'quotes: clean file'          pass "A=1\nB=\"x\" # c\nC='a\nb'\n"
quotes_ok 'quotes: earlier line open'   stop "A=\"a\nA=b\n"
quotes_ok 'quotes: text after a quote'  stop "A=1\nB=\"x\" C=1\n"
quotes_ok 'quotes: NAME= inside a value' stop "A=\"x\nB=\"\nC=1\n"
quotes_ok 'quotes: value over lines'    pass "A=\"x\ny\n\"\nB=1\n"
quotes_ok 'quotes: blanks, CR, comment' pass "A=\"x\" \t# c\r\nB='y'\r\n"

# Every upgrade runs require_env_quotes on the release's own template, so a
# template it stops on must never ship.
# shellcheck disable=SC2329 # require_env_quotes, loaded by eval, calls die
if ( die() { echo "$*" >&2; exit 1; }; require_env_quotes "${REPO_ROOT}/deploy/.env.example" ); then
    printf 'ok    %-30s %s\n' 'quotes: deploy/.env.example' pass
else
    echo "FAIL  quotes: deploy/.env.example (every upgrade to a release with it would stop)"
    FAILURES=$((FAILURES + 1))
fi

if [ "$FAILURES" -ne 0 ]; then
    echo "::error::${FAILURES} case(s) failed" >&2
    exit 1
fi
echo "✓ env_file_get reads every case the way Compose does, and require_env_quotes stops where it should"
