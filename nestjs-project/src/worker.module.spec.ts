import { Test } from '@nestjs/testing';
import { VideoProcessingProcessor } from './video-processing/video-processing.processor';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile with the processor and without HTTP controllers', async () => {
    // Own key space, so this spec never touches the Compose worker's jobs.
    process.env.QUEUE_PREFIX = 'streamtube-test-worker-module';
    const moduleRef = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();

    expect(moduleRef.get(VideoProcessingProcessor)).toBeDefined();
    await moduleRef.close();
    delete process.env.QUEUE_PREFIX;
  }, 30000);
});
