import { getQueueToken, BullModule } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import queueConfig from '../config/queue.config';
import { QueueModule } from './queue.module';

describe('QueueModule', () => {
  it('should compile and apply the configured key prefix to queues', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        QueueModule,
        BullModule.registerQueue({ name: 'queue-module-spec' }),
      ],
    }).compile();

    const queue = moduleRef.get<Queue>(getQueueToken('queue-module-spec'));

    expect(queue.opts.prefix).toBe(process.env.QUEUE_PREFIX ?? 'streamtube');
    await moduleRef.close();
  });
});
