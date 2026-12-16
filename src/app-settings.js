import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(new URL('../.local/settings.json', import.meta.url));

export function validChromeAppId(value) {
  return value === '' || (typeof value === 'string' && /^[a-p]{32}$/.test(value));
}

export function validRepositoryIds(value) {
  return Array.isArray(value) && value.length <= 1000 && value.every(id => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id));
}

export function createSettingsStore(path = file) {
  return {
    async load() {
      try {
        const saved = JSON.parse(await readFile(path, 'utf8'));
        return {
          chromeAppId: validChromeAppId(saved.chromeAppId) ? saved.chromeAppId : '',
          repositoryIds: validRepositoryIds(saved.repositoryIds) ? saved.repositoryIds : []
        };
      } catch { return { chromeAppId: '', repositoryIds: [] }; }
    },
    async save(changes) {
      const settings = { ...await this.load(), ...changes };
      if (!validChromeAppId(settings.chromeAppId)) throw new Error('Enter the 32-letter Chrome app ID (letters a–p), or leave it empty.');
      if (!validRepositoryIds(settings.repositoryIds)) throw new Error('Repository IDs are invalid.');
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, JSON.stringify(settings), 'utf8');
    }
  };
}

export const settingsStore = createSettingsStore();
