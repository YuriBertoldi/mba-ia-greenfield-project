import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { VideoStatus } from '../video-status.enum';
import { Video } from './video.entity';

const TEN_GIB = 10 * 1024 ** 3;

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;
  let counter = 0;

  beforeAll(async () => {
    dataSource = createTestDataSource(
      [User, Channel, RefreshToken, VerificationToken, Video],
      { synchronize: false },
    );
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function createChannel(): Promise<Channel> {
    counter += 1;
    const user = await userRepository.save(
      userRepository.create({
        email: `video_owner_${counter}@example.com`,
        password: 'hashed',
      }),
    );
    return channelRepository.save(
      channelRepository.create({
        name: `owner${counter}`,
        nickname: `owner${counter}`,
        user_id: user.id,
      }),
    );
  }

  function buildVideo(channelId: string, publicId: string): Video {
    return videoRepository.create({
      public_id: publicId,
      channel_id: channelId,
      title: 'My video',
      original_file_name: 'my-video.mp4',
      content_type: 'video/mp4',
      size_bytes: 1024,
      storage_key: `videos/${publicId}/original`,
    });
  }

  it('should default status to draft', async () => {
    const channel = await createChannel();

    const saved = await videoRepository.save(
      buildVideo(channel.id, 'aaaaaaaaaaa'),
    );
    const reloaded = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(reloaded.status).toBe(VideoStatus.DRAFT);
  });

  it('should enforce a unique public_id', async () => {
    const channel = await createChannel();
    await videoRepository.save(buildVideo(channel.id, 'bbbbbbbbbbb'));

    await expect(
      videoRepository.save(buildVideo(channel.id, 'bbbbbbbbbbb')),
    ).rejects.toThrow(QueryFailedError);
  });

  it('should read a 10GiB size_bytes back as a number', async () => {
    const channel = await createChannel();
    const video = buildVideo(channel.id, 'ccccccccccc');
    video.size_bytes = TEN_GIB;

    const saved = await videoRepository.save(video);
    const reloaded = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(reloaded.size_bytes).toBe(TEN_GIB);
  });

  it('should cascade-delete videos when the channel is deleted', async () => {
    const channel = await createChannel();
    await videoRepository.save(buildVideo(channel.id, 'ddddddddddd'));

    await channelRepository.delete(channel.id);

    expect(await videoRepository.count()).toBe(0);
  });
});
