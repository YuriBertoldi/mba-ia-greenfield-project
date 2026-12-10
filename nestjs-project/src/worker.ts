import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';

/** Entrypoint of the `video-worker` Compose service (phase-03-videos/TD-04). */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  Logger.log('Video worker is consuming the video-processing queue', 'Worker');
}
void bootstrap();
