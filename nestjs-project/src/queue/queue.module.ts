import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import queueConfig from '../config/queue.config';

/**
 * BullMQ root connection to Redis (phase-03-videos/TD-03). Shared by the API
 * (producer) and the video worker (consumer). `QUEUE_PREFIX` isolates the key
 * space, so test suites never feed the Compose worker.
 */
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [queueConfig.KEY],
      useFactory: (config: ConfigType<typeof queueConfig>) => ({
        connection: { host: config.host, port: config.port },
        prefix: config.prefix,
      }),
    }),
  ],
  exports: [BullModule],
})
export class QueueModule {}
