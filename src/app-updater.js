'use strict';

const http = require('http');
const https = require('https');

const REPO_OWNER = 'HanTangQWQ';
const REPO_NAME = 'vivo-connect-A-lightweight-client-for-vivo-Office-Kit';
const REPO_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}`;
const AUTHOR_URL = `https://github.com/${REPO_OWNER}`;

/**
 * Parse a semantic version string such as "v1.1.0" or "1.2.0-beta.1".
 * @param {string} ver
 * @returns {{ major: number, minor: number, patch: number, prerelease: string }|null}
 */
function parseSemver(ver) {
  const m = String(ver || '')
    .trim()
    .match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] || '',
  };
}

/**
 * Compare two semver strings. Returns 1 if a > b, -1 if a < b, 0 if equal.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  for (const k of ['major', 'minor', 'patch']) {
    if (pa[k] > pb[k]) return 1;
    if (pa[k] < pb[k]) return -1;
  }
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && !pb.prerelease) return -1;
  if (pa.prerelease === pb.prerelease) return 0;
  return pa.prerelease > pb.prerelease ? 1 : -1;
}

/**
 * Fetch JSON from an HTTP/HTTPS endpoint with redirect support.
 * @param {string} targetUrl
 * @param {{ headers?: Record<string, string>, timeoutMs?: number, maxRedirects?: number }} [opts]
 * @returns {Promise<any>}
 */
let _pkgVersion = '1.3.6';
try {
  const pkg = require('../package.json');
  if (pkg && pkg.version) _pkgVersion = String(pkg.version);
} catch (_) {}

function isAllowedGithubReleaseUrl(urlStr) {
  try {
    const u = new URL(String(urlStr || ''));
    return u.protocol === 'https:' && u.hostname.toLowerCase() === 'github.com';
  } catch (_) {
    return false;
  }
}

function fetchJson(targetUrl, { headers = {}, timeoutMs = 10000, maxRedirects = 3, maxBytes = 2 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (err) {
      reject(err);
      return;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      reject(new Error(`Unsupported protocol: ${parsed.protocol}`));
      return;
    }
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(
      parsed,
      {
        method: 'GET',
        headers: {
          'User-Agent': `vivo-connect-updater/${_pkgVersion}`,
          Accept: 'application/vnd.github+json',
          ...headers,
        },
      },
      (res) => {
        const status = Number(res.statusCode || 0);
        if ([301, 302, 307, 308].includes(status) && res.headers.location && maxRedirects > 0) {
          res.resume();
          const nextUrlObj = new URL(res.headers.location, parsed);
          if (parsed.protocol === 'https:' && nextUrlObj.protocol !== 'https:') {
            reject(new Error(`Refusing insecure redirect downgrade to ${nextUrlObj.protocol}`));
            return;
          }
          fetchJson(nextUrlObj.toString(), { headers, timeoutMs, maxRedirects: maxRedirects - 1, maxBytes }).then(resolve, reject);
          return;
        }
        const chunks = [];
        let totalBytes = 0;
        let aborted = false;
        res.on('data', (c) => {
          if (aborted) return;
          totalBytes += c.length;
          if (totalBytes > maxBytes) {
            aborted = true;
            res.destroy();
            reject(new Error(`Response exceeded max size (${maxBytes} bytes)`));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          if (aborted) return;
          const text = Buffer.concat(chunks).toString('utf8');
          if (status < 200 || status >= 300) {
            const err = new Error(`HTTP ${status}`);
            err.statusCode = status;
            err.body = text;
            reject(err);
            return;
          }
          try {
            resolve(text ? JSON.parse(text) : {});
          } catch (err) {
            reject(new Error(`Invalid JSON response: ${err.message}`));
          }
        });
      }
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Request timeout (${timeoutMs}ms)`));
    });
    req.on('error', reject);
    req.end();
  });
}

function normalizeVersionStr(v) {
  return String(v || '').trim().replace(/^v/i, '');
}

/**
 * Check GitHub Releases (falling back to tags if no formal release is published) for updates.
 * @param {{ currentVersion?: string, apiBaseUrl?: string, timeoutMs?: number }} [opts]
 */
async function checkForUpdates({ currentVersion = _pkgVersion, apiBaseUrl = 'https://api.github.com', timeoutMs = 10000 } = {}) {
  const cur = normalizeVersionStr(currentVersion) || _pkgVersion;
  const base = String(apiBaseUrl || 'https://api.github.com').replace(/\/+$/, '');
  const releasesUrl = `${REPO_URL}/releases`;

  try {
    const rel = await fetchJson(`${base}/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`, { timeoutMs });
    const latestTag = String((rel && rel.tag_name) || '').trim();
    const latestVersion = normalizeVersionStr(latestTag) || cur;
    const hasUpdate = Boolean(parseSemver(latestVersion)) && compareSemver(latestVersion, cur) > 0;
    const candidateUrl = rel && rel.html_url ? String(rel.html_url) : '';
    return {
      ok: true,
      source: 'release',
      currentVersion: cur,
      latestVersion,
      tagName: latestTag || `v${latestVersion}`,
      hasUpdate,
      releaseName: String((rel && rel.name) || latestTag || `v${latestVersion}`),
      releaseUrl: isAllowedGithubReleaseUrl(candidateUrl) ? candidateUrl : releasesUrl,
      publishedAt: String((rel && rel.published_at) || ''),
      notes: String((rel && rel.body) || ''),
    };
  } catch (err) {
    if (err && err.statusCode === 404) {
      try {
        const tags = await fetchJson(`${base}/repos/${REPO_OWNER}/${REPO_NAME}/tags?per_page=10`, { timeoutMs });
        const validTags = (Array.isArray(tags) ? tags : [])
          .map((t) => ({ name: String((t && t.name) || '').trim(), clean: normalizeVersionStr(t && t.name) }))
          .filter((t) => Boolean(parseSemver(t.clean)));
        if (validTags.length > 0) {
          validTags.sort((a, b) => compareSemver(b.clean, a.clean));
          const top = validTags[0];
          const hasUpdate = compareSemver(top.clean, cur) > 0;
          return {
            ok: true,
            source: 'tag',
            currentVersion: cur,
            latestVersion: top.clean,
            tagName: top.name,
            hasUpdate,
            releaseName: top.name,
            releaseUrl: `${REPO_URL}/releases/tag/${encodeURIComponent(top.name)}`,
            publishedAt: '',
            notes: '',
          };
        }
        return {
          ok: true,
          source: 'none',
          currentVersion: cur,
          latestVersion: cur,
          hasUpdate: false,
          releaseName: '',
          releaseUrl: releasesUrl,
          publishedAt: '',
          notes: '',
          message: '仓库暂未发布线上 Release，当前已是最新版本',
        };
      } catch (tagErr) {
        return {
          ok: false,
          currentVersion: cur,
          releaseUrl: releasesUrl,
          error: tagErr.message || String(tagErr),
        };
      }
    }
    return {
      ok: false,
      currentVersion: cur,
      releaseUrl: releasesUrl,
      error: err && err.message ? err.message : String(err),
    };
  }
}

module.exports = {
  REPO_OWNER,
  REPO_NAME,
  REPO_URL,
  AUTHOR_URL,
  parseSemver,
  compareSemver,
  fetchJson,
  checkForUpdates,
};
