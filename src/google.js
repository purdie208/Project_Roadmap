'use strict';
// Google sign-in (OAuth for desktop apps: browser + loopback redirect + PKCE)
// and the handful of Google Drive calls Roadmap needs.
const http = require('http');
const crypto = require('crypto');
const { net, shell } = require('electron');

// Overridable so the sync code can be tested against a local fake server.
const BASE = (process.env.ROADMAP_GOOGLE_BASE || '').replace(/\/$/, '');
const URLS = {
  auth: BASE ? `${BASE}/o/oauth2/v2/auth` : 'https://accounts.google.com/o/oauth2/v2/auth',
  token: BASE ? `${BASE}/token` : 'https://oauth2.googleapis.com/token',
  revoke: BASE ? `${BASE}/revoke` : 'https://oauth2.googleapis.com/revoke',
  drive: BASE ? `${BASE}/drive/v3` : 'https://www.googleapis.com/drive/v3',
  upload: BASE ? `${BASE}/upload/drive/v3` : 'https://www.googleapis.com/upload/drive/v3',
};

const SCOPES = {
  sync: ['openid', 'email', 'https://www.googleapis.com/auth/drive.appdata'],
  backup: ['openid', 'email', 'https://www.googleapis.com/auth/drive.file'],
};

class AuthError extends Error {}
class OfflineError extends Error {}

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function decodeJwt(token) {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString('utf8'));
  } catch {
    return {};
  }
}

async function request(url, opts = {}) {
  let res;
  try {
    res = await net.fetch(url, opts);
  } catch (err) {
    throw new OfflineError(`Can't reach Google (${err.message})`);
  }
  return res;
}

async function postForm(url, fields) {
  const res = await request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error_description || data.error || `HTTP ${res.status}`;
    if (data.error === 'invalid_grant' || data.error === 'invalid_client' || res.status === 401) throw new AuthError(msg);
    throw new Error(msg);
  }
  return data;
}

const SUCCESS_PAGE = `<!doctype html><meta charset="utf-8"><title>Roadmap</title>
<body style="font-family:Segoe UI,system-ui,sans-serif;display:grid;place-items:center;height:90vh;color:#333">
<div style="text-align:center"><h2>You're signed in to Roadmap</h2><p>You can close this tab and go back to the app.</p></div></body>`;
const FAIL_PAGE = (msg) => `<!doctype html><meta charset="utf-8"><title>Roadmap</title>
<body style="font-family:Segoe UI,system-ui,sans-serif;display:grid;place-items:center;height:90vh;color:#333">
<div style="text-align:center"><h2>Sign-in didn't finish</h2><p>${String(msg).replace(/[<>&]/g, '')}</p><p>Close this tab and try again from Roadmap.</p></div></body>`;

// Opens the browser for Google sign-in and resolves with the tokens.
function signIn({ clientId, clientSecret, scopes, loginHint, openUrl = (u) => shell.openExternal(u), timeoutMs = 5 * 60e3 }) {
  return new Promise((resolve, reject) => {
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const stateToken = b64url(crypto.randomBytes(16));
    let done = false;

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname !== '/') { res.writeHead(404); res.end(); return; }
      const code = url.searchParams.get('code');
      const error = url.searchParams.get('error');
      if (url.searchParams.get('state') !== stateToken || (!code && !error)) {
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end(FAIL_PAGE('Unexpected response.'));
        return;
      }
      const finish = (fn) => { if (done) return; done = true; clearTimeout(timer); server.close(); fn(); };
      if (error) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(FAIL_PAGE(error === 'access_denied' ? 'Access was not granted.' : error));
        finish(() => reject(new AuthError(error === 'access_denied' ? 'Sign-in was cancelled.' : error)));
        return;
      }
      try {
        const tok = await postForm(URLS.token, {
          code,
          client_id: clientId,
          client_secret: clientSecret,
          code_verifier: verifier,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
        });
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(SUCCESS_PAGE);
        if (!tok.refresh_token) throw new AuthError('Google did not return a refresh token. Try signing in again.');
        const claims = decodeJwt(tok.id_token || '');
        finish(() => resolve({
          refreshToken: tok.refresh_token,
          accessToken: tok.access_token,
          expiresAt: Date.now() + (tok.expires_in || 3600) * 1000,
          email: claims.email || '',
          scope: tok.scope || '',
        }));
      } catch (err) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(FAIL_PAGE(err.message));
        finish(() => reject(err));
      }
    });

    let redirectUri = '';
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      server.close();
      reject(new AuthError('Sign-in timed out. Try again.'));
    }, timeoutMs);

    server.listen(0, '127.0.0.1', () => {
      redirectUri = `http://127.0.0.1:${server.address().port}`;
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: scopes.join(' '),
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: stateToken,
        access_type: 'offline',
        prompt: 'consent select_account',
      });
      if (loginHint) params.set('login_hint', loginHint);
      Promise.resolve(openUrl(`${URLS.auth}?${params}`)).catch((err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        server.close();
        reject(err);
      });
    });
    server.on('error', (err) => { if (!done) { done = true; clearTimeout(timer); reject(err); } });
  });
}

// A signed-in Google account that can call Drive. `account` is the stored
// { refreshToken, email } record; access tokens are kept in memory only.
class GoogleAccount {
  constructor({ clientId, clientSecret, account }) {
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.account = account;
    this.accessToken = account.accessToken || null;
    this.expiresAt = account.expiresAt || 0;
  }

  async token() {
    if (this.accessToken && Date.now() < this.expiresAt - 60e3) return this.accessToken;
    const tok = await postForm(URLS.token, {
      client_id: this.clientId,
      client_secret: this.clientSecret,
      refresh_token: this.account.refreshToken,
      grant_type: 'refresh_token',
    });
    this.accessToken = tok.access_token;
    this.expiresAt = Date.now() + (tok.expires_in || 3600) * 1000;
    return this.accessToken;
  }

  async api(url, opts = {}, retry = true) {
    const res = await request(url, {
      ...opts,
      headers: { ...(opts.headers || {}), Authorization: `Bearer ${await this.token()}` },
    });
    if (res.status === 401 && retry) {
      this.accessToken = null;
      return this.api(url, opts, false);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      let msg = `Google Drive error ${res.status}`;
      try { msg = JSON.parse(body).error.message || msg; } catch { /* not JSON */ }
      if (res.status === 401) throw new AuthError(msg);
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return res;
  }

  async listFiles({ q, spaces, fields = 'id,name,modifiedTime,createdTime,size', orderBy }) {
    const files = [];
    let pageToken = '';
    do {
      const params = new URLSearchParams({ pageSize: '1000', fields: `nextPageToken,files(${fields})` });
      if (q) params.set('q', q);
      if (spaces) params.set('spaces', spaces);
      if (orderBy) params.set('orderBy', orderBy);
      if (pageToken) params.set('pageToken', pageToken);
      const data = await (await this.api(`${URLS.drive}/files?${params}`)).json();
      files.push(...(data.files || []));
      pageToken = data.nextPageToken || '';
    } while (pageToken);
    return files;
  }

  async download(id) {
    const res = await this.api(`${URLS.drive}/files/${encodeURIComponent(id)}?alt=media`);
    return Buffer.from(await res.arrayBuffer());
  }

  // Creates a file (no id) or replaces its content (id). Uses a resumable
  // session so large backups work; the whole body goes in one request.
  async upload({ id, name, parents, mimeType = 'application/octet-stream', data }) {
    const meta = id ? {} : { name, parents, mimeType };
    const init = await this.api(
      `${URLS.upload}/files${id ? '/' + encodeURIComponent(id) : ''}?uploadType=resumable&fields=id,name,modifiedTime,createdTime`,
      {
        method: id ? 'PATCH' : 'POST',
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': mimeType,
          'X-Upload-Content-Length': String(data.length),
        },
        body: JSON.stringify(meta),
      },
    );
    const location = init.headers.get('location');
    if (!location) throw new Error('Google Drive did not start the upload.');
    const res = await this.api(location, { method: 'PUT', headers: { 'Content-Type': mimeType }, body: data });
    return res.json();
  }

  async createFolder(name) {
    const res = await this.api(`${URLS.drive}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder' }),
    });
    return (await res.json()).id;
  }

  async remove(id) {
    try {
      await this.api(`${URLS.drive}/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch (err) {
      if (err.status !== 404) throw err;
    }
  }

  async revoke() {
    try {
      await request(`${URLS.revoke}?token=${encodeURIComponent(this.account.refreshToken)}`, { method: 'POST' });
    } catch { /* best effort */ }
  }
}

module.exports = { signIn, GoogleAccount, AuthError, OfflineError, SCOPES };
