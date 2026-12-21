import { ServiceKitModule, type ServiceKitModuleOptions } from '@hub/service-kit';
import { Module, type DynamicModule } from '@nestjs/common';
import { MemoryEventsHandler } from './memory-events.handler.js';
import { RecordsController } from './records.controller.js';

@Module({})
export class AppModule {
  static register(options: ServiceKitModuleOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [ServiceKitModule.forRoot(options)],
      controllers: [RecordsController],
      providers: [MemoryEventsHandler],
    };
  }
}
