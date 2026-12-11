/**
 * `attachment` disposition with an ASCII fallback and the original UTF-8
 * name (RFC 6266 / RFC 5987), e.g. `Férias.mp4` →
 * `attachment; filename="F_rias.mp4"; filename*=UTF-8''F%C3%A9rias.mp4`.
 */
export function attachmentDisposition(fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
