import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import * as publicIdUtil from './public-id.util';
import { VideoStatus } from './video-status.enum';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration)', () => {
  let dataSource: DataSource;
  let service: VideosService;
  let counter = 0;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES, { synchronize: false });
    await dataSource.initialize();
    service = new VideosService(dataSource.getRepository(Video));
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    jest.restoreAllMocks();
  });

  async function createChannel(): Promise<{ channel: Channel; user: User }> {
    counter += 1;
    const user = await dataSource.getRepository(User).save({
      email: `videos_svc_${counter}@example.com`,
      password: 'hashed',
    });
    const channel = await dataSource.getRepository(Channel).save({
      name: `vs${counter}`,
      nickname: `vs${counter}`,
      user_id: user.id,
    });
    return { channel, user };
  }

  function draftInput(channelId: string) {
    return {
      channelId,
      fileName: 'Minhas Férias.final.mp4',
      fileSize: 10 * 1024 ** 3,
      contentType: 'video/mp4',
    };
  }

  it('should persist a draft with the derived title and storage key', async () => {
    const { channel } = await createChannel();

    const video = await service.createDraft(draftInput(channel.id));
    const stored = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: video.id });

    expect(stored.status).toBe(VideoStatus.DRAFT);
    expect(stored.title).toBe('Minhas Férias.final');
    expect(stored.size_bytes).toBe(10 * 1024 ** 3);
    expect(stored.storage_key).toBe(`videos/${stored.public_id}/original`);
  });

  it('should retry with a second id when the first already exists in the DB', async () => {
    const { channel } = await createChannel();
    const spy = jest.spyOn(publicIdUtil, 'generatePublicId');
    spy.mockReturnValueOnce('EXISTING000');
    const first = await service.createDraft(draftInput(channel.id));
    spy.mockReturnValueOnce('EXISTING000').mockReturnValueOnce('FRESHID0000');

    const second = await service.createDraft(draftInput(channel.id));

    expect(first.public_id).toBe('EXISTING000');
    expect(second.public_id).toBe('FRESHID0000');
  });

  it('should find a video only for the user that owns its channel', async () => {
    const owner = await createChannel();
    const other = await createChannel();
    const video = await service.createDraft(draftInput(owner.channel.id));

    const asOwner = await service.findOwnedByPublicId(
      video.public_id,
      owner.user.id,
    );
    const asOther = await service.findOwnedByPublicId(
      video.public_id,
      other.user.id,
    );

    expect(asOwner?.id).toBe(video.id);
    expect(asOther).toBeNull();
  });
});
