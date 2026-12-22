import 'reflect-metadata';
import { fileURLToPath } from 'node:url';
import { loadServiceConfig, runService } from '@hub/service-kit';
import { AppModule } from './app.module.js';

const config = loadServiceConfig();
await runService(AppModule.register({ config }), {
  config,
  migrationsDir: fileURLToPath(new URL('../migrations', import.meta.url)),
});
