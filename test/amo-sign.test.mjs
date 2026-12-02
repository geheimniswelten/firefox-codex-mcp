import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zip } from '../scripts/package-zip.mjs';
import { AmoClient, jwt, parseOptions, readZip, sign } from '../scripts/amo-sign.mjs';

const id = 'firefox-codex-mcp@local.invalid', version = '1.0.10';
const manifest = { version, browser_specific_settings: { gecko: { id } } };
const manifestBytes = Buffer.from(JSON.stringify(manifest));
const unsignedFiles = [{ name: 'manifest.json', data: manifestBytes }, { name: 'core.js', data: Buffer.from('const version = "1.0.10";') }];
const signedFiles = [...unsignedFiles, { name: 'META-INF/mozilla.rsa', data: Buffer.from('test signature marker') }];
const xpi = zip(signedFiles);
const remote = (status = 'unreviewed', overrides = {}) => ({ id: 4321, version, channel: 'unlisted', file: { status, url: 'https://addons.mozilla.org/file/1/test.xpi', hash: 'sha256:' + createHash('sha256').update(xpi).digest('hex') }, ...overrides });

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'firefox-amo-sign-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'extension')); await mkdir(join(root, 'dist'));
  for (const file of unsignedFiles) await writeFile(join(root, 'extension', file.name), file.data);
  await writeFile(join(root, 'package.json'), JSON.stringify({ version }));
  await writeFile(join(root, 'dist/firefox-codex-mcp-extension.zip'), zip(unsignedFiles));
  await writeFile(join(root, 'dist/firefox-codex-mcp-source.zip'), zip([
    ...unsignedFiles.map(file => ({ ...file, name: `extension/${file.name}` })),
    { name: 'package.json', data: Buffer.from(JSON.stringify({ version })) },
  ]));
  return root;
}

function mockClient({ existing = null, statuses = ['public'], validation = [{ processed: true, valid: true, channel: 'unlisted' }], download = xpi } = {}) {
  const calls = []; let current = existing, vi = 0, si = 0;
  return {
    calls,
    async request(path, options = {}) {
      calls.push({ path, ...options });
      if (path.endsWith(encodeURIComponent(id) + '/')) return { guid: id };
      if (path === 'upload/' && options.method === 'POST') return { uuid: 'abcd-1234' };
      if (path.startsWith('upload/')) return validation[Math.min(vi++, validation.length - 1)];
      if (path.endsWith('/versions/') && options.method === 'POST') { current = remote(); return current; }
      if (options.method === 'PATCH') return current;
      if (current) { current = remote(statuses[Math.min(si++, statuses.length - 1)]); return current; }
      return null;
    },
    async download(file) { calls.push({ download: file }); return download; },
  };
}

test('AMO JWT uses HS256, fresh nonce and a short expiry', () => {
  const value = jwt('issuer', 'test secret', 1234567890000);
  const [header, payload, signature] = value.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { alg: 'HS256', typ: 'JWT' });
  const claims = JSON.parse(Buffer.from(payload, 'base64url'));
  assert.equal(claims.iss, 'issuer'); assert.equal(claims.iat, 1234567890); assert.equal(claims.exp, claims.iat + 60);
  assert.equal(signature, createHmac('sha256', 'test secret').update(`${header}.${payload}`).digest('base64url'));
  assert.notEqual(jwt('issuer', 'test secret', 1234567890000), value);
});

test('ZIP reader accepts signed ZIP comments, rejects corrupt/duplicate/traversal entries', () => {
  const archive = Buffer.from(xpi); archive.writeUInt16LE(4, archive.length - 2);
  assert.equal(readZip(Buffer.concat([archive, Buffer.from('note')])).size, 3);
  for (const data of [Buffer.alloc(0), Buffer.alloc(70000), zip([{ name: '../secret', data: Buffer.alloc(0) }]), zip([unsignedFiles[0], unsignedFiles[0]])]) {
    assert.throws(() => readZip(data));
  }
});

test('uploads only unlisted, includes source, waits and writes release-compatible signed filename', async t => {
  const root = await fixture(t), client = mockClient();
  const result = await sign({ root, client, pollMs: 1, log: () => {}, sleep: async () => {} });
  assert.equal(result.path, join(root, 'dist/firefox-codex-mcp-extension-1.0.10.xpi'));
  assert.deepEqual(await readFile(result.path), xpi);
  const upload = client.calls.find(call => call.path === 'upload/' && call.method === 'POST');
  assert.equal(upload.body.get('channel'), 'unlisted');
  const submission = client.calls.find(call => call.path.endsWith('/versions/') && call.method === 'POST');
  assert.equal(submission.body.get('upload'), 'abcd-1234');
  assert.equal(submission.body.get('source').name, 'source.zip');
  assert.deepEqual(client.calls.find(call => call.method === 'PATCH').body.compatibility, ['firefox']);
});

test('manual submission resumes without upload, including DownloadOnly', async t => {
  const root = await fixture(t), client = mockClient({ existing: remote('public') });
  await sign({ root, client, downloadOnly: true, log: () => {} });
  assert.equal(client.calls.filter(call => call.method).length, 0);
  assert.equal(client.calls.filter(call => call.download).length, 1);
});

test('pending approval returns resumable status; next invocation never resubmits', async t => {
  const root = await fixture(t), first = mockClient({ statuses: ['unreviewed'] });
  assert.deepEqual(await sign({ root, client: first, noWait: true, log: () => {} }), { pending: true });
  const second = mockClient({ existing: remote('public') });
  await sign({ root, client: second, log: () => {} });
  assert.equal(second.calls.filter(call => call.method === 'POST').length, 0);
});

test('interrupted validation preserves upload UUID for retry', async t => {
  const root = await fixture(t), first = mockClient({ validation: [{ processed: false, channel: 'unlisted' }] });
  let time = 0;
  assert.deepEqual(await sign({ root, client: first, waitMs: 2, now: () => time, sleep: async ms => { time += ms; }, log: () => {} }), { pending: true });
  const second = mockClient();
  await sign({ root, client: second, pollMs: 1, sleep: async () => {}, log: () => {} });
  assert.equal(second.calls.filter(call => call.path === 'upload/' && call.method === 'POST').length, 0);
});

test('validation failure never creates a version', async t => {
  const root = await fixture(t), client = mockClient({ validation: [{ processed: true, valid: false, channel: 'unlisted' }] });
  await assert.rejects(sign({ root, client, log: () => {} }), /Validierung fehlgeschlagen/u);
  assert.equal(client.calls.filter(call => call.path.endsWith('/versions/') && call.method === 'POST').length, 0);
});

test('rejects stale packages before any upload', async t => {
  const root = await fixture(t), client = mockClient();
  await writeFile(join(root, 'extension/core.js'), 'changed');
  await assert.rejects(sign({ root, client, log: () => {} }), /Build veraltet/u);
  assert.equal(client.calls.filter(call => call.method === 'POST').length, 0);
});

test('changed packages after an interrupted upload cannot reuse its UUID', async t => {
  const root = await fixture(t), first = mockClient({ validation: [{ processed: false, channel: 'unlisted' }] });
  let time = 0;
  await sign({ root, client: first, waitMs: 1, now: () => time, sleep: async ms => { time += ms; }, log: () => {} });
  const source = join(root, 'dist/firefox-codex-mcp-source.zip');
  // Same version and extension, but a new source archive.
  const files = readZip(await readFile(source));
  files.set('README.md', Buffer.from('changed source'));
  await writeFile(source, zip([...files].map(([name, data]) => ({ name, data }))));
  const second = mockClient();
  await assert.rejects(sign({ root, client: second, log: () => {} }), /seit dem Upload geaendert/u);
  assert.equal(second.calls.filter(call => call.method === 'POST').length, 0);
});

test('own signed downloads must match the submitted extension contents', async t => {
  const root = await fixture(t), first = mockClient({ statuses: ['unreviewed'] });
  await sign({ root, client: first, noWait: true, log: () => {} });
  const changed = signedFiles.map(file => file.name === 'core.js' ? { ...file, data: Buffer.from('wrong contents') } : file);
  const second = mockClient({ existing: remote('public'), download: zip(changed) });
  await assert.rejects(sign({ root, client: second, log: () => {} }), /passt nicht zum Upload/u);
  await assert.rejects(readFile(join(root, `dist/firefox-codex-mcp-extension-${version}.xpi`)), { code: 'ENOENT' });
});

test('accepts AMO manifest formatting and object-key reordering without changing uploaded bytes', async t => {
  const root = await fixture(t), first = mockClient({ statuses: ['unreviewed'] });
  await sign({ root, client: first, noWait: true, log: () => {} });
  const uploadPath = join(root, 'dist/firefox-codex-mcp-extension.zip');
  const originalZip = await readFile(uploadPath);
  const reordered = { browser_specific_settings: manifest.browser_specific_settings, version };
  const formatted = Buffer.from(JSON.stringify(reordered, null, 2).replaceAll('\n', '\r\n') + '\r\n');
  const signed = zip(signedFiles.map(file => file.name === 'manifest.json' ? { ...file, data: formatted } : file));
  const second = mockClient({ existing: remote('public'), download: signed });
  const result = await sign({ root, client: second, log: () => {} });
  assert.deepEqual(await readFile(result.path), signed);
  assert.deepEqual(await readFile(uploadPath), originalZip);
});

for (const [description, change] of [
  ['extra permission', value => { value.permissions = ['<all_urls>']; }],
  ['changed background script', value => { value.background = { scripts: ['unexpected.js'] }; }],
  ['changed nested value', value => { value.browser_specific_settings.gecko.strict_min_version = '1.0'; }],
]) {
  test(`rejects manifest with ${description} despite valid ID and version`, async t => {
    const root = await fixture(t), first = mockClient({ statuses: ['unreviewed'] });
    await sign({ root, client: first, noWait: true, log: () => {} });
    const changed = structuredClone(manifest); change(changed);
    const signed = zip(signedFiles.map(file => file.name === 'manifest.json' ? { ...file, data: Buffer.from(JSON.stringify(changed, null, 2)) } : file));
    const second = mockClient({ existing: remote('public'), download: signed });
    await assert.rejects(sign({ root, client: second, log: () => {} }), /passt nicht zum Upload: manifest.json/u);
    await assert.rejects(readFile(join(root, `dist/firefox-codex-mcp-extension-${version}.xpi`)), { code: 'ENOENT' });
  });
}

for (const [description, entry, data, pattern] of [
  ['wrong version', 'manifest.json', Buffer.from(JSON.stringify({ ...manifest, version: '1.0.9' })), /Version/u],
  ['unsigned ZIP instead of XPI', 'META-INF/mozilla.rsa', null, /Mozilla-Signatur/u],
]) {
  test(`refuses ${description} without overwriting an existing XPI`, async t => {
    const root = await fixture(t);
    const destination = join(root, 'dist/firefox-codex-mcp-extension-1.0.10.xpi');
    await writeFile(destination, 'keep existing');
    const files = signedFiles.filter(file => file.name !== entry);
    if (data) files.push({ name: entry, data });
    const client = mockClient({ existing: remote('public'), download: zip(files) });
    await assert.rejects(sign({ root, client, log: () => {} }), pattern);
    assert.equal(await readFile(destination, 'utf8'), 'keep existing');
  });
}

test('DownloadOnly never creates an absent version; rejected and listed versions stop', async t => {
  const root = await fixture(t), client = mockClient();
  await assert.rejects(sign({ root, client, downloadOnly: true, log: () => {} }), /noch nicht eingereicht/u);
  for (const value of [remote('disabled'), remote('public', { channel: 'listed' })]) {
    const rejection = { request: async path => path.endsWith(encodeURIComponent(id) + '/') ? { guid: id } : value };
    await assert.rejects(sign({ root, client: rejection, log: () => {} }), /abgelehnt|Kanal/u);
  }
});

test('API authentication does not follow redirects or echo reflected secrets on errors', async () => {
  const client = new AmoClient({ key: 'test key', secret: 'private secret', fetchImpl: async (url, options) => {
    assert.equal(options.redirect, 'error'); assert.match(options.headers.Authorization, /^JWT /u);
    return new Response('private secret JWT token', { status: 401 });
  } });
  await assert.rejects(client.request('addon/test/'), error => /HTTP 401/u.test(error.message) && !/private secret|JWT token/u.test(error.message));
  await assert.rejects(client.request('https://attacker.invalid/api/'), /API-Adresse/u);
});

test('XPI download follows HTTPS redirects without credentials on CDN and checks checksum', async () => {
  const calls = [];
  const client = new AmoClient({ key: 'key', secret: 'secret', fetchImpl: async (url, options) => {
    calls.push(options);
    if (calls.length === 1) return new Response(null, { status: 302, headers: { location: 'https://addons.cdn.mozilla.net/test.xpi' } });
    return new Response(xpi);
  } });
  assert.deepEqual(await client.download(remote('public').file), xpi);
  assert.ok(calls[0].headers.Authorization); assert.equal(calls[1].headers.Authorization, undefined);
  await assert.rejects(client.download({ ...remote('public').file, hash: 'sha256:deadbeef' }), /Pruefsumme/u);
  await assert.rejects(client.download({ ...remote('public').file, url: 'http://example.com/test.xpi' }), /HTTPS/u);
});

test('CLI rejects unknown parameters and invalid durations', () => {
  assert.deepEqual(parseOptions(['--no-wait', '--download-only', '--wait-ms', '10']), { noWait: true, downloadOnly: true, waitMs: 10 });
  for (const args of [['--wait-ms', 'NaN'], ['--poll-ms', '-1'], ['--api-secret', 'secret']]) assert.throws(() => parseOptions(args));
});

const fetchFailure = (code = 'ECONNRESET') => new TypeError('fetch failed', { cause: Object.assign(new Error('private response information'), { code }) });

test('GET retries network and HTTP 503 errors with backoff and a fresh JWT', async () => {
  const waits = [], messages = [], tokens = []; let attempts = 0;
  const client = new AmoClient({ key: 'key', secret: 'secret', sleep: async ms => waits.push(ms), log: text => messages.push(text), fetchImpl: async (url, options) => {
    tokens.push(options.headers.Authorization); attempts++;
    if (attempts === 1) throw fetchFailure();
    if (attempts === 2) return new Response('private server response', { status: 503 });
    return Response.json({ valid: true });
  } });
  assert.deepEqual(await client.request('upload/abcd/'), { valid: true });
  assert.deepEqual(waits, [1000, 3000]);
  assert.equal(new Set(tokens).size, 3);
  assert.match(messages[0], /ECONNRESET/u); assert.match(messages[1], /HTTP 503/u);
  assert.doesNotMatch(messages.join('\n'), /private|JWT/u);
});

test('GET retries a dropped response body, not just connection establishment', async () => {
  let attempts = 0;
  const client = new AmoClient({ key: 'key', secret: 'secret', sleep: async () => {}, log: () => {}, fetchImpl: async () => {
    if (++attempts > 1) return Response.json({ recovered: true });
    return new Response(new ReadableStream({ start(controller) { controller.error(fetchFailure('UND_ERR_SOCKET')); } }));
  } });
  assert.deepEqual(await client.request('upload/abcd/'), { recovered: true });
  assert.equal(attempts, 2);
});

test('GET exhausted retries reports nested Node network cause and preserves safe diagnostics', async () => {
  let attempts = 0;
  const client = new AmoClient({ key: 'key', secret: 'secret', sleep: async () => {}, log: () => {}, fetchImpl: async () => {
    attempts++;
    throw new TypeError('fetch failed', { cause: new AggregateError([Object.assign(new Error('private secret'), { code: 'ETIMEDOUT' })]) });
  } });
  await assert.rejects(client.request('upload/abcd/'), error => /ETIMEDOUT/u.test(error.message) && /SIGN.cmd erneut/u.test(error.message) && !/private secret/u.test(error.message));
  assert.equal(attempts, 4);
});

for (const method of ['POST', 'PATCH']) {
  test(`${method} is never blindly repeated after network or HTTP failure`, async () => {
    for (const failure of [() => { throw fetchFailure(); }, () => new Response(null, { status: 503 })]) {
      let attempts = 0;
      const client = new AmoClient({ key: 'key', secret: 'secret', sleep: async () => assert.fail('must not retry'), fetchImpl: async () => { attempts++; return failure(); } });
      await assert.rejects(client.request('upload/', { method, body: { upload: 'abcd' } }));
      assert.equal(attempts, 1);
    }
  });
}

test('certificate errors and authentication failures do not trigger retry or TLS bypass', async () => {
  for (const failure of [() => { throw fetchFailure('CERT_HAS_EXPIRED'); }, () => new Response('private secret', { status: 401 })]) {
    let attempts = 0;
    const client = new AmoClient({ key: 'key', secret: 'secret', sleep: async () => assert.fail('must not retry'), fetchImpl: async () => { attempts++; return failure(); } });
    await assert.rejects(client.request('addon/test/'), error => /CERT_HAS_EXPIRED|HTTP 401/u.test(error.message));
    assert.equal(attempts, 1);
  }
});

test('download retries after a network interruption without forwarding credentials to CDN', async () => {
  const calls = [], waits = []; let cdnAttempts = 0;
  const client = new AmoClient({ key: 'key', secret: 'secret', sleep: async ms => waits.push(ms), log: () => {}, fetchImpl: async (url, options) => {
    calls.push({ origin: url.origin, headers: options.headers });
    if (url.origin === 'https://addons.mozilla.org') return new Response(null, { status: 302, headers: { location: 'https://addons.cdn.mozilla.net/file.xpi' } });
    if (++cdnAttempts === 1) throw fetchFailure();
    return new Response(xpi);
  } });
  assert.deepEqual(await client.download(remote('public').file), xpi);
  assert.deepEqual(waits, [1000]);
  for (const call of calls.filter(call => call.origin !== 'https://addons.mozilla.org')) assert.equal(call.headers.Authorization, undefined);
});
