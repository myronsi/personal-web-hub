import 'reflect-metadata';
import { loadServiceConfig, runService } from '@hub/service-kit';
import { AppModule } from './app.module.js';

const config = loadServiceConfig();
await runService(AppModule.register({ config }), { config });
