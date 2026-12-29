"use strict";
const { createHash } = require("node:crypto");
const MAX_PROOF_BYTES = 2 * 1024 * 1024;
const hash = value => createHash("sha256").update(value).digest("hex");
function decodeProof(value) {
  if (typeof value !== "string" || value.length > Math.ceil(MAX_PROOF_BYTES / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new TypeError("Choose a JPEG or PNG image under 2 MB.");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length > MAX_PROOF_BYTES || bytes.toString("base64") !== value) throw new TypeError("Invalid payment image.");
  const jpeg = bytes.length > 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 &&
    bytes.at(-2) === 255 && bytes.at(-1) === 217;
  const png = bytes.length > 20 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) &&
    bytes.subarray(-8,-4).equals(Buffer.from("IEND"));
  if (!jpeg && !png) throw new TypeError("Only JPEG and PNG payment images are accepted.");
  return { bytes, contentType: jpeg ? "image/jpeg" : "image/png", digest: hash(bytes) };
}
async function sanitizeProof(value) {
  const original = decodeProof(value);
  try {
    // Decode the actual image, cap the pixel count, remove EXIF and normalize
    // the stored file. A forged header or decompression bomb is rejected.
    const bytes = await require("sharp")(original.bytes, { limitInputPixels: 16000000, failOn: "error" })
      .rotate().resize({ width: 2000, height: 2000, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 90 }).toBuffer();
    if (bytes.length > MAX_PROOF_BYTES) throw new Error("Image too large");
    return { bytes, contentType: "image/jpeg", digest: hash(bytes) };
  } catch (_) {
    throw new TypeError("The receipt image is damaged or too large. Choose a clear JPEG or PNG.");
  }
}
function referenceKey(value) {
  if (typeof value !== "string" || !/^[A-Z0-9][A-Z0-9 -]{2,79}$/i.test(value.trim()))
    throw new TypeError("Enter the payment reference (3–80 letters, numbers, spaces or hyphens).");
  return hash(value.trim().toUpperCase().replace(/[ -]/g, ""));
}
function validateRequestId(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new TypeError("Invalid top-up request ID.");
  return value;
}
module.exports = { decodeProof, sanitizeProof, referenceKey, validateRequestId, MAX_PROOF_BYTES };
