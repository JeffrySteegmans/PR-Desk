import { spawn } from 'node:child_process';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(new URL('../.local/connection.dat', import.meta.url));
const scriptPrefix = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$inputText = [Console]::In.ReadToEnd()
`;
const protectScript = `${scriptPrefix}
$bytes = [System.Text.Encoding]::UTF8.GetBytes($inputText)
$result = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($result))
`;
const unprotectScript = `${scriptPrefix}
$bytes = [Convert]::FromBase64String($inputText)
$result = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($result))
`;

export function protectWithWindows(value, decrypt = false) {
  if (process.platform !== 'win32') throw new Error('Saved connections require Windows user encryption.');
  return new Promise((resolve, reject) => {
    const executable = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-Command', decrypt ? unprotectScript : protectScript], { windowsHide: true });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.resume();
    child.on('error', () => reject(new Error('Windows could not start credential encryption.')));
    child.on('close', code => {
      if (code !== 0 || !output) reject(new Error('Windows could not protect or open the saved connection.'));
      else resolve(output);
    });
    child.stdin.on('error', () => reject(new Error('Could not send data to Windows encryption.')));
    child.stdin.end(value, 'utf8');
  });
}

export function createConnectionStore(path = file) {
return {
  async save(connection) {
    const encrypted = await protectWithWindows(JSON.stringify(connection));
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      await writeFile(temporary, encrypted, { mode: 0o600, flag: 'wx' });
      await rename(temporary, path);
    } finally {
      await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  },
  async load() {
    let encrypted;
    try { encrypted = await readFile(path, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const decrypted = await protectWithWindows(encrypted, true);
    try {
      const connection = JSON.parse(decrypted);
      if (typeof connection.token !== 'string' || typeof connection.organization !== 'string' || typeof connection.project !== 'string') throw new Error();
      return connection;
    } catch { throw new Error('The saved connection is invalid. Connect again.'); }
  },
  async clear() {
    try { await unlink(path); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
};
}

export const connectionStore = createConnectionStore();
