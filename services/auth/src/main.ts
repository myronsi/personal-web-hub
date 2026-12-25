import 'reflect-metadata';
import { loadServiceConfig, runService } from '@hub/service-kit';
import { AppModule } from './app.module.js';
import { loadTotpKey } from './totp-key.js';

const config = loadServiceConfig();
const totpKey = loadTotpKey();
await runService(AppModule.register({ config, totpKey }), { config });
