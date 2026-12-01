"use strict";
// HAWA TRADERS: local development stays filesystem-based. Production can use
// private, S3-compatible Railway Buckets without exposing storage credentials.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const mode = (process.env.IMAGE_STORAGE_MODE || "local").trim().toLowerCase();
if (!["local", "bucket"].includes(mode)) throw new Error("Invalid IMAGE_STORAGE_MODE");
const isBucket = mode === "bucket";
const types = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
const keyOf = filename => `products/${filename}`;
const validBucketFilename = filename => /^s3_[a-f0-9]{32}\.(jpg|png|webp)$/.test(filename);
const contentType = filename => types[String(filename).split(".").pop()] || "application/octet-stream";
let s3;
let commands;
let bucket;
if (isBucket) {
    const required = ["BUCKET_ENDPOINT", "BUCKET_NAME", "BUCKET_REGION", "BUCKET_ACCESS_KEY_ID", "BUCKET_SECRET_ACCESS_KEY"];
    const missing = required.filter(key => !process.env[key]);
    if (missing.length) throw new Error(`Missing Railway Bucket settings: ${missing.join(", ")}`);
    const u = new URL(process.env.BUCKET_ENDPOINT);
    if (u.protocol !== "https:") throw new Error("BUCKET_ENDPOINT must use HTTPS");
    commands = require("@aws-sdk/client-s3");
    s3 = new commands.S3Client({
        endpoint: process.env.BUCKET_ENDPOINT,
        region: process.env.BUCKET_REGION,
        forcePathStyle: process.env.BUCKET_FORCE_PATH_STYLE === "true",
        credentials: { accessKeyId: process.env.BUCKET_ACCESS_KEY_ID,
            secretAccessKey: process.env.BUCKET_SECRET_ACCESS_KEY }
    });
    bucket = process.env.BUCKET_NAME;
}
async function persistVerified(file, ext) {
    if (!types[ext]) throw new Error("Unsupported verified image extension");
    if (isBucket) {
        const name = `s3_${crypto.randomBytes(16).toString("hex")}.${ext}`;
        // Images have already been verified by the caller, with a 5MB limit.
        const buffer = await fs.promises.readFile(file.path);
        await s3.send(new commands.PutObjectCommand({
            Bucket: bucket, Key: keyOf(name), Body: buffer, ContentType: types[ext]
        }));
        file.filename = name;
        file.bucketSaved = true;
        await fs.promises.unlink(file.path);
        file.path = null;
    } else {
        const safePath = `${file.path}.${ext}`;
        await fs.promises.rename(file.path, safePath);
        file.path = safePath;
        file.filename = path.basename(safePath);
    }
}
async function removeImage(filename) {
    if (!isBucket || !validBucketFilename(filename)) throw new Error("Invalid bucket deletion request");
    await s3.send(new commands.DeleteObjectCommand({ Bucket: bucket, Key: keyOf(filename) }));
}
async function cleanupUploaded(file) {
    if (!file) return;
    try {
        if (file.bucketSaved && isBucket) await removeImage(file.filename);
    } finally {
        if (file.path) {
            try { await fs.promises.unlink(file.path); }
            catch (e) { if (e.code !== "ENOENT") throw e; }
        }
    }
}
async function getImage(filename) {
    if (!isBucket || !validBucketFilename(filename)) throw new Error("Invalid bucket image request");
    return s3.send(new commands.GetObjectCommand({ Bucket: bucket, Key: keyOf(filename) }));
}
module.exports = { isBucket, validBucketFilename, contentType, persistVerified, getImage, removeImage, cleanupUploaded };
