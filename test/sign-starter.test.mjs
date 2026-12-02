import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const windows = process.platform === 'win32';
const project = fileURLToPath(new URL('..', import.meta.url));
const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !['psmodulepath', 'web_ext_api_key', 'web_ext_api_secret'].includes(key.toLowerCase())));

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'firefox-sign-starter-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo O'Brien with spaces"), appdata = join(root, 'appdata'), log = join(root, 'calls.json');
  await mkdir(join(repo, 'scripts'), { recursive: true }); await mkdir(appdata);
  await copyFile(join(project, 'SIGN.ps1'), join(repo, 'SIGN.ps1'));
  await writeFile(join(repo, 'scripts/node-runtime.ps1'), `function Resolve-FirefoxNodeRuntime {
    param([string]$ProjectRoot, [switch]$NoDownload)
    if (-not $NoDownload) { throw 'NoDownload required by fixture.' }
    return [pscustomobject]@{ NodePath = $env:SIGN_TEST_NODE }
  }`);
  await writeFile(join(repo, 'scripts/amo-sign.mjs'), `import {writeFileSync} from 'node:fs';
    writeFileSync(process.env.SIGN_TEST_LOG, JSON.stringify({args:process.argv.slice(2), keyCorrect:process.env.WEB_EXT_API_KEY==='fake issuer', secretCorrect:process.env.WEB_EXT_API_SECRET==='fake secret'}));
    process.exit(Number(process.env.SIGN_TEST_EXIT || 0));
  `);
  return {
    repo, appdata, log,
    run(parameters = [], env = {}, command = null) {
      return spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...(command ? ['-Command', command] : ['-File', join(repo, 'SIGN.ps1'), '-NoDownload', ...parameters])], {
        encoding: 'utf8', windowsHide: true, timeout: 20000,
        env: { ...cleanEnv, LOCALAPPDATA: appdata, SIGN_TEST_NODE: process.execPath, SIGN_TEST_LOG: log, SIGN_TEST_SCRIPT: join(repo, 'SIGN.ps1'), ...env },
      });
    },
  };
}

test('sign starter passes credentials via environment, not command line; forwards flags and pending exit', { skip: !windows }, async t => {
  const f = await fixture(t);
  const result = f.run(['-NoWait', '-DownloadOnly', '-WaitMinutes', '60', '-PollSeconds', '30'], { WEB_EXT_API_KEY: 'fake issuer', WEB_EXT_API_SECRET: 'fake secret', SIGN_TEST_EXIT: '2' });
  assert.equal(result.status, 2, result.stderr || result.stdout);
  const call = JSON.parse(await readFile(f.log, 'utf8'));
  assert.equal(call.keyCorrect, true); assert.equal(call.secretCorrect, true);
  assert.deepEqual(call.args, ['--wait-ms', '3600000', '--poll-ms', '30000', '--download-only', '--no-wait']);
  assert.doesNotMatch(result.stdout + result.stderr + JSON.stringify(call.args), /fake secret/u);
});

test('missing or partial credentials stop before starting Node', { skip: !windows }, async t => {
  const f = await fixture(t);
  for (const env of [{}, { WEB_EXT_API_KEY: 'fake issuer' }]) {
    const result = f.run([], env);
    assert.equal(result.status, 1, result.stderr || result.stdout);
    assert.match(result.stdout, /SetupCredentials/u);
    await assert.rejects(readFile(f.log), { code: 'ENOENT' });
  }
});

test('sign starter decrypts credentials stored outside repository for current Windows user', { skip: !windows }, async t => {
  const f = await fixture(t);
  const result = f.run([], {}, `
    $target = Join-Path $env:LOCALAPPDATA 'FirefoxCodexMcp/amo-credentials.xml';
    New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($target)) -Force | Out-Null;
    $secret = ConvertTo-SecureString 'fake secret' -AsPlainText -Force;
    $credential = New-Object System.Management.Automation.PSCredential('fake issuer', $secret);
    $credential | Export-Clixml -LiteralPath $target;
    & $env:SIGN_TEST_SCRIPT -NoDownload;
    exit $LASTEXITCODE;
  `);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const call = JSON.parse(await readFile(f.log, 'utf8'));
  assert.equal(call.keyCorrect, true); assert.equal(call.secretCorrect, true);
  const stored = await readFile(join(f.appdata, 'FirefoxCodexMcp/amo-credentials.xml'), 'utf8');
  assert.doesNotMatch(stored, /fake secret/u);
  await assert.rejects(readFile(join(f.repo, 'amo-credentials.xml')), { code: 'ENOENT' });
});
