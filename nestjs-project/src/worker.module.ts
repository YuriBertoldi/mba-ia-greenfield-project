import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { configModuleOptions } from './config/config-module.options';
import databaseConfig from './config/database.config';
import { typeOrmOptionsFactory } from './database/typeorm-options.factory';
import { UsersModule } from './users/users.module';
import { VideoProcessingModule } from './video-processing/video-processing.module';

/** Root module of the `video-worker` process: no HTTP, no auth. */
@Module({
  imports: [
    ConfigModule.forRoot(configModuleOptions),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [databaseConfig.KEY],
      useFactory: typeOrmOptionsFactory,
    }),
    // `autoLoadEntities` needs the whole relation graph: Video → Channel → User.
    UsersModule,
    VideoProcessingModule,
  ],
})
export class WorkerModule {}
