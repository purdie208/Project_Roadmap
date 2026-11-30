'use strict';
// Google Drive sync (Workspace account, hidden app folder) and daily backups
// to a personal Google Drive. Tokens are encrypted with Windows DPAPI via
// Electron's safeStorage and never leave this PC except to talk to Google.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { safeStorage } = require('electron');
const { signIn, GoogleAccount, AuthError, OfflineError, SCOPES } = require('./google');
const { mergeStates, syncPayload, sameContent } = require('./merge');
const { normalize } = require('./store');

const EPOCH = '1970-01-01T00:00:00.000Z';
const DATA_NAME = 'roadmap.json';
const IMG_PREFIX = 'img_';
const BACKUP_FOLDER = 'Roadmap Backups';
const KEEP_BACKUPS = 30;
const DAY = 864e5;
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };

// ---------- backup files (shared with Export/Import backup) ----------

function buildBackup(store) {
  const images = {};
  for (const it of store.state.items) {
    for (const im of it.images) {
      const p = path.join(store.imagesDir, im.file);
      if (fs.existsSync(p)) images[im.file] = fs.readFileSync(p).toString('base64');
    }
  }
  return { format: 'roadmap-backup', version: 1, exportedAt: new Date().toISOString(), state: store.state, images };
}

function parseBackup(buf) {
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
  return JSON.parse(buf.toString('utf8'));
}

// A fresh install that hasn't been touched yet: safe to replace with synced data.
function isPristine(state) {
  const all = [...state.categories, ...state.projects, ...state.items];
  return all.every((e) => e._m === EPOCH) && !Object.keys(state.deleted || {}).length && state.items.length <= 1;
}

// Use `remote` as-is, and mark everything only this PC had as deleted so a
// stale copy can never bring it back.
function replaceWith(remote, local) {
  const now = new Date().toISOString();
  const keep = new Set([...remote.categories, ...remote.projects, ...remote.items].map((e) => e.id));
  const deleted = { ...remote.deleted };
  for (const e of [...local.categories, ...local.projects, ...local.items]) if (!keep.has(e.id)) deleted[e.id] = now;
  return { ...remote, deleted, settings: local.settings };
}

// ---------- engine ----------

class SyncEngine {
  constructor({ store, bundledClient, onStatus, applyRemote, askFirstSync }) {
    this.store = store;
    this.file = path.join(store.dir, 'accounts.json');
    this.bundledClient = bundledClient;
    this.onStatus = onStatus;
    this.applyRemote = applyRemote;
    this.askFirstSync = askFirstSync;
    this.cfg = store.readJson('accounts.json', {});
    this.accounts = { sync: null, backup: null };
    this.state = {
      sync: { state: 'off', message: '' },
      backup: { state: 'off', message: '' },
    };
    this.running = null;
    this.again = false;
    this.backingUp = null;
    this.timer = null;
    this.lastRemote = null;
    this.syncedRev = -1;
    for (const kind of ['sync', 'backup']) {
      const acct = this.readAccount(kind);
      if (acct) {
        this.accounts[kind] = this.makeAccount(acct);
        this.state[kind].state = 'idle';
      }
    }
  }

  // ----- config & secrets -----

  client() {
    if (this.bundledClient?.clientId) return { ...this.bundledClient, bundled: true };
    if (this.cfg.client?.clientId) return { ...this.cfg.client, bundled: false };
    return null;
  }

  saveCfg() {
    this.store.writeJson('accounts.json', this.cfg);
  }

  setClient(clientId, clientSecret) {
    this.cfg.client = { clientId: String(clientId).trim(), clientSecret: String(clientSecret).trim() };
    this.saveCfg();
    this.emit();
  }

  encrypt(obj) {
    const json = JSON.stringify(obj);
    if (safeStorage.isEncryptionAvailable()) return { enc: safeStorage.encryptString(json).toString('base64') };
    return { plain: json };
  }

  decrypt(rec) {
    try {
      if (rec?.enc) return JSON.parse(safeStorage.decryptString(Buffer.from(rec.enc, 'base64')));
      if (rec?.plain) return JSON.parse(rec.plain);
    } catch (err) {
      console.error('Could not read saved Google sign-in:', err.message);
    }
    return null;
  }

  readAccount(kind) {
    const acct = this.decrypt(this.cfg[kind]);
    return acct?.refreshToken ? acct : null;
  }

  makeAccount(acct) {
    const c = this.client();
    if (!c) return null;
    return new GoogleAccount({ clientId: c.clientId, clientSecret: c.clientSecret, account: acct });
  }

  // ----- status -----

  status() {
    const c = this.client();
    const meta = this.cfg.meta || {};
    return {
      configured: !!c,
      bundledClient: !!c?.bundled,
      clientId: c && !c.bundled ? c.clientId : '',
      sync: { ...this.state.sync, email: this.accounts.sync?.account.email || '', lastSync: meta.lastSync || null },
      backup: {
        ...this.state.backup,
        email: this.accounts.backup?.account.email || '',
        lastBackup: meta.lastBackup || null,
        folderId: meta.backupFolderId || null,
      },
    };
  }

  emit() {
    this.onStatus?.(this.status());
  }

  setState(kind, state, message = '') {
    this.state[kind] = { state, message };
    this.emit();
  }

  failure(kind, err) {
    if (err instanceof AuthError) this.setState(kind, 'auth', 'Google sign-in expired. Sign in again in Settings.');
    else if (err instanceof OfflineError) this.setState(kind, 'offline', 'Offline. Changes will sync when you reconnect.');
    else this.setState(kind, 'error', err.message || String(err));
    if (!(err instanceof OfflineError)) console.error(`[${kind}]`, err);
  }

  // ----- sign in / out -----

  async signIn(kind, opts = {}) {
    const c = this.client();
    if (!c) throw new Error('Google sync is not set up yet.');
    this.setState(kind, 'signing-in', 'Finish signing in in your browser…');
    try {
      const tok = await signIn({ clientId: c.clientId, clientSecret: c.clientSecret, scopes: SCOPES[kind], ...opts });
      this.cfg[kind] = this.encrypt({ refreshToken: tok.refreshToken, email: tok.email });
      if (kind === 'sync') {
        this.cfg.meta = { ...(this.cfg.meta || {}), lastSync: null, remoteModified: null };
        this.lastRemote = null;
      } else {
        this.cfg.meta = { ...(this.cfg.meta || {}), backupFolderId: null };
      }
      this.saveCfg();
      this.accounts[kind] = new GoogleAccount({ clientId: c.clientId, clientSecret: c.clientSecret, account: { ...tok } });
      this.setState(kind, 'idle');
      if (kind === 'sync') await this.syncNow();
      else await this.backupNow();
      return true;
    } catch (err) {
      this.failure(kind, err);
      throw err;
    }
  }

  async signOut(kind) {
    const acct = this.accounts[kind];
    this.accounts[kind] = null;
    delete this.cfg[kind];
    if (kind === 'sync') this.cfg.meta = { ...(this.cfg.meta || {}), lastSync: null, remoteModified: null };
    else this.cfg.meta = { ...(this.cfg.meta || {}), lastBackup: null, backupFolderId: null };
    this.saveCfg();
    this.setState(kind, 'off');
    await acct?.revoke();
  }

  // ----- sync -----

  schedule(delayMs = 4000) {
    if (!this.accounts.sync) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.syncNow().catch(() => {}), delayMs);
  }

  get dirty() {
    return !!this.accounts.sync && this.store.rev !== this.syncedRev;
  }

  syncNow() {
    if (!this.accounts.sync) return Promise.resolve();
    if (this.running) { this.again = true; return this.running; }
    clearTimeout(this.timer);
    this.running = (async () => {
      do {
        this.again = false;
        await this.syncOnce();
      } while (this.again);
    })().finally(() => { this.running = null; });
    return this.running;
  }

  async syncOnce() {
    const g = this.accounts.sync;
    const meta = (this.cfg.meta ||= {});
    this.setState('sync', 'syncing');
    try {
      const startRev = this.store.rev;
      const files = await g.listFiles({ spaces: 'appDataFolder' });
      const dataFile = files.find((f) => f.name === DATA_NAME);
      const remoteImages = new Map(files.filter((f) => f.name.startsWith(IMG_PREFIX)).map((f) => [f.name.slice(IMG_PREFIX.length), f]));

      let remote = null;
      if (dataFile) {
        if (this.lastRemote && meta.remoteModified === dataFile.modifiedTime) remote = this.lastRemote;
        else remote = normalize(JSON.parse((await g.download(dataFile.id)).toString('utf8')));
      }

      let local = this.store.state;
      let merged = local;
      if (remote) {
        if (!meta.lastSync && !isPristine(local)) {
          const choice = await this.askFirstSync();
          if (choice === 'cancel') {
            await this.signOut('sync');
            return;
          }
          merged = choice === 'replace' ? replaceWith(remote, local) : mergeStates(remote, local);
        } else if (!meta.lastSync) {
          merged = replaceWith(remote, local);
        } else {
          merged = mergeStates(remote, local);
        }
      }

      // Images: upload ones the cloud lacks, download ones this PC lacks.
      const needed = new Set();
      for (const it of merged.items) for (const im of it.images) needed.add(im.file);
      for (const file of needed) {
        const p = path.join(this.store.imagesDir, path.basename(file));
        const here = fs.existsSync(p);
        if (here && !remoteImages.has(file)) {
          const f = await g.upload({
            name: IMG_PREFIX + file, parents: ['appDataFolder'],
            mimeType: MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', data: fs.readFileSync(p),
          });
          remoteImages.set(file, f);
        } else if (!here && remoteImages.has(file)) {
          fs.writeFileSync(p, await g.download(remoteImages.get(file).id));
        }
      }

      // Cloud copy.
      if (!remote || !sameContent(remote, merged)) {
        const body = Buffer.from(JSON.stringify(syncPayload(merged)));
        const f = await g.upload({ id: dataFile?.id, name: DATA_NAME, parents: ['appDataFolder'], mimeType: 'application/json', data: body });
        meta.remoteModified = f.modifiedTime || null;
      } else {
        meta.remoteModified = dataFile.modifiedTime;
      }
      this.lastRemote = normalize(syncPayload(merged));

      // Local copy. The UI may have saved while we were busy, so merge again.
      local = this.store.state;
      if (this.store.rev !== startRev) {
        merged = mergeStates(merged, local);
        this.again = true;
      }
      if (!sameContent(local, merged)) this.applyRemote({ ...merged, settings: local.settings });

      // Remove cloud images nothing refers to any more (after a grace period,
      // in case another PC uploaded them just before its data file).
      const cutoff = Date.now() - 7 * DAY;
      for (const [file, f] of remoteImages) {
        if (!needed.has(file) && Date.parse(f.createdTime || f.modifiedTime || 0) < cutoff) await g.remove(f.id);
      }

      this.syncedRev = this.again ? -1 : this.store.rev;
      meta.lastSync = new Date().toISOString();
      this.saveCfg();
      this.setState('sync', 'idle');
    } catch (err) {
      this.again = false;
      this.failure('sync', err);
    }
  }

  // ----- personal backups -----

  async backupFolder(g) {
    const meta = (this.cfg.meta ||= {});
    const found = await g.listFiles({
      q: `name='${BACKUP_FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false`,
      fields: 'id,name',
    });
    const id = found[0]?.id || (await g.createFolder(BACKUP_FOLDER));
    if (meta.backupFolderId !== id) { meta.backupFolderId = id; this.saveCfg(); }
    return id;
  }

  backupNow() {
    const g = this.accounts.backup;
    if (!g) return Promise.resolve(null);
    if (this.backingUp) return this.backingUp;
    this.backingUp = (async () => {
      this.setState('backup', 'syncing', 'Backing up…');
      try {
        this.store.flush();
        const folder = await this.backupFolder(g);
        const stamp = new Date().toISOString().replace(/:\d\d\.\d+Z$/, '').replace('T', '_').replace(':', '');
        const data = zlib.gzipSync(Buffer.from(JSON.stringify(buildBackup(this.store))));
        await g.upload({ name: `roadmap-backup-${stamp}.json.gz`, parents: [folder], mimeType: 'application/gzip', data });

        const old = (await g.listFiles({ q: `'${folder}' in parents and trashed=false`, orderBy: 'createdTime desc', fields: 'id,name,createdTime' }))
          .filter((f) => f.name.startsWith('roadmap-backup-'));
        for (const f of old.slice(KEEP_BACKUPS)) await g.remove(f.id);

        this.cfg.meta.lastBackup = new Date().toISOString();
        this.saveCfg();
        this.setState('backup', 'idle');
        return true;
      } catch (err) {
        this.failure('backup', err);
        return false;
      } finally {
        this.backingUp = null;
      }
    })();
    return this.backingUp;
  }

  maybeAutoBackup() {
    if (!this.accounts.backup || !this.store.state.settings.autoBackup) return;
    const last = Date.parse(this.cfg.meta?.lastBackup || 0) || 0;
    if (Date.now() - last > DAY) this.backupNow();
  }
}

module.exports = { SyncEngine, buildBackup, parseBackup };
