/** URLs for the pictures of a package. Every picture that essman shows gets its URL here. */
import { getMedia, type EssmanDocument, type MediaFile } from "@essman/docx";

/** Formats a browser shows that hold nothing but pixels. */
export const PIXELS = /^image\/(png|jpeg|gif|bmp|webp)$/;
const SVG = "image/svg+xml";

/** The pictures behind the blob: URLs in use. */
const inUse = new Map<string, MediaFile>();

/** The picture with relationship `rId` of `part`, if a browser can show it. */
export function displayableMedia(document: EssmanDocument, rId: string, part: string): MediaFile | undefined {
  const media = getMedia(document, rId, part);
  return media && (media.contentType === SVG || PIXELS.test(media.contentType)) ? media : undefined;
}

/**
 * A URL to show a picture with. Release it with `revokePictureUrl`.
 *
 * SVG always gets a data: URL.
 */
export function pictureUrl(media: MediaFile): string {
  if (!PIXELS.test(media.contentType)) return dataUrl(SVG, media.bytes);
  const url = URL.createObjectURL(new Blob([media.bytes as BlobPart], { type: media.contentType }));
  inUse.set(url, media);
  return url;
}

/** The data: URL of the picture that `pictureUrl` gave this blob: URL, until it is released. */
export function pictureDataUrl(url: string): string | undefined {
  const media = inUse.get(url);
  return media && dataUrl(media.contentType, media.bytes);
}

const dataUrl = (type: string, bytes: Uint8Array) => `data:${type};base64,${bytesToBase64(bytes)}`;

export function revokePictureUrl(url: string): void {
  if (inUse.delete(url)) URL.revokeObjectURL(url);
}

/** In chunks: one call with every byte as an argument overflows the stack. */
export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
