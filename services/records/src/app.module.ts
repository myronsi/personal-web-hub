import { ServiceKitModule, type ServiceKitModuleOptions } from '@hub/service-kit';
import { Module, type DynamicModule } from '@nestjs/common';
import { NotesController } from './notes.controller.js';
import { NotesStore } from './notes.store.js';

@Module({})
export class AppModule {
  static register(options: ServiceKitModuleOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [ServiceKitModule.forRoot(options)],
      controllers: [NotesController],
      providers: [NotesStore],
    };
  }
}
