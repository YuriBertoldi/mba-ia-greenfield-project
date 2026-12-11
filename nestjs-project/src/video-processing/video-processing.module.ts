import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { QueueModule } from '../queue/queue.module';
import { StorageModule } from '../storage/storage.module';
import { VIDEO_PROCESSING_QUEUE } from '../videos/video-processing.constants';
import { VideosModule } from '../videos/videos.module';
import { VideoProcessingProcessor } from './video-processing.processor';

/** Consumer side of the `video-processing` queue — imported only by `WorkerModule`. */
@Module({
  imports: [
    QueueModule,
    BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
    StorageModule,
    MediaModule,
    VideosModule,
  ],
  providers: [VideoProcessingProcessor],
})
export class VideoProcessingModule {}
