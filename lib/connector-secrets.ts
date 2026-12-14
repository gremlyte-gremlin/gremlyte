import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { linkSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, getDb } from './db.ts';

function key(create: boolean): Buffer {
  const fromEnv = process.env.GREMLYTE_SECRET_KEY;
  if (fromEnv) {
    const decoded = Buffer.from(fromEnv, 'base64url');
    if (decoded.length !== 32 || decoded.toString('base64url') !== fromEnv) throw new Error('GREMLYTE_SECRET_KEY must contain 32 base64url-encoded bytes.');
    return decoded;
  }
  const path = join(DATA_DIR, 'secret.key');
  try { return readKey(path); } catch (error) { if (!create || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  if (getDb().prepare('SELECT 1 FROM connectors WHERE secrets_enc IS NOT NULL').get()) {
    // A concurrent writer may just have created the key. Otherwise restore it, never regenerate it.
    return readKey(path);
  }
  // Publish only a fully written key and never overwrite one created by another process.
  const temporary = path + '.' + randomBytes(16).toString('hex');
  writeFileSync(temporary, randomBytes(32), { flag: 'wx', mode: 0o600 });
  try { linkSync(temporary, path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally { unlinkSync(temporary); }
  return readKey(path);
}

function readKey(path: string): Buffer {
  const secret = readFileSync(path);
  if (secret.length !== 32) throw new Error('Invalid connector key file.');
  return secret;
}

export type Secrets = { token?: string; bearer?: string };

export function encryptSecrets(id: string, value: Secrets): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(true), iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(id));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return ['v1', ...[iv, cipher.getAuthTag(), ciphertext].map(b => b.toString('base64url'))].join('.');
}

export function decryptSecrets(id: string, value: string): Secrets {
  const parts = value.split('.');
  const [iv, tag, ciphertext] = parts.slice(1).map(part => Buffer.from(part, 'base64url'));
  if (parts[0] !== 'v1' || parts.length !== 4 || iv?.length !== 12 || tag?.length !== 16 || !ciphertext?.length ||
      ![iv, tag, ciphertext].every((b, i) => b.toString('base64url') === parts[i + 1])) throw new Error('Invalid encrypted connector secret.');
  const decipher = createDecipheriv('aes-256-gcm', key(false), iv, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(id));
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')) as Secrets;
}
