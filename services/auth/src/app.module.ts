import { ServiceKitModule, type ServiceKitModuleOptions } from '@hub/service-kit';
import { Module, type DynamicModule } from '@nestjs/common';
import { AccessTokens } from './access-token.js';
import { AuthController } from './auth.controller.js';
import { AuthStore, TOTP_KEY } from './auth.store.js';

export interface AuthModuleOptions extends ServiceKitModuleOptions {
  totpKey: Uint8Array;
}

@Module({})
export class AppModule {
  static register({ totpKey, ...options }: AuthModuleOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [ServiceKitModule.forRoot(options)],
      controllers: [AuthController],
      providers: [
        AuthStore,
        { provide: TOTP_KEY, useValue: totpKey },
        { provide: AccessTokens, useFactory: () => AccessTokens.create(options.config.keys) },
      ],
    };
  }
}
