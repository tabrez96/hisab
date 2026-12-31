import { rmSync } from 'node:fs';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { Store } from './db.ts';
import { DemoMailbox, demoUser } from './demo.ts';
import { errorFields, log } from './log.ts';
import { Syncer } from './sync.ts';

let config;
try {
  config = loadConfig();
} catch (error) {
  // Settings mistakes only: these messages name a setting, never its value.
  console.error((error as Error).message);
  process.exit(1);
}
if (config.demo) rmSync(config.dataDir, { recursive: true, force: true });
const store = new Store(config.dataDir, config.masterKey);
const syncer = config.demo ? new Syncer(config, store, async () => new DemoMailbox()) : new Syncer(config, store);
const app = await buildApp({ config, store, syncer, ...(config.demo && { demoLogin: () => demoUser(store, syncer), revokeToken: async () => true }) });
await app.listen({ port: config.port, host: '0.0.0.0' });
syncer.start();
log('started', { port: config.port, demo: config.demo });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    try {
      await app.close();
      await syncer.close();
      store.close();
    } catch (error) {
      log('stop_failed', errorFields(error));
    }
    process.exit(0);
  });
}
