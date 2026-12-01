// 预压缩大文件（Unity 的 .data / .wasm）：生成同名 .br，服务端命中后直接带 Content-Encoding 返回。
// 用法：node digital-twin/scripts/precompress.js [quality]
// 只处理大于 8MB 的文件（小文件 server.js 会现场压缩并缓存）。
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const DIR = path.join(ROOT, 'webgl/SmartHospital/Build');
const quality = Number(process.argv[2] || 9);
const MIN = 8 * 1024 * 1024;

// 版本清单：前端会在 URL 上加 ?v=<version>，配合 immutable 让浏览器长期缓存；换包后版本自动变
const crypto = require('crypto');
const files = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((n) => /\.(data|wasm|framework\.js|loader\.js)$/.test(n)).sort() : [];
if (files.length) {
  const h = crypto.createHash('sha1');
  const meta = {};
  for (const f of files) {
    const b = fs.readFileSync(path.join(DIR, f));
    const d = crypto.createHash('sha1').update(b).digest('hex').slice(0, 10);
    meta[f] = { size: b.length, sha1: d };
    h.update(f + ':' + d + ';');
  }
  const version = h.digest('hex').slice(0, 10);
  fs.writeFileSync(path.join(DIR, 'build.json'), JSON.stringify({ version, files: meta }, null, 2));
  console.log('build.json version=' + version);
}

for (const name of fs.existsSync(DIR) ? fs.readdirSync(DIR) : []) {
  if (/\.(br|gz)$/.test(name)) continue;
  const src = path.join(DIR, name);
  const st = fs.statSync(src);
  if (!st.isFile() || st.size < MIN) continue;
  const t0 = Date.now();
  const buf = fs.readFileSync(src);
  const out = zlib.brotliCompressSync(buf, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length },
  });
  fs.writeFileSync(src + '.br', out);
  // Chrome 在 http:// 下只发 gzip，所以再存一份 .gz 兜底
  const gz = zlib.gzipSync(buf, { level: 9 });
  fs.writeFileSync(src + '.gz', gz);
  console.log(`${name}: ${(st.size / 1048576).toFixed(1)}MB -> br ${(out.length / 1048576).toFixed(1)}MB / gz ${(gz.length / 1048576).toFixed(1)}MB (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
}
