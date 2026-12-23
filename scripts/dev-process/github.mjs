// Calls GitHub's REST API for the scripts that run in a repository's workflows (triage.mjs,
// check-pr.mjs, and record-merge.mjs). $GITHUB_API_URL, which GitHub Actions sets, points it at
// another host.

import { execFileSync } from 'node:child_process'

/**
 * A function that calls the API with `token`: api(method, path, body?) resolves to the parsed
 * JSON. A call that fails throws an Error whose `status` is the HTTP status.
 */
export function github(token) {
  const base = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '')
  return async (method, path, body) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!response.ok) {
      const error = new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
      error.status = response.status
      throw error
    }
    return response.json()
  }
}

/**
 * The token and repository (`owner/name`) for a script run outside GitHub Actions, each
 * undefined when it can't be found: $GITHUB_TOKEN, or else gh's github.com login, asked for only
 * when the API is github.com's, so the token never goes to a host it wasn't issued for; and
 * $GITHUB_REPOSITORY, or else the `origin` remote when it's on GitHub. Never throws. `env` and
 * `exec` are for tests.
 */
export function localCredentials({ env = process.env, exec = execFileSync } = {}) {
  // No shell, so it behaves the same from Git Bash and from PowerShell.
  const output = (command, args) => {
    try {
      const text = exec(command, args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 10_000,
      })
      return String(text ?? '').trim() || undefined
    } catch {
      return undefined
    }
  }
  const api = apiUrl(env.GITHUB_API_URL)
  // Compared parsed, so a trailing slash or capitals still count as github.com's API.
  const dotcom =
    api?.protocol === 'https:' && api.hostname === 'api.github.com' && api.pathname === '/'
  const token =
    env.GITHUB_TOKEN ||
    (dotcom ? output('gh', ['auth', 'token', '--hostname', 'github.com']) : undefined)
  const repo =
    env.GITHUB_REPOSITORY || repoFromRemote(output('git', ['remote', 'get-url', 'origin']), api)
  return { token, repo }
}

// $GITHUB_API_URL parsed, github.com's API when it's unset or empty, or undefined when it isn't
// a URL.
function apiUrl(value) {
  try {
    return new URL(value || 'https://api.github.com')
  } catch {
    return undefined
  }
}

// Whether a remote's host is GitHub's: github.com or one of its subdomains, an SSH alias for it
// (`github-work`, `github.com-work`, set in ~/.ssh/config), the web host of the API's server
// (`ghe.example.com` for `https://ghe.example.com/api/v3`, `acme.ghe.com` for
// `https://api.acme.ghe.com`), or a loopback address, where a local proxy forwards to GitHub.
// Any other host's `owner/name` would be read as a different repository on that API's server.
function githubHost(host, { ssh, api }) {
  host = host.toLowerCase()
  if (host === 'github.com' || host.endsWith('.github.com')) return true
  if (ssh && /^github(?:\.com)?-[a-z0-9_-]+$/.test(host)) return true
  if (api && host === api.hostname.replace(/^api\./, '')) return true
  return ['localhost', '127.0.0.1', '[::1]'].includes(host)
}

// `owner/name` from a git remote's URL on GitHub, or undefined. The URL is untrusted, so only
// names GitHub allows (never `.` or `..`) come back, and they can't change an API path's host or
// shape.
function repoFromRemote(remote, api) {
  if (!remote) return undefined
  // A URL, scheme://[user@]host[:port]/path, or scp style, [user@]host:path, where a one-letter
  // host is a Windows drive, as in C:\work.
  const match = remote.includes('://')
    ? remote.match(
        /^(?<scheme>https?|ssh|git):\/\/(?:[^@/]*@)?(?<host>\[[^\]/]*\]|[^/:]+)(?::\d*)?(?<path>\/.*)$/i,
      )
    : remote.match(/^(?:[^@/:]+@)?(?<host>[^@/:\\]{2,}):(?<path>.*)$/)
  const { scheme = 'ssh', host, path } = match?.groups ?? {}
  if (!host || !githubHost(host, { ssh: scheme.toLowerCase() === 'ssh', api })) return undefined
  const segments = path.split('/').filter(Boolean)
  if (segments.length < 2) return undefined
  const owner = segments.at(-2)
  const name = segments.at(-1).replace(/\.git$/, '')
  if (!/^[A-Za-z0-9-]+$/.test(owner) || !/^[A-Za-z0-9._-]+$/.test(name)) return undefined
  if (name === '.' || name === '..') return undefined
  return `${owner}/${name}`
}
