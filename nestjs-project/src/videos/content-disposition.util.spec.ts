import { attachmentDisposition } from './content-disposition.util';

describe('attachmentDisposition', () => {
  it('should keep an ASCII name in both forms', () => {
    expect(attachmentDisposition('clip.mp4')).toBe(
      `attachment; filename="clip.mp4"; filename*=UTF-8''clip.mp4`,
    );
  });

  it('should encode a UTF-8 name and keep an ASCII fallback', () => {
    expect(attachmentDisposition('Minhas Férias (1).mp4')).toBe(
      `attachment; filename="Minhas F_rias (1).mp4"; filename*=UTF-8''Minhas%20F%C3%A9rias%20%281%29.mp4`,
    );
  });

  it('should neutralize quotes in the fallback', () => {
    expect(attachmentDisposition('a"b.mp4')).toContain('filename="a_b.mp4"');
  });
});
