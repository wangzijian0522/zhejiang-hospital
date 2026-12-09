// 中控 openTwin 原始 WS 透传服务（单点版）：所有客户端连本服务，本服务只维持一条上游连接
// 浏览器 → 本服务（共享一条上游）→ 中控 stream；消息内容不做解析/重组，原样扇出
// 唯一例外：heartbeat 是本服务与中控之间的连接保活，由本服务回 pong（不下发给客户端），
// 保证中控侧始终只有一条活跃连接。
// 用法：node twin-ws-proxy.js
// 环境变量：WS_PROXY_PORT(默认8091) WS_PROXY_HOST(默认0.0.0.0) WS_PROXY_KEY(可选访问密钥 ?key=)
//          WS_PROXY_ORIGINS(可选，逗号分隔的允许 Origin；不设则不限)
//          WS_PROXY_CREDENTIALS(凭证文件路径，默认同目录 twin-relay.credentials.json)
const { WebSocketServer, WebSocket } = require('ws');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.WS_PROXY_PORT || 8091);
const HOST = process.env.WS_PROXY_HOST || '0.0.0.0';
const KEY = process.env.WS_PROXY_KEY || '';
const ALLOWED_ORIGINS = (process.env.WS_PROXY_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);

const CRED_FILE = process.env.WS_PROXY_CREDENTIALS || path.join(__dirname, 'twin-relay.credentials.json');
let CFG;
try {
  const j = JSON.parse(fs.readFileSync(CRED_FILE, 'utf8'));
  CFG = {
    base: j.base || 'https://yjrobot.rxwysystem.com/api',
    wsUrl: j.wsUrl || 'wss://yjrobot.rxwysystem.com/api/openTwin/v1/stream',
    workspaceId: String(j.workspaceId || '4'),
    oauth: {
      grant_type: 'urn:robot:params:oauth:grant-type:open-access-token',
      client_id: j.client_id,
      client_secret: j.client_secret,
      access_key_id: j.access_key_id,
      access_key_secret: j.access_key_secret,
    },
  };
} catch (e) {
  console.error('[twin-ws-proxy] 凭证读取失败:', e.message);
  process.exit(1);
}

let token = null;
async function getAccessToken() {
  if (token && token.expiresAt > Date.now() + 60000) return token.value;
  const res = await fetch(CFG.base + '/openDeveloper/oauth/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(CFG.oauth),
  });
  const body = await res.json();
  if (body.code !== 0 || !body.data || !body.data.access_token) throw new Error('oauth failed: ' + (body.code ?? body.msg ?? res.status));
  token = { value: body.data.access_token, expiresAt: Date.now() + (Number(body.data.expires_seconds) || 86400) * 1000 - 60000 };
  return token.value;
}

const clients = new Set();
let upstream = null;
let connecting = false;
let reconnectDelay = 1000;
let reconnectTimer = null;
// 最近一次快照的原始消息（begin/part/end）：后接入的客户端错过上游的初始快照，需要原样重放
let snapshotBuffer = [];
let lastServerReady = null;

async function connectUpstream() {
  if (upstream && upstream.readyState === WebSocket.OPEN) return;
  if (connecting) return;
  connecting = true;
  try {
    const tk = await getAccessToken();
    const getTicket = (features) => fetch(CFG.base + '/openTwin/v1/tickets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tk },
      body: JSON.stringify({ workspaceId: CFG.workspaceId, connectionType: 'server', origin: null, ...(features ? { features } : {}) }),
    });
    // 院区双坐标能力（campus-coordinates-v1）：后端未部署时未知 feature 会被拒绝，回退到不带能力的票据
    let res = await getTicket(['campus-coordinates-v1']);
    let body = await res.json();
    const featuresOk = !!(body.data && Array.isArray(body.data.acceptedFeatures) && body.data.acceptedFeatures.includes('campus-coordinates-v1'));
    if (body.code !== 0 || !body.data || !body.data.ticket || !featuresOk) {
      if (body.code === 0 && !featuresOk) console.log('[twin-ws-proxy] 后端未接受 campus-coordinates-v1，回退普通票据');
      res = await getTicket(null);
      body = await res.json();
    }
    if (body.code !== 0 || !body.data || !body.data.ticket) throw new Error('ticket failed: ' + (body.code ?? body.msg ?? res.status));
    const ws = new WebSocket(body.data.wsUrl || CFG.wsUrl);
    await new Promise((resolve, reject) => {
      ws.once('open', () => {
        ws.send(JSON.stringify({ type: 'authenticate', schemaVersion: '1.0', requestId: 'wsproxy-' + Date.now(), ticket: body.data.ticket }));
        resolve();
      });
      ws.once('error', reject);
    });
    upstream = ws;
    reconnectDelay = 1000;
    console.log('[twin-ws-proxy] upstream connected (shared)');
    ws.on('message', (data, isBinary) => {
      if (!isBinary) {
        const s = String(data);
        // 保活：heartbeat 由本服务回 pong，不下发；其余原样扇出
        if (s.includes('"type":"heartbeat"')) {
          try {
            const m = JSON.parse(s);
            if (m.type === 'heartbeat' && m.data && m.data.pingId) {
              ws.send(JSON.stringify({ type: 'pong', pingId: m.data.pingId }));
              return;
            }
          } catch (_) { /* 非 JSON，按普通消息扇出 */ }
        }
        // 缓存快照/就绪消息供新客户端重放（原样保存，不做任何解析/重组）
        try {
          const m = JSON.parse(s);
          if (m.type === 'server.ready') lastServerReady = data;
          else if (m.type === 'snapshot.begin') snapshotBuffer = [data];
          else if ((m.type === 'snapshot.part' || m.type === 'snapshot.end') && snapshotBuffer.length) snapshotBuffer.push(data);
        } catch (_) { /* 非 JSON 忽略 */ }
      }
      for (const c of clients) {
        if (c.readyState === WebSocket.OPEN) { try { c.send(data, { binary: isBinary }); } catch (_) {} }
      }
    });
    ws.on('close', () => {
      console.log('[twin-ws-proxy] upstream closed');
      upstream = null;
      scheduleReconnect();
    });
    ws.on('error', (e) => {
      console.error('[twin-ws-proxy] upstream error:', e.message);
    });
  } catch (e) {
    console.error('[twin-ws-proxy] upstream open failed:', e.message);
    scheduleReconnect();
  } finally {
    connecting = false;
  }
}

function scheduleReconnect() {
  if (clients.size === 0 || reconnectTimer) return;
  console.log('[twin-ws-proxy] reconnect in', reconnectDelay, 'ms');
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (clients.size === 0) return;
    connectUpstream();
    reconnectDelay = Math.min(reconnectDelay * 2, 30000);
  }, reconnectDelay);
}

const wss = new WebSocketServer({ port: PORT, host: HOST });
wss.on('connection', (client, req) => {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch (_) { client.close(4000, 'bad url'); return; }
  if (KEY && url.searchParams.get('key') !== KEY) { client.close(4001, 'forbidden'); return; }
  if (ALLOWED_ORIGINS.length && !ALLOWED_ORIGINS.includes(String(req.headers.origin || ''))) { client.close(4001, 'origin not allowed'); return; }
  const peer = req.socket.remoteAddress;
  clients.add(client);
  console.log('[twin-ws-proxy] client connected', peer, 'total', clients.size);
  // 补发 server.ready + 最近一次快照：后接入的客户端拿不到上游的初始目录，重放原样消息即可
  if (lastServerReady && client.readyState === WebSocket.OPEN) { try { client.send(lastServerReady, { binary: false }); } catch (_) {} }
  for (const buf of snapshotBuffer) {
    if (client.readyState === WebSocket.OPEN) { try { client.send(buf, { binary: false }); } catch (_) {} }
  }
  client.on('message', (data, isBinary) => {
    if (upstream && upstream.readyState === WebSocket.OPEN) {
      try { upstream.send(data, { binary: isBinary }); } catch (_) {}
    }
  });
  client.on('close', () => {
    clients.delete(client);
    console.log('[twin-ws-proxy] client closed', peer, 'total', clients.size);
    if (clients.size === 0 && upstream && upstream.readyState === WebSocket.OPEN) {
      console.log('[twin-ws-proxy] no clients, closing upstream');
      try { upstream.close(); } catch (_) {}
    }
  });
  client.on('error', () => {});
  connectUpstream();
});
console.log('[twin-ws-proxy] listening on ' + HOST + ':' + PORT);
