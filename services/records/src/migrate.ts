import 'reflect-metadata';
import { fileURLToPath } from 'node:url';
import { loadMigrationConfig, migrate } from '@hub/service-kit';

await migrate(loadMigrationConfig(), fileURLToPath(new URL('../migrations', import.meta.url)));
