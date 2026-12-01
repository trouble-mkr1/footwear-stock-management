"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname,"..");
const read = f => fs.readFileSync(path.join(root,f),"utf8");
test("S3 bucket mode requires private credentials and uses HTTPS", () => {
  const js = read("server/image-storage.js");
  assert.match(js, /IMAGE_STORAGE_MODE/);
  assert.match(js, /BUCKET_SECRET_ACCESS_KEY/);
  assert.match(js, /u\.protocol !== "https:"/);
  assert.match(js, /PutObjectCommand/);
  assert.match(js, /GetObjectCommand/);
  assert.match(js, /DeleteObjectCommand/);
});
test("Bucket images use a strict generated name and local fallback is preserved", () => {
  const js = read("server/server.js");
  assert.match(js, /app\.get\("\/images\/:filename"/);
  assert.match(js, /express\.static\(bundledImagesDir\)/);
  assert.match(js, /imageStorage\.persistVerified/);
});
test("Docker production can use Railway Bucket without a persistent image volume", () => {
  const entry = read("deploy/docker-entrypoint.sh");
  assert.match(entry, /IMAGE_STORAGE_MODE:-local/);
  assert.match(entry, /gosu node/);
});
test("Customer Contact Us supports shop cards and shared call numbers without fake data", () => {
  const html = read("public/customer.html");
  const js = read("public/js/customer.js");
  const api = read("server/server.js");
  const config = JSON.parse(read("server/contact-details.json"));
  assert.match(html, /id="customer-contact-dialog"/);
  assert.match(html, /id="contact-shops"/);
  assert.match(html, /id="contact-phones"/);
  assert.match(js, /dialog\.showModal\(\)/);
  assert.match(js, /tel:/);
  assert.match(api, /"\/api\/customer\/contact"/);
  assert.ok(Array.isArray(config.shops) && config.shops.length === 2);
  assert.ok(Array.isArray(config.phones));
});
test("Local image persistence keeps verified extension and cleans up", async () => {
  const os = require("os");
  const fsPromises = fs.promises;
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "hawa-image-unit-"));
  const filename = path.join(dir, "upload-part");
  await fsPromises.writeFile(filename, Buffer.from([137,80,78,71]));
  const storage = require("../server/image-storage");
  assert.equal(storage.isBucket, false);
  const file = { path: filename, filename: "upload-part" };
  try {
    await storage.persistVerified(file, "png");
    assert.equal(file.filename, "upload-part.png");
    assert.ok(fs.existsSync(file.path));
    await storage.cleanupUploaded(file);
    assert.equal(fs.existsSync(file.path), false);
  } finally {
    await fsPromises.rm(dir, { recursive: true, force: true });
  }
});
test("Bucket upload/get/delete sequence keeps generated private key (mocked SDK)", () => {
  const { spawnSync } = require("child_process");
  const code = String.raw`
    const Module = require('module');
    const orig = Module._load;
    const events = [];
    const uploaded = new Map();
    class PutObjectCommand { constructor(x) { this.type = 'put'; this.input = x; } }
    class GetObjectCommand { constructor(x) { this.type = 'get'; this.input = x; } }
    class DeleteObjectCommand { constructor(x) { this.type = 'del'; this.input = x; } }
    class S3Client { async send(cmd) {
      events.push(cmd);
      if (cmd.type === 'put') { uploaded.set(cmd.input.Key, cmd.input.Body); return {}; }
      if (cmd.type === 'get') return { Body: require('stream').Readable.from(uploaded.get(cmd.input.Key)), ContentType:'image/jpeg' };
      if (cmd.type === 'del') { uploaded.delete(cmd.input.Key); return {}; }
    } }
    Module._load = function(name, ...rest) {
      if(name === '@aws-sdk/client-s3') return { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand };
      return orig.call(this, name, ...rest);
    };
    (async()=>{
      const fs=require('fs'), os=require('os'), path=require('path');
      const storage=require('./server/image-storage');
      const tmp=path.join(os.tmpdir(),'hawa-test-'+Date.now());
      fs.writeFileSync(tmp,Buffer.from([255,216,255]));
      const file={path:tmp,filename:'temp'};
      await storage.persistVerified(file,'jpg');
      if(!/^s3_[a-f0-9]{32}\.jpg$/.test(file.filename)) throw Error('Invalid saved name');
      if(file.path !== null || fs.existsSync(tmp)) throw Error('Temp not cleaned');
      const result=await storage.getImage(file.filename);
      const chunks=[];for await(const chunk of result.Body) chunks.push(chunk);
      if(Buffer.concat(chunks).length !== 3) throw Error('Cannot retrieve photo');
      await storage.cleanupUploaded(file);
      if(uploaded.size || events.map(x=>x.type).join(',')!=='put,get,del') throw Error('Bucket cleanup failed');
    })().catch(e=>{console.error(e);process.exitCode=1});
  `;
  const env={...process.env,IMAGE_STORAGE_MODE:'bucket',BUCKET_ENDPOINT:'https://storage.railway.app',BUCKET_NAME:'test-hawa',BUCKET_REGION:'auto',BUCKET_ACCESS_KEY_ID:'test',BUCKET_SECRET_ACCESS_KEY:'test'};
  const result=spawnSync(process.execPath,['-e',code],{cwd:root,env,encoding:'utf8'});
  assert.equal(result.status,0,`${result.stderr}\n${result.stdout}`);
});
