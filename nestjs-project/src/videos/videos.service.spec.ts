import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import type { MockOf } from '../test/mock-of';
import { Video } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import { deriveTitleFromFileName, VideosService } from './videos.service';

jest.mock('./public-id.util', () => ({ generatePublicId: jest.fn() }));

type VideoRepositoryMock = MockOf<
  Pick<
    import('typeorm').Repository<Video>,
    'create' | 'save' | 'findOneBy' | 'createQueryBuilder' | 'update'
  >
>;

function uniqueViolation(detail: string): QueryFailedError {
  return Object.assign(new QueryFailedError('INSERT', [], new Error('dup')), {
    code: '23505',
    detail,
  });
}

describe('VideosService', () => {
  let service: VideosService;
  let repository: VideoRepositoryMock;
  const generateMock = generatePublicId as jest.Mock;
  const input = {
    channelId: 'channel-1',
    fileName: 'ferias.mp4',
    fileSize: 1024,
    contentType: 'video/mp4',
  };

  beforeEach(async () => {
    repository = {
      create: jest.fn((data: Partial<Video>) => data),
      save: jest.fn((video: Video) => Promise.resolve(video)),
      findOneBy: jest.fn(),
      createQueryBuilder: jest.fn(),
      update: jest.fn(),
    };
    generateMock.mockReset();
    const moduleRef = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repository },
      ],
    }).compile();
    service = moduleRef.get(VideosService);
  });

  it('should retry with a new public id when the first one collides', async () => {
    generateMock
      .mockReturnValueOnce('AAAAAAAAAAA')
      .mockReturnValueOnce('BBBBBBBBBBB');
    repository.save
      .mockRejectedValueOnce(
        uniqueViolation('Key (public_id)=(AAAAAAAAAAA) already exists.'),
      )
      .mockImplementationOnce((video: Video) => Promise.resolve(video));

    const video = await service.createDraft(input);

    expect(video.public_id).toBe('BBBBBBBBBBB');
    expect(video.storage_key).toBe('videos/BBBBBBBBBBB/original');
    expect(repository.save).toHaveBeenCalledTimes(2);
  });

  it('should not retry on a unique violation of another column', async () => {
    generateMock.mockReturnValue('CCCCCCCCCCC');
    repository.save.mockRejectedValueOnce(uniqueViolation('Key (id)=(x)'));

    await expect(service.createDraft(input)).rejects.toBeInstanceOf(
      QueryFailedError,
    );
    expect(repository.save).toHaveBeenCalledTimes(1);
  });

  it('should give up after 5 colliding attempts', async () => {
    generateMock.mockReturnValue('DDDDDDDDDDD');
    repository.save.mockRejectedValue(uniqueViolation('Key (public_id)'));

    await expect(service.createDraft(input)).rejects.toThrow(
      'Could not allocate a unique public id',
    );
    expect(repository.save).toHaveBeenCalledTimes(5);
  });

  describe('deriveTitleFromFileName', () => {
    it('should drop only the last extension', () => {
      expect(deriveTitleFromFileName('Minhas Férias.final.mp4')).toBe(
        'Minhas Férias.final',
      );
    });

    it('should keep a dotfile-like name as is', () => {
      expect(deriveTitleFromFileName('.mp4')).toBe('.mp4');
    });

    it('should truncate to 100 characters', () => {
      expect(deriveTitleFromFileName(`${'a'.repeat(150)}.mp4`)).toHaveLength(
        100,
      );
    });
  });
});
