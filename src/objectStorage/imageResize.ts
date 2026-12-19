import {
  loadNativeImage,
  type NativeImageLike,
} from "../host/nativeImage.js";

export const BASE64_IMAGE_MAX_WIDTH = 1568;
export const BASE64_IMAGE_MAX_HEIGHT = 1568;
const JPEG_QUALITY = 85;
const PNG_JPEG_FALLBACK_BYTES = 1_500_000;

export type ResizeImageResult = {
  bytes: Buffer;
  mimeType: string;
  resized: boolean;
  width: number;
  height: number;
};

function encodeImage(
  image: NativeImageLike,
  mimeType: string,
  originalBytes?: Buffer,
): { bytes: Buffer; mimeType: string } {
  const isJpeg = /jpe?g/i.test(mimeType);
  if (isJpeg) {
    return { bytes: image.toJPEG(JPEG_QUALITY), mimeType: "image/jpeg" };
  }
  const png = originalBytes ?? image.toPNG();
  if (png.byteLength > PNG_JPEG_FALLBACK_BYTES) {
    const jpeg = image.toJPEG(JPEG_QUALITY);
    if (jpeg.byteLength > 0 && jpeg.byteLength < png.byteLength) {
      return { bytes: jpeg, mimeType: "image/jpeg" };
    }
  }
  return { bytes: png, mimeType: originalBytes ? mimeType : "image/png" };
}

export async function resizeImageForBase64(
  bytes: Buffer,
  mimeType: string,
  maxWidth = BASE64_IMAGE_MAX_WIDTH,
  maxHeight = BASE64_IMAGE_MAX_HEIGHT,
): Promise<ResizeImageResult | null> {
  const nativeImage = await loadNativeImage();
  if (!nativeImage) return null;
  let image: NativeImageLike;
  try {
    image = nativeImage.createFromBuffer(bytes);
  } catch {
    return null;
  }
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  if (width <= 0 || height <= 0) return null;
  if (width <= maxWidth && height <= maxHeight) {
    if (!/jpe?g/i.test(mimeType) && bytes.byteLength > PNG_JPEG_FALLBACK_BYTES) {
      const encoded = encodeImage(image, mimeType, bytes);
      return {
        bytes: encoded.bytes,
        mimeType: encoded.mimeType,
        resized: encoded.bytes !== bytes,
        width,
        height,
      };
    }
    return { bytes, mimeType, resized: false, width, height };
  }
  const scale = Math.min(maxWidth / width, maxHeight / height);
  const targetWidth = Math.max(1, Math.round(width * scale));
  const targetHeight = Math.max(1, Math.round(height * scale));
  const scaled = image.resize({
    width: targetWidth,
    height: targetHeight,
    quality: "good",
  });
  const encoded = encodeImage(scaled, mimeType);
  return {
    bytes: encoded.bytes,
    mimeType: encoded.mimeType,
    resized: true,
    width: targetWidth,
    height: targetHeight,
  };
}
