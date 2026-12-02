import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { inflateRawSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://addons.mozilla.org/api/v5/addons/';
const hash = data => createHash('sha256').update(data).digest('hex');
const requireThat = (condition, message) => {
  if (!condition) { const error = new Error(message); error.safeAmo = true; throw error; }
};

const networkCodes = new Map([
  ['ECONNRESET', 'Verbindung zurueckgesetzt'], ['ECONNREFUSED', 'Verbindung abgelehnt'],
  ['ENOTFOUND', 'DNS-Aufloesung fehlgeschlagen'], ['EAI_AGAIN', 'DNS voruebergehend nicht verfuegbar'],
  ['ETIMEDOUT', 'Verbindungs-Timeout'], ['ENETUNREACH', 'Netzwerk nicht erreichbar'],
  ['EHOSTUNREACH', 'Ziel nicht erreichbar'], ['EPIPE', 'Verbindung unterbrochen'],
  ['UND_ERR_SOCKET', 'Verbindung unterbrochen'], ['UND_ERR_CONNECT_TIMEOUT', 'Verbindungs-Timeout'],
  ['UND_ERR_HEADERS_TIMEOUT', 'Timeout beim Empfang der Header'], ['UND_ERR_BODY_TIMEOUT', 'Timeout beim Empfang der Daten'],
  ['CERT_HAS_EXPIRED', 'TLS-Zertifikat abgelaufen'], ['DEPTH_ZERO_SELF_SIGNED_CERT', 'Selbstsigniertes TLS-Zertifikat'],
  ['SELF_SIGNED_CERT_IN_CHAIN', 'Nicht vertrauenswuerdige TLS-Zertifikatskette'],
  ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'TLS-Zertifikat nicht verifizierbar'],
  ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'TLS-Aussteller nicht vertrauenswuerdig'],
  ['ERR_TLS_CERT_ALTNAME_INVALID', 'TLS-Zertifikat passt nicht zum Server'],
]);
function networkInfo(error) {
  const pending = [error], seen = new Set(), codes = new Set(); let timeout = false;
  while (pending.length && seen.size < 32) {
    const item = pending.shift();
    if (!item || seen.has(item)) continue;
    seen.add(item);
    if (networkCodes.has(item.code)) codes.add(item.code);
    if (item.name === 'TimeoutError') timeout = true;
    if (item.cause) pending.push(item.cause);
    if (Array.isArray(item.errors)) pending.push(...item.errors.slice(0, 16));
  }
  const certificateError = [...codes].some(code => /CERT|SIGNATURE|ISSUER/u.test(code));
  return {
    detail: [...codes].map(code => `${networkCodes.get(code)} (${code})`).join('; ') || (timeout ? 'Zeitlimit der Netzwerkanfrage erreicht' : 'Netzwerkanfrage fehlgeschlagen'),
    transient: !certificateError && (codes.size > 0 || timeout || (error?.name === 'TypeError' && error.message === 'fetch failed')),
  };
}

// Read only ordinary ZIPs; never extract paths onto the filesystem. Mozilla's
// signed XPI may have a ZIP comment and data descriptors, unlike our own ZIPs.
export function readZip(data) {
  let end = data.length - 22;
  const minimum = Math.max(0, data.length - 65557);
  while (end >= minimum &&
    (data.readUInt32LE(end) !== 0x06054b50 || end + 22 + data.readUInt16LE(end + 20) !== data.length)) end--;
  requireThat(end >= minimum && data.length >= 22, 'Keine unterstuetzte ZIP/XPI-Datei.');
  requireThat(data.readUInt16LE(end + 4) === 0 && data.readUInt16LE(end + 6) === 0, 'Mehrteilige ZIP-Datei nicht unterstuetzt.');
  const count = data.readUInt16LE(end + 10), files = new Map();
  let cursor = data.readUInt32LE(end + 16), total = 0;
  requireThat(count !== 65535 && cursor + data.readUInt32LE(end + 12) === end, 'ZIP64 oder ungueltiges ZIP-Verzeichnis.');
  for (let i = 0; i < count; i++) {
    requireThat(cursor + 46 <= end && data.readUInt32LE(cursor) === 0x02014b50, 'Ungueltiger ZIP-Eintrag.');
    const flags = data.readUInt16LE(cursor + 8), method = data.readUInt16LE(cursor + 10);
    const packedSize = data.readUInt32LE(cursor + 20), size = data.readUInt32LE(cursor + 24);
    const length = data.readUInt16LE(cursor + 28), extra = data.readUInt16LE(cursor + 30), comment = data.readUInt16LE(cursor + 32);
    const offset = data.readUInt32LE(cursor + 42);
    requireThat(cursor + 46 + length + extra + comment <= end && offset + 30 <= data.length, 'ZIP-Eintrag ausserhalb der Datei.');
    const name = data.subarray(cursor + 46, cursor + 46 + length).toString('utf8');
    requireThat(!files.has(name) && !name.startsWith('/') && !name.includes('\\') && !name.split('/').includes('..'), 'Ungueltiger oder doppelter ZIP-Pfad.');
    requireThat(!(flags & 1) && [0, 8].includes(method) && size <= 50 * 1024 * 1024, 'Nicht unterstuetzte ZIP-Kompression/Groesse.');
    requireThat(data.readUInt32LE(offset) === 0x04034b50 && data.readUInt16LE(offset + 8) === method, 'Ungueltiger lokaler ZIP-Eintrag.');
    const start = offset + 30 + data.readUInt16LE(offset + 26) + data.readUInt16LE(offset + 28);
    requireThat(start + packedSize <= data.readUInt32LE(end + 16), 'Ungueltige ZIP-Datengrenze.');
    total += size;
    requireThat(total <= 150 * 1024 * 1024, 'Entpacktes Paket ist zu gross.');
    const packed = data.subarray(start, start + packedSize);
    const value = method === 8 ? inflateRawSync(packed, { maxOutputLength: 50 * 1024 * 1024 }) : packed;
    requireThat(value.length === size, 'Ungueltige ZIP-Dateigroesse.');
    files.set(name, value);
    cursor += 46 + length + extra + comment;
  }
  requireThat(cursor === end, 'Ungueltiges ZIP-Verzeichnisende.');
  return files;
}

export function jwt(key, secret, now = Date.now()) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const iat = Math.floor(now / 1000);
  const payload = Buffer.from(JSON.stringify({ iss: key, jti: randomUUID(), iat, exp: iat + 60 })).toString('base64url');
  const body = `${header}.${payload}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

async function boundedBody(response, limit) {
  const chunks = []; let length = 0;
  for await (const chunk of response.body ?? []) {
    length += chunk.length;
    requireThat(length <= limit, 'AMO-Antwort ist zu gross.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export class AmoClient {
  constructor({ key, secret, fetchImpl = fetch, base = API, log = console.log, sleep = delay, retryDelays = [1000, 3000, 8000] }) {
    requireThat(key && secret, 'WEB_EXT_API_KEY und WEB_EXT_API_SECRET fehlen.');
    this.key = key; this.secret = secret; this.fetch = fetchImpl; this.base = new URL(base);
    this.log = log; this.sleep = sleep; this.retryDelays = retryDelays;
  }
  async readWithRetry(context, operation, retry = true) {
    for (let attempt = 0;; attempt++) {
      try { return await operation(); }
      catch (error) {
        if (error.safeAmo) throw error;
        const info = networkInfo(error);
        const transient = error.amoHttp ? [408, 429, 500, 502, 503, 504].includes(error.status) : info.transient;
        const message = error.amoHttp ? error.message : `${context}: ${info.detail}.`;
        if (!retry || !transient || attempt >= this.retryDelays.length) {
          if (error.amoHttp) throw error;
          throw new Error(message + ' Zwischenstand bleibt erhalten; SIGN.cmd erneut starten.', { cause: error });
        }
        const wait = this.retryDelays[attempt];
        this.log(`${message} Neuer Versuch ${attempt + 2}/${this.retryDelays.length + 1} in ${wait / 1000} s.`);
        await this.sleep(wait);
      }
    }
  }
  async request(path, { method = 'GET', body, missing = false } = {}) {
    const url = new URL(path, this.base);
    requireThat(url.origin === this.base.origin && url.pathname.startsWith(this.base.pathname), 'Ungueltige AMO-API-Adresse.');
    const json = body && !(body instanceof FormData);
    if (json) body = JSON.stringify(body);
    return this.readWithRetry(`AMO ${method} ${url.pathname}`, async () => {
      const headers = { Authorization: `JWT ${jwt(this.key, this.secret)}`, Accept: 'application/json', 'User-Agent': 'firefox-codex-mcp-sign' };
      if (json) headers['Content-Type'] = 'application/json';
      const response = await this.fetch(url, { method, body, headers, redirect: 'error', signal: AbortSignal.timeout(120000) });
      if (missing && response.status === 404) { await response.body?.cancel(); return null; }
      if (!response.ok) {
        // Never echo server bodies, which might reflect credentials or JWTs.
        await response.body?.cancel().catch(() => {});
        const error = new Error(`AMO HTTP ${response.status} (${method} ${url.pathname}). Details bitte im AMO-Entwicklerportal pruefen.`);
        error.status = response.status; error.amoHttp = true; throw error;
      }
      const text = (await boundedBody(response, 4 * 1024 * 1024)).toString('utf8');
      try { return JSON.parse(text); }
      catch { requireThat(false, 'AMO liefert keine gueltige JSON-Antwort. SIGN.cmd erneut starten.'); }
    }, method === 'GET');
  }
  async download(file) {
    return this.readWithRetry('XPI-Download', () => this.downloadOnce(file));
  }
  async downloadOnce(file) {
    let url = new URL(file.url);
    for (let redirects = 0; redirects <= 5; redirects++) {
      requireThat(url.protocol === 'https:' && !url.username && !url.password, 'XPI-Download benoetigt HTTPS.');
      const headers = { 'User-Agent': 'firefox-codex-mcp-sign' };
      // CDN redirects must not receive AMO credentials.
      if (url.origin === this.base.origin) headers.Authorization = `JWT ${jwt(this.key, this.secret)}`;
      const response = await this.fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(120000) });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        requireThat(location, 'Download-Weiterleitung ohne Ziel.');
        url = new URL(location, url); continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        const error = new Error(`XPI-Download fehlgeschlagen: HTTP ${response.status}.`);
        error.status = response.status; error.amoHttp = true; throw error;
      }
      const data = await boundedBody(response, 100 * 1024 * 1024);
      const match = /^(sha256|sha512):([a-f0-9]+)$/iu.exec(file.hash ?? '');
      requireThat(match, 'AMO liefert keinen unterstuetzten XPI-Pruefwert.');
      requireThat(createHash(match[1].toLowerCase()).update(data).digest('hex') === match[2].toLowerCase(), 'XPI-Pruefsumme stimmt nicht mit AMO ueberein.');
      return data;
    }
    throw new Error('Zu viele Download-Weiterleitungen.');
  }
}

async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT' && fallback !== undefined) return fallback; throw error; }
}
async function atomicWrite(path, data) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, data, { mode: 0o600, flag: 'wx' }); await rename(temporary, path); }
  finally { await rm(temporary, { force: true }); }
}
function manifestOf(files, name = 'manifest.json') {
  requireThat(files.has(name), `Paket enthaelt ${name} nicht.`);
  return JSON.parse(files.get(name).toString('utf8'));
}
function checkIdentity(manifest, id, version) {
  requireThat(manifest.version === version && manifest.browser_specific_settings?.gecko?.id === id, 'Add-on-ID oder Version im Paket stimmt nicht. Bitte zuerst build.cmd ausfuehren.');
}

export async function sign({ root = ROOT, client, waitMs = 1800000, pollMs = 15000, noWait = false, downloadOnly = false, log = console.log, sleep = delay, now = Date.now } = {}) {
  client ??= new AmoClient({ key: process.env.WEB_EXT_API_KEY, secret: process.env.WEB_EXT_API_SECRET, log, sleep });
  const manifest = await readJson(join(root, 'extension/manifest.json'));
  const version = manifest.version, id = manifest.browser_specific_settings?.gecko?.id;
  requireThat(/^\d+(?:\.\d+){1,3}$/u.test(version) && id, 'Ungueltige Add-on-Version/ID.');
  requireThat((await readJson(join(root, 'package.json'))).version === version, 'Projekt und Erweiterung haben verschiedene Versionen.');
  const directory = join(root, '.local/amo');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const statePath = join(directory, `${version}.json`);
  const state = await readJson(statePath, { id, version });
  requireThat(state.id === id && state.version === version, 'AMO-Zwischenstand passt nicht zum Add-on.');
  const save = () => atomicWrite(statePath, JSON.stringify(state, null, 2) + '\n');
  const addonPath = `addon/${encodeURIComponent(id)}/`;
  const versionPath = `${addonPath}versions/${encodeURIComponent(version)}/`;
  log(`AMO: ${id}, Version ${version}, Kanal unlisted.`);
  // Check the authenticated add-on first: a 404 for the version must never
  // accidentally create a new add-on or conceal an incorrect add-on identity.
  const addon = await client.request(addonPath);
  requireThat(addon.guid === id, 'AMO-Add-on-ID stimmt nicht.');
  let remote = await client.request(versionPath, { missing: true });
  if (!remote) {
    requireThat(!downloadOnly, 'Diese Version ist bei AMO noch nicht eingereicht.');
    const archive = await readFile(join(root, 'dist/firefox-codex-mcp-extension.zip'));
    const source = await readFile(join(root, 'dist/firefox-codex-mcp-source.zip'));
    const files = readZip(archive), sources = readZip(source);
    checkIdentity(manifestOf(files), id, version);
    checkIdentity(manifestOf(sources, 'extension/manifest.json'), id, version);
    requireThat(manifestOf(sources, 'package.json').version === version, 'Quellpaket hat eine andere Version.');
    for (const [name, data] of files) {
      requireThat(!/^META-INF\//iu.test(name), 'Das Upload-ZIP ist bereits signiert.');
      requireThat(data.equals(await readFile(join(root, 'extension', name))), `Build veraltet: ${name}. Bitte build.cmd ausfuehren.`);
      requireThat(sources.get(`extension/${name}`)?.equals(data), `Quellpaket passt nicht zur Erweiterung: ${name}.`);
    }
    for (const name of sources.keys()) requireThat(!/(^|\/)(?:\.local|\.runtime|node_modules|\.git|work)(\/|$)/u.test(name) && !name.startsWith('!'), 'Quellpaket enthaelt lokale/private Dateien.');
    const archiveHash = hash(archive), sourceHash = hash(source);
    requireThat(!state.archiveHash || (state.archiveHash === archiveHash && state.sourceHash === sourceHash), 'Pakete wurden seit dem Upload geaendert. Neue Version verwenden.');
    Object.assign(state, { archiveHash, sourceHash });
    if (!state.uploadUuid) {
      log('Erweiterungs-ZIP hochladen ...');
      const form = new FormData();
      form.set('channel', 'unlisted');
      form.set('upload', new Blob([archive], { type: 'application/zip' }), 'extension.zip');
      const upload = await client.request('upload/', { method: 'POST', body: form });
      requireThat(typeof upload.uuid === 'string' && /^[\da-f-]+$/iu.test(upload.uuid), 'Ungueltige AMO-Upload-ID.');
      state.uploadUuid = upload.uuid; await save();
    } else log('Vorhandenen Upload fortsetzen.');
    const validationDeadline = now() + Math.min(waitMs, 300000);
    for (;;) {
      const upload = await client.request(`upload/${state.uploadUuid}/`);
      requireThat(upload.channel === 'unlisted', 'Upload ist nicht im Kanal unlisted.');
      if (upload.processed) {
        requireThat(upload.valid, 'AMO-Validierung fehlgeschlagen. Pruefbericht im Entwicklerportal ansehen.');
        requireThat(!upload.submitted, 'Upload ist bereits eingereicht. AMO-Status pruefen und SIGN.cmd erneut starten.');
        break;
      }
      if (now() >= validationDeadline) { log('Validierung laeuft noch. SIGN.cmd erneut starten.'); return { pending: true }; }
      log('Auf AMO-Validierung warten ...'); await sleep(Math.min(pollMs, validationDeadline - now()));
    }
    // Multipart version creation uploads the source atomically with the version.
    // Compatibility is subsequently restricted to desktop Firefox.
    const form = new FormData();
    form.set('upload', state.uploadUuid);
    form.set('source', new Blob([source], { type: 'application/zip' }), 'source.zip');
    log('Version mit Quellpaket zur Signierung einreichen ...');
    remote = await client.request(`${addonPath}versions/`, { method: 'POST', body: form });
    state.created = true; await save();
  } else {
    log('Vorhandene AMO-Version gefunden; kein erneuter Upload.');
    // Also recover a process exit between successful POST and saving state.
    if (state.uploadUuid) state.created = true;
  }
  const deadline = now() + (noWait ? 0 : waitMs);
  for (;;) {
    requireThat(remote.version === version && remote.channel === 'unlisted', 'AMO-Version oder Kanal stimmt nicht.');
    requireThat(!remote.is_disabled && remote.file?.status !== 'disabled', 'Version wurde abgelehnt oder deaktiviert. Details im AMO-Entwicklerportal pruefen.');
    if (state.created && !state.compatibilitySet) {
      await client.request(versionPath, { method: 'PATCH', body: { compatibility: ['firefox'] } });
      state.compatibilitySet = true; await save();
    }
    if (remote.file?.status === 'public') {
      log('Signierte XPI herunterladen ...');
      const data = await client.download(remote.file);
      const signed = readZip(data);
      checkIdentity(manifestOf(signed), id, version);
      requireThat(signed.has('META-INF/mozilla.rsa') && signed.get('META-INF/mozilla.rsa').length > 0, 'Download enthaelt keine Mozilla-Signatur; XPI wird nicht gespeichert.');
      if (state.archiveHash) {
        const archive = await readFile(join(root, 'dist/firefox-codex-mcp-extension.zip'));
        requireThat(hash(archive) === state.archiveHash, 'Lokales Upload-ZIP wurde nach dem Einreichen geaendert.');
        const unsigned = readZip(archive);
        for (const [name, bytes] of unsigned) {
          const actual = signed.get(name);
          // AMO reformats manifest.json while signing. Compare parsed JSON for
          // this file only; array ordering and all values must remain equal.
          const matches = actual?.equals(bytes) || (name === 'manifest.json' && actual &&
            isDeepStrictEqual(JSON.parse(bytes.toString('utf8')), JSON.parse(actual.toString('utf8'))));
          requireThat(matches, `Signierte XPI passt nicht zum Upload: ${name}.`);
        }
        for (const name of signed.keys()) requireThat(/^META-INF\//iu.test(name) || unsigned.has(name), `Unerwartete Datei in signierter XPI: ${name}.`);
      }
      const destination = join(root, 'dist', `firefox-codex-mcp-extension-${version}.xpi`);
      await mkdir(dirname(destination), { recursive: true });
      await atomicWrite(destination, data);
      log(`Signierte XPI gespeichert: ${destination}`);
      return { path: destination };
    }
    if (now() >= deadline) { log('Signierung/Pruefung laeuft noch. SIGN.cmd spaeter erneut starten; kein neuer Upload erforderlich.'); return { pending: true }; }
    log(`Auf Freigabe warten (Status: ${remote.file?.status ?? 'in Bearbeitung'}) ...`);
    await sleep(Math.min(pollMs, deadline - now()));
    remote = await client.request(versionPath);
  }
}

export function parseOptions(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--no-wait') options.noWait = true;
    else if (args[i] === '--download-only') options.downloadOnly = true;
    else if (['--wait-ms', '--poll-ms'].includes(args[i])) {
      const key = args[i] === '--wait-ms' ? 'waitMs' : 'pollMs';
      const value = Number(args[++i]);
      requireThat(Number.isSafeInteger(value) && value > 0 && value <= 86400000, 'Ungueltiger Timeout.');
      options[key] = value;
    } else throw new Error(`Unbekannter Parameter: ${args[i]}`);
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  sign(parseOptions(process.argv.slice(2))).then(result => { process.exitCode = result.pending ? 2 : 0; })
    .catch(error => { console.error(`AMO-Signierung fehlgeschlagen: ${error.message}`); process.exitCode = 1; });
}
