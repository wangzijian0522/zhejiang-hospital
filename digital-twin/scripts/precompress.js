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

for (const name of fs.existsSync(DIR) ? fs.readdirSync(DIR) : []) {
  if (/\.(br|gz)$/.test(name)) continue;
  const src = path.join(DIR, name);
  const st = fs.statSync(src);
  if (!st.isFile() || st.size < MIN) continue;
  const dst = src + '.br';
  const t0 = Date.now();
  const buf = fs.readFileSync(src);
  const out = zlib.brotliCompressSync(buf, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length },
  });
  fs.writeFileSync(dst, out);
  console.log(`${name}: ${(st.size / 1048576).toFixed(1)}MB -> ${(out.length / 1048576).toFixed(1)}MB (q${quality}, ${((Date.now() - t0) / 1000).toFixed(0)}s)`);
}
