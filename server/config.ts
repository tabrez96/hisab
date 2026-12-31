import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

export interface Config {
  publicUrl: string;
  port: number;
  dataDir: string;
  masterKey: Buffer;
  googleClientId: string;
  googleClientSecret: string;
  allowedEmails: Set<string> | null;
  syncMinutes: number;
  backfillDays: number;
  trustProxy: boolean;
  demo: boolean;
}

export function decodeMasterKey(raw: string): Buffer {
  const key = Buffer.from(raw.trim(), 'base64');
  if (key.length !== 32) throw new Error('MASTER_KEY must be 32 random bytes in base64. Make one with: npm run key');
  return key;
}

function readKeyFile(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    throw new Error('The file named by MASTER_KEY_FILE could not be read');
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const demo = env.DEMO === '1';
  if (demo && env.NODE_ENV === 'production') throw new Error('DEMO cannot be used with NODE_ENV=production');
  const need = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set. See .env.example`);
    return value;
  };
  // A wait that is not a number, or is too long for a timer, would make the sync run without a pause.
  const count = (name: string, fallback: number, most: number): number => {
    const value = Number(env[name] || fallback);
    if (!Number.isInteger(value) || value < 1 || value > most) throw new Error(`${name} must be a whole number from 1 to ${most}`);
    return value;
  };
  const port = count('PORT', 8787, 65_535);
  const publicUrl = (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, '');
  if (env.NODE_ENV === 'production' && !publicUrl.startsWith('https://')) {
    throw new Error('PUBLIC_URL must start with https:// in production');
  }
  const allowed = (env.ALLOWED_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return {
    publicUrl,
    port,
    // Demo data is wiped at every start, so a demo never touches DATA_DIR.
    dataDir: demo ? './data/demo' : (env.DATA_DIR ?? './data'),
    // Demo data is throwaway, so its key lives only as long as the process.
    masterKey: demo
      ? randomBytes(32)
      : decodeMasterKey(env.MASTER_KEY_FILE ? readKeyFile(env.MASTER_KEY_FILE) : need('MASTER_KEY')),
    googleClientId: demo ? '' : need('GOOGLE_CLIENT_ID'),
    googleClientSecret: demo ? '' : need('GOOGLE_CLIENT_SECRET'),
    allowedEmails: allowed.length ? new Set(allowed) : null,
    syncMinutes: count('SYNC_MINUTES', 10, 1440),
    backfillDays: count('BACKFILL_DAYS', 180, 3650),
    trustProxy: env.TRUST_PROXY === '1',
    demo,
  };
}
