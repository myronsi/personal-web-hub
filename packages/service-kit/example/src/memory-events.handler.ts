import { EventConsumer } from '@hub/service-kit';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';

/**
 * Marks links to a deleted memory fact as broken instead of deleting them silently.
 * Handlers are registered in onModuleInit; service-kit subscribes them at bootstrap.
 */
@Injectable()
export class MemoryEventsHandler implements OnModuleInit {
  constructor(@Inject(EventConsumer) private readonly consumer: EventConsumer) {}

  onModuleInit(): void {
    this.consumer.on('ai.memory.updated', async (event, tx) => {
      if (event.data.change !== 'deleted') {
        return;
      }
      await tx.query('UPDATE entity_links SET broken = true WHERE target = $1', [
        event.data.factId,
      ]);
    });
  }
}
