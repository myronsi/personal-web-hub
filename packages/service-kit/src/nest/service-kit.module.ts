import {
  Global,
  Inject,
  Module,
  RequestMethod,
  type DynamicModule,
  type MiddlewareConsumer,
  type NestModule,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type Provider,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { HubAuthGuard } from '../auth/auth.guard.js';
import { TokenIssuer } from '../auth/token-issuer.js';
import { TokenVerifier } from '../auth/token-verifier.js';
import type { EventBus } from '../bus/event-bus.js';
import { PgBossBus } from '../bus/pg-boss-bus.js';
import type { ServiceConfig } from '../config/config.js';
import { EventConsumer } from '../consumer/event-consumer.js';
import { PgDatabase, type Database } from '../db/database.js';
import { databaseHealthCheck, HealthController, type HealthCheck } from '../health/health.js';
import { RequestContextMiddleware } from '../http/request-context.middleware.js';
import { createLogger, PinoNestLogger, type Logger } from '../logging/logger.js';
import { Outbox } from '../outbox/outbox.js';
import { OutboxRelay, type OutboxRelayOptions } from '../outbox/outbox-relay.js';
import { PgOutboxStore } from '../outbox/outbox-store.js';
import { ProblemDetailsFilter } from '../problem/problem.filter.js';
import { DATABASE, EVENT_BUS, HEALTH_CHECKS, LOGGER, SERVICE_CONFIG } from './tokens.js';

export interface ServiceKitModuleOptions {
  config: ServiceConfig;
  /** Extra health checks next to the database check. */
  healthChecks?: (db: Database) => HealthCheck[];
  outbox?: OutboxRelayOptions;
  /** Start the outbox relay and the bus consumers (default true; tests may turn it off). */
  background?: boolean;
}

const MODULE_OPTIONS = Symbol('hub:service-kit-options');

/** Starts and stops the bus, consumers and outbox relay with the application. */
class ServiceKitLifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(
    @Inject(MODULE_OPTIONS) private readonly options: ServiceKitModuleOptions,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(EventConsumer) private readonly consumer: EventConsumer,
    @Inject(OutboxRelay) private readonly relay: OutboxRelay,
    @Inject(DATABASE) private readonly db: Database,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  // Handlers are registered in onModuleInit of the service's providers, which runs first.
  async onApplicationBootstrap(): Promise<void> {
    if (this.options.background === false) {
      return;
    }
    await this.bus.start();
    await this.consumer.attach(this.bus);
    this.relay.start();
    this.logger.info({ subscriptions: this.consumer.eventTypes }, 'service-kit started');
  }

  async onApplicationShutdown(): Promise<void> {
    await this.relay.stop();
    await this.bus.stop();
    await this.db.close();
  }
}

/**
 * Wires a service: config, JSON logger, database, token issuer/verifier, global auth guard,
 * problem+json filter, request-id middleware, /healthz, outbox and its relay, pg-boss bus
 * and the idempotent event consumer. Import it once in the service's root module.
 */
@Global()
@Module({})
export class ServiceKitModule implements NestModule {
  static forRoot(options: ServiceKitModuleOptions): DynamicModule {
    const { config } = options;
    const providers: Provider[] = [
      { provide: MODULE_OPTIONS, useValue: options },
      { provide: SERVICE_CONFIG, useValue: config },
      {
        provide: LOGGER,
        useFactory: () => createLogger({ service: config.service, level: config.logLevel }),
      },
      {
        provide: PinoNestLogger,
        useFactory: (logger: Logger) => new PinoNestLogger(logger),
        inject: [LOGGER],
      },
      {
        provide: DATABASE,
        useFactory: (): Database =>
          new PgDatabase({
            connectionString: config.database.url,
            schema: config.database.schema,
            applicationName: config.service,
          }),
      },
      {
        provide: TokenIssuer,
        useFactory: () => TokenIssuer.create(config.service, config.keys.privateJwk),
      },
      {
        provide: TokenVerifier,
        useFactory: () => TokenVerifier.create(config.service, config.keys.trusted),
      },
      {
        provide: EVENT_BUS,
        useFactory: (logger: Logger): EventBus =>
          new PgBossBus({
            service: config.service,
            logger,
            connectionString: config.bus.url,
            schema: config.bus.schema,
          }),
        inject: [LOGGER],
      },
      { provide: Outbox, useValue: new Outbox(config.service) },
      {
        provide: OutboxRelay,
        useFactory: (db: Database, bus: EventBus, logger: Logger) =>
          new OutboxRelay(new PgOutboxStore(db), bus, logger, options.outbox),
        inject: [DATABASE, EVENT_BUS, LOGGER],
      },
      {
        provide: EventConsumer,
        useFactory: (db: Database, logger: Logger) => new EventConsumer(config.service, db, logger),
        inject: [DATABASE, LOGGER],
      },
      {
        provide: HEALTH_CHECKS,
        useFactory: (db: Database) => [
          databaseHealthCheck(db),
          ...(options.healthChecks?.(db) ?? []),
        ],
        inject: [DATABASE],
      },
      { provide: APP_GUARD, useClass: HubAuthGuard },
      { provide: APP_FILTER, useClass: ProblemDetailsFilter },
      ServiceKitLifecycle,
    ];
    return {
      module: ServiceKitModule,
      controllers: [HealthController],
      providers,
      exports: [
        SERVICE_CONFIG,
        LOGGER,
        PinoNestLogger,
        DATABASE,
        TokenIssuer,
        TokenVerifier,
        EVENT_BUS,
        Outbox,
        OutboxRelay,
        EventConsumer,
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(RequestContextMiddleware)
      .forRoutes({ path: '{*path}', method: RequestMethod.ALL });
  }
}
