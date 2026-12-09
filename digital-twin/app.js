// 数字孪生大屏主程序（由 index.html 内联模块拆出）
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Unity 高保真模式开关：必须在任何提前执行的 UI 初始化代码之前声明
// （周边建筑开关、画质初始化都会读它）
let UNITY_ACTIVE = false;
let UNITY_LOADING = false;
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { CITY } from './data/city.js';
import { CONTEXT } from './data/context.js';

// GLB 模型使用 Draco 压缩，统一注入解码器
const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath('/node_modules/three/examples/jsm/libs/draco/');
function makeGLTFLoader() {
  const loader = new GLTFLoader();
  loader.setDRACOLoader(dracoLoader);
  return loader;
}

const W = 5898 / 10.5, H = 3035 / 10.5;              // 场地尺寸(米) 561.7 x 289

// ---------- 场景 ----------
const app = document.getElementById('app');
// powerPreference 让浏览器优先用独显（Windows 双显卡机器上默认可能挑核显）
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
app.appendChild(renderer.domElement);

// 浏览器缩放到很小时 CSS 视口会变得极大（如 12000×5000），按 1:1 建绘制缓冲会撑爆显存/
// 超过 GPU 上限，导致 WebGL 上下文丢失、模型消失（canvas 透明只剩 UI）。
// 缓冲像素量超预算时按比例缩小绘制缓冲，CSS 尺寸仍铺满窗口（画面放大变糊，但模型不丢）。
const MAX_BUF_PIXELS = 3840 * 2160 * 2;
function applyRendererSize() {
  const w = window.innerWidth, h = window.innerHeight;
  if (!isFinite(w) || !isFinite(h) || w <= 0 || h <= 0) return;
  const pr = renderer.getPixelRatio();
  const buf = w * pr * (h * pr);
  let k = 1;
  if (buf > MAX_BUF_PIXELS) k = Math.sqrt(MAX_BUF_PIXELS / buf);
  const bw = Math.max(2, Math.round(w * k)), bh = Math.max(2, Math.round(h * k));
  renderer.setSize(bw, bh, false);
  const cv = renderer.domElement;
  cv.style.width = '100%';
  cv.style.height = '100%';
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
// 上下文丢失的兜底：允许浏览器恢复上下文，恢复后整页重载自愈（否则画面永远空白）
renderer.domElement.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  // 6 秒内没有恢复就强制重载：部分机器上 GPU 掉上下文后不会触发 restored 事件
  setTimeout(() => { if (renderer.getContext().isContextLost()) location.reload(); }, 6000);
});
renderer.domElement.addEventListener('webglcontextrestored', () => location.reload());
// 白屏看门狗：渲染循环心跳（隐藏标签页 rAF 停摆属正常，跳过检测）
let lastFrameAt = 0;
let renderFails = 0;
setInterval(() => {
  if (!document.hidden && lastFrameAt && performance.now() - lastFrameAt > 10000) {
    console.warn('[自愈] 渲染循环停滞超过 10 秒，重载页面');
    location.reload();
  }
}, 5000);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xcfe2f2);
scene.fog = new THREE.Fog(0xcfe2f2, 900, 2200);

// 轻量室内环境贴图：给城市玻璃/金属立面提供柔和反射与间接光，避免纯直射的塑料感
{
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.22;
  pmrem.dispose();
}

const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 1, 4000);
camera.position.set(W * 0.05, 300, H * 1.15);

const controls = new OrbitControls(camera, renderer.domElement);
// 用户一上手就放弃自动飞行：否则拖拽会被 flyToPos 的插值一直拽回去
controls.addEventListener('start', () => { flyTarget = null; });
controls.target.set(0, 20, 0);
controls.maxPolarAngle = Math.PI * 0.495;
controls.minDistance = 30;
controls.maxDistance = 380; // 最多拉到 380m，主体保持是院区
controls.enableDamping = true;
controls.mouseButtons = {
  LEFT: THREE.MOUSE.PAN,
  MIDDLE: THREE.MOUSE.ROTATE,
  RIGHT: THREE.MOUSE.ROTATE,
};

renderer.shadowMap.enabled = true;
// three r187 已移除 PCFSoftShadowMap(会退化成硬边 PCF),软边靠 shadow.radius 的 Vogel 采样
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
// 曝光压到 0.82:白墙原本糊成一片,压下来才能看到板缝与玻璃层次,并且不再过曝
renderer.toneMappingExposure = 0.82;

const hemi = new THREE.HemisphereLight(0xffffff, 0xb8c6d4, 0.88);
scene.add(hemi);
const sunLight = new THREE.DirectionalLight(0xfff6e8, 3.2);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
// 阴影覆盖半径：默认整城可见范围都要投影，否则只有院区一圈有影子，城市像贴在地面上
let shadowExtent = 520;
sunLight.shadow.camera.near = 40;
sunLight.shadow.camera.far = 2300;
sunLight.shadow.camera.left = -shadowExtent;
sunLight.shadow.camera.right = shadowExtent;
sunLight.shadow.camera.top = shadowExtent;
sunLight.shadow.camera.bottom = -shadowExtent;
// 法线偏移优先于深度偏移:立面斜射时不会出现条纹状自阴影,也不拖影
sunLight.shadow.normalBias = 0.08;
sunLight.shadow.bias = -0.0002;
// 半径 3 像素 ≈ 0.7m 半影,建筑尺度上接近晴天日影的柔和过渡
sunLight.shadow.radius = 3;
scene.add(sunLight);
scene.add(sunLight.target);
const fillLight = new THREE.DirectionalLight(0xffffff, 0.4);
fillLight.position.set(-320, 160, -260);
scene.add(fillLight);
const sunDisc = new THREE.Mesh(
  new THREE.SphereGeometry(30, 16, 16),
  new THREE.MeshBasicMaterial({ color: 0xffe9b0, fog: false })
);
scene.add(sunDisc);

// ---------- 天空穹顶（蓝天渐变 + 太阳光晕） ----------
function makeGlowTexture(size = 160) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,246,220,1)');
  g.addColorStop(0.12, 'rgba(255,240,205,0.85)');
  g.addColorStop(0.35, 'rgba(255,235,190,0.32)');
  g.addColorStop(1, 'rgba(255,235,190,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const skyDomeMat = new THREE.ShaderMaterial({
  side: THREE.BackSide,
  depthWrite: false,
  uniforms: {
    topCol: { value: new THREE.Color(0x3a7ac4) },
    midCol: { value: new THREE.Color(0x76aadd) },
    botCol: { value: new THREE.Color(0xd6e9f5) },
    sunDir: { value: new THREE.Vector3(0, 1, 0.3) },
    sunGlow: { value: 0.4 },
    weatherCol: { value: new THREE.Color(0xffffff) },
    weatherBlend: { value: 0 },
  },
  vertexShader: `
    varying vec3 vDir;
    void main() {
      vDir = position;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    varying vec3 vDir;
    uniform vec3 topCol, midCol, botCol;
    uniform vec3 sunDir;
    uniform float sunGlow;
    uniform vec3 weatherCol;
    uniform float weatherBlend;
    void main() {
      vec3 d = normalize(vDir);
      float h = clamp(d.y, -0.05, 1.0);
      vec3 col = mix(botCol, midCol, smoothstep(0.0, 0.22, h));
      col = mix(col, topCol, smoothstep(0.12, 0.6, h));
      float s = max(dot(d, normalize(sunDir)), 0.0);
      col += vec3(1.0, 0.93, 0.75) * pow(s, 300.0) * 1.8;
      col += vec3(1.0, 0.9, 0.72) * pow(s, 8.0) * sunGlow;
      col = mix(col, weatherCol, weatherBlend);
      float dither = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
      col += (dither - 0.5) / 255.0;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
});
const skyDome = new THREE.Mesh(new THREE.SphereGeometry(3400, 32, 16), skyDomeMat);
skyDome.frustumCulled = false;
skyDome.renderOrder = -10;
scene.add(skyDome);

const sunHalo = new THREE.Sprite(
  new THREE.SpriteMaterial({ map: makeGlowTexture(), color: 0xfff3d6, transparent: true, opacity: 0.8, depthTest: false, depthWrite: false, fog: false })
);
sunHalo.scale.set(460, 460, 1);
scene.add(sunHalo);

// ---------- 云层（柔和云团 Sprite，替代球簇） ----------
const cloudGroup = new THREE.Group();
scene.add(cloudGroup);

function makeCloudTexture() {
  const w = 512, h = 256;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.globalCompositeOperation = 'lighter';
  const blob = (x, y, r, a) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(255,255,255,${a})`);
    gr.addColorStop(0.45, `rgba(255,255,255,${a * 0.42})`);
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  };
  for (let i = 0; i < 22; i++) {
    const t = i / 21;
    const x = w * (0.10 + 0.80 * t) + (Math.random() - 0.5) * 22;
    const y = h * (0.52 + Math.sin(t * Math.PI) * 0.10) + (Math.random() - 0.5) * 14;
    const r = h * (0.10 + 0.13 * Math.sin(t * Math.PI)) * (0.8 + Math.random() * 0.5);
    blob(x, y, r, 0.5);
  }
  for (let i = 0; i < 12; i++) {
    const t = Math.random();
    const x = w * (0.16 + 0.68 * t);
    const y = h * (0.30 + Math.random() * 0.16);
    const r = h * (0.06 + Math.random() * 0.10);
    blob(x, y, r, 0.42);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

const cloudMats = [0, 1, 2].map(() => new THREE.SpriteMaterial({
  map: makeCloudTexture(),
  color: 0xffffff,
  transparent: true,
  opacity: 0.5,
  depthWrite: false,
  depthTest: true,
  fog: false,
}));
const clouds = [];
for (let i = 0; i < 20; i++) {
  const sp = new THREE.Sprite(cloudMats[i % 3]);
  const sc = 320 + Math.random() * 420;
  sp.scale.set(sc, sc * 0.52, 1);
  sp.position.set((Math.random() * 2 - 1) * 1650, 560 + Math.random() * 330, (Math.random() * 2 - 1) * 1650);
  sp.userData.spd = 0.7 + Math.random() * 1.6;
  sp.userData.ph = Math.random() * Math.PI * 2;
  sp.renderOrder = 2;
  cloudGroup.add(sp);
  clouds.push(sp);
}
// 低空远景云：让默认视角的天际线也有柔和的云，而不是只看天空时才有
const lowCloudMat = new THREE.SpriteMaterial({
  map: makeCloudTexture(), color: 0xffffff, transparent: true, opacity: 0.26,
  depthWrite: false, depthTest: true, fog: false,
});
for (let i = 0; i < 8; i++) {
  const sp = new THREE.Sprite(lowCloudMat);
  const sc = 480 + Math.random() * 420;
  sp.scale.set(sc, sc * 0.48, 1);
  sp.position.set((Math.random() * 2 - 1) * 1900, 300 + Math.random() * 180, (Math.random() * 2 - 1) * 1900);
  sp.userData.spd = 0.5 + Math.random() * 1.0;
  sp.userData.ph = Math.random() * Math.PI * 2;
  sp.renderOrder = 2;
  cloudGroup.add(sp);
  clouds.push(sp);
}
function updateClouds(dt, elapsed) {
  for (const c of clouds) {
    c.position.x += c.userData.spd * dt;
    if (c.position.x - camera.position.x > 1700) c.position.x -= 3400;
    else if (c.position.x - camera.position.x < -1700) c.position.x += 3400;
    c.position.z += Math.sin(elapsed * 0.15 + c.userData.ph) * dt * 0.6;
  }
  skyDome.position.copy(camera.position);
}
function updateCloudLook() {
  const day = THREE.MathUtils.clamp(sunDir.y * 3.0 + 0.25, 0, 1);
  for (const m of cloudMats) {
    m.opacity = 0.24 + 0.42 * day;
    const v = 0.72 + 0.28 * day;
    m.color.setRGB(v, v * 1.02, v * 1.05);
  }
  lowCloudMat.opacity = 0.12 + 0.20 * day;
  const lv = 0.72 + 0.28 * day;
  lowCloudMat.color.setRGB(lv, lv * 1.02, lv * 1.05);
}

// ---------- 地面（总平图纹理） ----------
const groundGroup = new THREE.Group();
scene.add(groundGroup);
const groundGeo = new THREE.PlaneGeometry(W, H);
const groundPlainMat = new THREE.MeshLambertMaterial({ color: 0xe8ecf0 });
const ground = new THREE.Mesh(groundGeo, groundPlainMat);
ground.rotation.x = -Math.PI / 2;
// 整体模型自带地形也落在 y=0，压 6cm 避免两块地面共面打架
ground.position.y = -0.06;
ground.receiveShadow = true;
groundGroup.add(ground);
// 总平图地面走受光材质：之前是 MeshBasicMaterial，太阳、楼影全都照不到它，
// 院区和周边城市光比一拉开就"贴纸感"很重。emissiveMap 保留一半原亮度，既吃阴影又不发灰。
const groundMapMat = new THREE.MeshLambertMaterial({
  color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.55,
});
new THREE.TextureLoader().load('/digital-twin/assets/site-plan.jpg', (t) => {
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  groundMapMat.map = t;
  groundMapMat.emissiveMap = t;
  groundMapMat.needsUpdate = true;
  if ($('tg-tex').checked) ground.material = groundMapMat;
});

// 医院外围暗角：中心（院区）透明、外圈压暗，突出主体建筑。
// 透明平面贴地，建筑是不透明体有深度，不会被暗角盖住。
let vignettePlane = null;
function makeVignette() {
  const size = 1500;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 512;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(256, 256, 0, 256, 256, 256);
  g.addColorStop(0, 'rgba(2,8,16,0)');
  g.addColorStop(0.28, 'rgba(2,8,16,0)');
  g.addColorStop(0.5, 'rgba(2,8,16,.45)');
  g.addColorStop(0.72, 'rgba(2,8,16,.62)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 512, 512);
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, depthWrite: false, toneMapped: false }),
  );
  plane.rotation.x = -Math.PI / 2;
  plane.renderOrder = 4;
  plane.position.set(0, 0.6, 0);
  scene.add(plane);
  vignettePlane = plane;
}

// ---------- 视角范围限制 ----------
// 城市体量只生成到 1.5km，再往外就是生成的边缘。这里把视点锁在院区附近：
// 目标点（平移）最多离院区中心 PAN_R，相机最多离中心 CAM_R，外圈只允许看到一部分。
// 把活动范围收到院区附近：目标点最多离中心 190m，机位水平不超出 520m，
// 再配合 maxDistance 380，用户就转不离医院，画面里也始终以院区为主体
const VIEW_LIMIT = { center: new THREE.Vector3(), panR: 190, camR: 520 };
function syncViewLimit() {
  if (campusFocus) VIEW_LIMIT.center.set(campusFocus.x, 0, campusFocus.z);
  controls.maxDistance = 380;
}
function clampView() {
  const c = VIEW_LIMIT.center;
  const t = controls.target;
  const dx = t.x - c.x, dz = t.z - c.z;
  const d = Math.hypot(dx, dz);
  if (d > VIEW_LIMIT.panR) {
    const k = VIEW_LIMIT.panR / d;
    t.x = c.x + dx * k;
    t.z = c.z + dz * k;
  }
  t.y = THREE.MathUtils.clamp(t.y, 2, 120);
  const p = camera.position;
  const px = p.x - c.x, pz = p.z - c.z;
  const pd = Math.hypot(px, pz);
  if (pd > VIEW_LIMIT.camR) {
    const k = VIEW_LIMIT.camR / pd;
    p.x = c.x + px * k;
    p.z = c.z + pz * k;
  }
}

// ---------- 时间 / 太阳 ----------
// 默认 17:00：Unity 场景正午太阳直射、白模城市和水面会整片过曝，17 点侧光层次最好
const timeState = { hour: 17, playing: false, speed: 0.35 }; // 小时/秒（约70秒一整天）
const sunDir = new THREE.Vector3();
const skyCol = new THREE.Color();
const fogCol = new THREE.Color();
const NIGHT = new THREE.Color(0x0b1020);
const SUNSET = new THREE.Color(0xf0a35f);
const HORIZON = new THREE.Color(0xb8c6d8);
const DAY = new THREE.Color(0x8fb8dd);
const SUN_LOW = new THREE.Color(0xff9a4d);
// 天空穹顶分时配色：白天 / 地平线 / 日落 / 夜晚
const D_TOP = new THREE.Color(0x3a7ac4), D_MID = new THREE.Color(0x76aadd), D_BOT = new THREE.Color(0xd6e9f5);
const H_TOP = new THREE.Color(0x35568f), H_MID = new THREE.Color(0x8fb8dd), H_BOT = new THREE.Color(0xd8e6f0);
const S_TOP = new THREE.Color(0x27406a), S_MID = new THREE.Color(0xa8654f), S_BOT = new THREE.Color(0xf2a35f);
const N_TOP = new THREE.Color(0x0a1226), N_MID = new THREE.Color(0x111a30), N_BOT = new THREE.Color(0x1c2740);
let weatherDim = 1, weatherBlend = 0, sunBoost = 1;

const SUN_WHITE = new THREE.Color(0xffffff);
// 结果写入调用方给的向量：updateSun 每帧调用，不能逐帧 new Vector3
function sunDirAt(hour, out = new THREE.Vector3()) {
  const a = Math.PI * Math.max(0, Math.min(1, (hour - 6) / 12)); // 6点日出(东)→18点日落(西)
  const el = Math.sin(a) * 1.22;                                  // 最大仰角约70°
  return out.set(Math.cos(el) * Math.cos(a), Math.sin(el), Math.cos(el) * Math.sin(a));
}
function sunElvAt(hour) {
  const a = Math.PI * (hour - 6) / 12; // 不截断：18点后为负 → 黄昏余晖
  return Math.sin(a) * 1.22;
}
function updateSun() {
  if (focusState.active) {
    const tgt = focusState.center || controls.target;
    sunLight.intensity = 1.16;
    sunLight.color.set(0xffffff);
    sunLight.position.set(tgt.x - 190, tgt.y + 260, tgt.z + 220);
    sunLight.target.position.copy(tgt);
    sunLight.target.updateMatrixWorld();
    hemi.intensity = 0.56;
    fillLight.intensity = 0.30;
    sunDisc.visible = false;
    sunHalo.visible = false;
    return;
  }
  const tgt = controls.target;
  sunDirAt(timeState.hour, sunDir);
  const elv = sunElvAt(timeState.hour);
  if (elv > 0.02) {
    // 主光拉强、环境光压低:明暗差出来立面才有体积感,不再是"均匀泛白"。
    // elv 封顶 0.9,否则正午太阳把白墙面打到过曝,反倒丢了板缝细节
    sunLight.intensity = (0.55 + Math.min(elv, 0.9) * 3.05) * weatherDim * sunBoost;
    sunLight.color.copy(SUN_LOW).lerp(SUN_WHITE, Math.min(1, elv * 1.6));
    sunDisc.visible = true;
  } else {
    sunLight.intensity = 0;
    sunDisc.visible = false;
  }
  sunLight.position.set(tgt.x + sunDir.x * 620, Math.max(tgt.y + sunDir.y * 620, 60), tgt.z + sunDir.z * 620);
  sunLight.target.position.copy(tgt);
  sunLight.target.updateMatrixWorld();
  sunDisc.position.set(tgt.x + sunDir.x * 2100, tgt.y + sunDir.y * 2100 + 40, tgt.z + sunDir.z * 2100);
  sunHalo.position.copy(sunDisc.position);
  sunHalo.visible = sunDisc.visible;
  if (elv > 0.32) skyCol.copy(DAY);
  else if (elv > 0.14) skyCol.copy(HORIZON).lerp(DAY, (elv - 0.14) / 0.18);
  else if (elv > 0) skyCol.copy(SUNSET).lerp(HORIZON, elv / 0.14);
  else if (elv > -0.14) skyCol.copy(NIGHT).lerp(SUNSET, (elv + 0.14) / 0.14);
  else skyCol.copy(NIGHT);
  // 环境光按天气插值:晴天走低环境光拿对比,阴雨雾天把被云挡掉的直射换成漫射天光,
  // 否则场景会发灰发闷(weatherDim=1 时等价于晴天那组系数)
  const dayA = Math.max(0, elv);
  const ambSunny = 0.12 + dayA * 0.075;
  const ambOvercast = 0.14 + dayA * 0.68; // 低照度项也要随日落收掉，否则阴天的夜像蒙了一层灰
  hemi.intensity = ambOvercast + (ambSunny - ambOvercast) * weatherDim;
  fillLight.intensity = 0.05 + dayA * 0.02;
  // 地面补光跟着天黑收掉，否则夜里总平图还亮着
  groundMapMat.emissiveIntensity = 0.55 * (1 - THREE.MathUtils.clamp(-elv * 2.2, 0, 1));
  // 环境贴图同理：常亮的环境光等于给整城挂了一盏补光灯，夜里必须压下去
  scene.environmentIntensity = 0.22 * (0.22 + 0.78 * Math.min(1, dayA * 1.4));
  // 天空穹顶配色
  const u = skyDomeMat.uniforms;
  const cT = u.topCol.value, cM = u.midCol.value, cB = u.botCol.value;
  if (elv > 0.32) { cT.copy(D_TOP); cM.copy(D_MID); cB.copy(D_BOT); }
  else if (elv > 0.14) {
    const t = (elv - 0.14) / 0.18;
    cT.copy(H_TOP).lerp(D_TOP, t); cM.copy(H_MID).lerp(D_MID, t); cB.copy(H_BOT).lerp(D_BOT, t);
  } else if (elv > 0) {
    const t = elv / 0.14;
    cT.copy(S_TOP).lerp(H_TOP, t); cM.copy(S_MID).lerp(H_MID, t); cB.copy(S_BOT).lerp(H_BOT, t);
  } else if (elv > -0.14) {
    const t = (elv + 0.14) / 0.14;
    cT.copy(N_TOP).lerp(S_TOP, t); cM.copy(N_MID).lerp(S_MID, t); cB.copy(N_BOT).lerp(S_BOT, t);
  } else { cT.copy(N_TOP); cM.copy(N_MID); cB.copy(N_BOT); }
  u.sunDir.value.copy(sunDir);
  u.sunGlow.value = 0.12 + Math.max(0, elv) * 0.55;
}

// ---------- 天气 ----------
const WEATHER = {
  sunny:  { dim: 1, blend: 0, sky: 0xffffff, fogNear: 900, fogFar: 2600, tint: 0xffffff },
  cloudy: { dim: 0.72, blend: 0.62, sky: 0x93a1ae, fogNear: 700, fogFar: 2100, tint: 0xc8ced4 },
  rain:   { dim: 0.42, blend: 0.78, sky: 0x6f7f8e, fogNear: 420, fogFar: 1500, tint: 0xb2bcc6 },
  storm:  { dim: 0.28, blend: 0.86, sky: 0x4a5560, fogNear: 300, fogFar: 1100, tint: 0x9aa4ae },
  snow:   { dim: 0.6, blend: 0.6, sky: 0xb9c4cf, fogNear: 380, fogFar: 1400, tint: 0xe3e9ee },
  fog:    { dim: 0.55, blend: 0.92, sky: 0xaeb6bd, fogNear: 50, fogFar: 520, tint: 0xb8bec4 },
};
// 预生成颜色对象，避免逐帧 new THREE.Color
for (const w of Object.values(WEATHER)) {
  w.skyColor = new THREE.Color(w.sky);
  w.tintColor = new THREE.Color(w.tint);
}
const weatherState = { mode: 'sunny', flash: 0, flashTimer: 0 };
scene.fog = new THREE.Fog(0xffffff, 900, 2600);
const focusState = { active: false, center: null, saved: null, stage: null };

function setWeather(mode) {
  weatherState.mode = mode;
  const w = WEATHER[mode];
  weatherDim = w.dim;
  weatherBlend = w.blend;
  rain.visible = mode === 'rain' || mode === 'storm';
  snow.visible = mode === 'snow';
  if (mode !== 'storm') weatherState.flash = 0;
  document.querySelectorAll('.weatherbox button').forEach((b) => b.classList.toggle('on', b.dataset.w === mode));
}
function updateSkyFog() {
  // Unity 模式下背景交给底层渲染器，这里不能再去写 scene.background（已置 null）
  if (UNITY.on) {
    scene.fog.color.set(0x000000);
    scene.fog.near = 9000;
    scene.fog.far = 20000;
    return;
  }
  if (focusState.active) {
    scene.background.set(0x050b14);
    scene.fog.color.set(0x050b14);
    // 透视里雾当景深用：近处实、远端退到背景，剖面才有纵深感
    scene.fog.near = 70;
    scene.fog.far = 900;
    return;
  }
  const w = WEATHER[weatherState.mode];
  // 夜里的云不反光，天气色要按天色衰减，否则阴天入夜后整屏发灰像阴天白天
  const nightK = THREE.MathUtils.clamp(-sunElvAt(timeState.hour) * 2.2, 0, 1);
  fogCol.copy(skyCol).lerp(w.skyColor, weatherBlend * (1 - nightK * 0.82));
  scene.background.copy(fogCol);
  scene.fog.color.copy(fogCol);
  scene.fog.near = w.fogNear;
  scene.fog.far = w.fogFar;
  const nightDim = 1 - nightK * 0.82;
  groundMapMat.color.copy(w.tintColor).multiplyScalar(nightDim);
  groundPlainMat.color.copy(w.tintColor).multiplyScalar(nightDim);
  // 卫星底图整体压暗（0.42），突出医院主体；夜里随 nightDim 进一步变暗
  const MAP_DIM = 0.42;
  for (const child of mapGroup.children) {
    if (child.material && child.material.color) child.material.color.setRGB(nightDim * 0.9 * MAP_DIM, nightDim * 0.95 * MAP_DIM, nightDim * 1.04 * MAP_DIM);
  }
  // 天空穹顶与天气融合；白云在晴天/多云显示
  skyDomeMat.uniforms.weatherCol.value.set(w.sky);
  skyDomeMat.uniforms.weatherBlend.value = weatherBlend * (1 - nightK * 0.82);
  cloudGroup.visible = weatherState.mode === 'sunny' || weatherState.mode === 'cloudy';
}

// ---------- 雨 ----------
const RAIN_N = 2600, R_R = 280, R_H = 140;
const rainArr = new Float32Array(RAIN_N * 6);
const rainSpd = new Float32Array(RAIN_N);
for (let i = 0; i < RAIN_N; i++) {
  rainArr[i * 6] = (Math.random() * 2 - 1) * R_R;
  rainArr[i * 6 + 2] = (Math.random() * 2 - 1) * R_R;
  rainArr[i * 6 + 1] = Math.random() * R_H;
  rainArr[i * 6 + 3] = rainArr[i * 6];
  rainArr[i * 6 + 5] = rainArr[i * 6 + 2];
  rainArr[i * 6 + 4] = rainArr[i * 6 + 1] - 1.6;
  rainSpd[i] = 55 + Math.random() * 25;
}
const rainGeo = new THREE.BufferGeometry();
rainGeo.setAttribute('position', new THREE.BufferAttribute(rainArr, 3));
const rain = new THREE.LineSegments(
  rainGeo,
  new THREE.LineBasicMaterial({ color: 0x8fa8bd, transparent: true, opacity: 0.5 })
);
rain.frustumCulled = false;
rain.visible = false;
scene.add(rain);

function updateRain(dt, cam) {
  const boost = weatherState.mode === 'storm' ? 1.7 : 1;
  for (let i = 0; i < RAIN_N; i++) {
    const o = i * 6;
    let y = rainArr[o + 1] - rainSpd[i] * dt * boost;
    if (y < 0) y += R_H;
    rainArr[o + 1] = y;
    rainArr[o + 4] = y - 1.6;
    let x = rainArr[o];
    if (x - cam.x > R_R) x -= R_R * 2; else if (x - cam.x < -R_R) x += R_R * 2;
    rainArr[o] = x; rainArr[o + 3] = x;
    let z = rainArr[o + 2];
    if (z - cam.z > R_R) z -= R_R * 2; else if (z - cam.z < -R_R) z += R_R * 2;
    rainArr[o + 2] = z; rainArr[o + 5] = z;
  }
  rainGeo.attributes.position.needsUpdate = true;
}

// ---------- 雪 ----------
const SNOW_N = 2400, S_R = 280, S_H = 150;
const snowArr = new Float32Array(SNOW_N * 3);
const snowSpd = new Float32Array(SNOW_N);
const snowPh = new Float32Array(SNOW_N);
const snowAmp = new Float32Array(SNOW_N);
for (let i = 0; i < SNOW_N; i++) {
  snowArr[i * 3] = (Math.random() * 2 - 1) * S_R;
  snowArr[i * 3 + 1] = Math.random() * S_H;
  snowArr[i * 3 + 2] = (Math.random() * 2 - 1) * S_R;
  snowSpd[i] = 2.5 + Math.random() * 4;
  snowPh[i] = Math.random() * Math.PI * 2;
  snowAmp[i] = 0.6 + Math.random() * 2.2;
}
function makeCottonSnowTexture(size = 96) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const half = size / 2;
  const puff = (x, y, r, a) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(255,255,255,${a})`);
    g.addColorStop(0.55, `rgba(255,255,255,${a * 0.72})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };
  // 不规则棉团：中心 + 错落的小棉絮
  puff(half, half, half * 0.42, 0.92);
  puff(half + half * 0.3, half - half * 0.1, half * 0.3, 0.85);
  puff(half - half * 0.28, half + half * 0.14, half * 0.28, 0.85);
  puff(half - half * 0.12, half - half * 0.32, half * 0.26, 0.8);
  puff(half + half * 0.2, half + half * 0.3, half * 0.24, 0.8);
  puff(half + half * 0.42, half + half * 0.14, half * 0.18, 0.62);
  puff(half - half * 0.4, half - half * 0.16, half * 0.16, 0.58);
  puff(half + half * 0.02, half - half * 0.42, half * 0.15, 0.52);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const snowGeo = new THREE.BufferGeometry();
snowGeo.setAttribute('position', new THREE.BufferAttribute(snowArr, 3));
const snow = new THREE.Points(
  snowGeo,
  new THREE.PointsMaterial({
    color: 0xffffff,
    size: 6.2,
    map: makeCottonSnowTexture(),
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  })
);
snow.frustumCulled = false;
snow.visible = false;
scene.add(snow);

function updateSnow(dt, cam, t) {
  for (let i = 0; i < SNOW_N; i++) {
    const o = i * 3;
    let y = snowArr[o + 1] - snowSpd[i] * dt;
    if (y < 0) y += S_H;
    snowArr[o + 1] = y;
    let x = snowArr[o] + Math.sin(t * 1.1 + snowPh[i]) * snowAmp[i] * dt * 1.4;
    if (x - cam.x > S_R) x -= S_R * 2; else if (x - cam.x < -S_R) x += S_R * 2;
    snowArr[o] = x;
    let z = snowArr[o + 2] + Math.cos(t * 0.9 + snowPh[i]) * snowAmp[i] * dt;
    if (z - cam.z > S_R) z -= S_R * 2; else if (z - cam.z < -S_R) z += S_R * 2;
    snowArr[o + 2] = z;
  }
  snowGeo.attributes.position.needsUpdate = true;
}

function makeLabel(text, bg = 'rgba(255,255,255,0.94)', fg = '#2b3a4a', scale = 1) {
  const fs = Math.round(38 * scale);
  const padX = Math.round(22 * scale);
  const ch = Math.round(56 * scale);
  const probe = document.createElement('canvas').getContext('2d');
  probe.font = `600 ${fs}px "Microsoft YaHei", sans-serif`;
  const w = Math.ceil(probe.measureText(text).width) + padX;
  const c = document.createElement('canvas');
  c.width = w; c.height = ch;
  const g = c.getContext('2d');
  const r = Math.min(Math.round(11 * scale), ch / 2);
  g.beginPath();
  g.moveTo(r, 1);
  g.arcTo(w - 1, 1, w - 1, ch - 1, r);
  g.arcTo(w - 1, ch - 1, 1, ch - 1, r);
  g.arcTo(1, ch - 1, 1, 1, r);
  g.arcTo(1, 1, w - 1, 1, r);
  g.closePath();
  g.fillStyle = bg;
  g.fill();
  g.strokeStyle = 'rgba(90,120,140,0.28)';
  g.lineWidth = 1;
  g.stroke();
  g.font = `600 ${fs}px "Microsoft YaHei", sans-serif`;
  g.fillStyle = fg;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, w / 2, ch / 2 + scale);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true, fog: false }));
  sp.renderOrder = 10;
  const h = 8 * scale;
  sp.scale.set((w / ch) * h, h, 1);
  return sp;
}

// ---------- 机器人信标（光柱 + 地面光环 + 楼层标签，隔墙可见） ----------
const BEACONS = [];
const beaconGlowTex = (function () {
  const c = document.createElement('canvas');
  c.width = c.height = 96;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(48, 48, 0, 48, 48, 48);
  gr.addColorStop(0, 'rgba(190,240,255,0.95)');
  gr.addColorStop(0.25, 'rgba(120,215,255,0.45)');
  gr.addColorStop(1, 'rgba(80,180,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 96, 96);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
})();
// 信标只保留光柱 + 光环 + 辉光；楼层文字由跟随信息窗显示，不再挂头顶标签
function addBeacon(g) {
  const mkMat = (opacity) => new THREE.MeshBasicMaterial({
    color: 0x4dc3ff, transparent: true, opacity, depthTest: false, depthWrite: false,
    side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false,
  });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.78, 1, 12, 1, true), mkMat(0.3));
  beam.position.y = 3.1;
  beam.scale.set(1, 4.4, 1);
  beam.renderOrder = 60;
  g.add(beam);
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.95, 1.3, 30), mkMat(0.8));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.07;
  ring.renderOrder = 61;
  g.add(ring);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: beaconGlowTex, color: 0x4dc3ff, transparent: true, opacity: 0.7,
    depthTest: false, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
  }));
  glow.scale.set(3.6, 3.6, 1);
  glow.renderOrder = 61;
  g.add(glow);
  const b = { beam, ring, glow, phase: Math.random() * Math.PI * 2 };
  BEACONS.push(b);
  return b;
}

// ---------- 加载过渡 ----------
// 注意：此处位于 $ 助手定义之前，直接用 document.getElementById
const loaderEl = document.getElementById('loader'), loaderText = document.getElementById('loader-text'), loaderPct = document.getElementById('loader-pct');
let loaderBusy = 0;
function showLoader(text) {
  loaderBusy++;
  loaderText.textContent = text;
  loaderPct.textContent = '';
  loaderEl.style.display = 'flex';
  loaderEl.style.pointerEvents = 'auto';
  requestAnimationFrame(() => { loaderEl.style.opacity = '1'; });
}
function hideLoader() {
  loaderBusy = Math.max(0, loaderBusy - 1);
  if (loaderBusy > 0) return;
  loaderEl.style.opacity = '0';
  loaderEl.style.pointerEvents = 'none';
  setTimeout(() => { if (loaderBusy === 0) loaderEl.style.display = 'none'; }, 900);
}
function setLoaderPct(p) { loaderPct.textContent = Math.round(p) + '%'; }

// 切入/切出透视的过渡遮罩：先把重活（壳体边线、楼层截面）盖住，再随相机飞行淡出
function focusVeil(on, text) {
  const el = document.getElementById('focus-veil');
  const label = document.getElementById('focus-veil-text');
  if (!el) return Promise.resolve();
  if (label) label.textContent = on ? (text || '') : '';
  if (on) {
    el.style.pointerEvents = 'auto';
    requestAnimationFrame(() => { el.style.opacity = '1'; });
    return new Promise((r) => setTimeout(r, 180));
  }
  el.style.opacity = '0';
  el.style.pointerEvents = 'none';
  return Promise.resolve();
}

// ---------- 整体模型（按需加载） ----------
const realGroup = new THREE.Group();
let realModelRef = null; // { obj, cx, cy, cz }：模型中心基准，供实时配准
// 三处影像控制点拟合，非测绘坐标；旧投影下的本地校准值不再复用。
const REAL_CAL = { x: 86.7, z: -8.5, rotDeg: -14.12 };
try {
  const savedCal = JSON.parse(localStorage.getItem('dt.realmodel.v2') || 'null');
  if (savedCal) {
    if (typeof savedCal.x === 'number') REAL_CAL.x = savedCal.x;
    if (typeof savedCal.z === 'number') REAL_CAL.z = savedCal.z;
    if (typeof savedCal.rotDeg === 'number') REAL_CAL.rotDeg = savedCal.rotDeg;
  }
} catch { /* 忽略损坏的校准值 */ }
// 把真实模型按配准参数放到场景（模型中心归零 + 旋转 + 平移）
function applyRealCal() {
  if (!realModelRef) return;
  const { obj, cx, cy, cz } = realModelRef;
  const theta = (REAL_CAL.rotDeg * Math.PI) / 180;
  const cos = Math.cos(theta), sin = Math.sin(theta);
  obj.rotation.y = theta;
  obj.position.set(REAL_CAL.x - cx * cos - cz * sin, -cy, REAL_CAL.z + cx * sin - cz * cos);
  obj.updateMatrixWorld(true);
  if (realLoaded) {
    const previous = campusFocus?.clone();
    const focus = computeCampusFocus();
    if (previous && focus && overviewCam) {
      const delta = focus.clone().sub(previous);
      overviewCam.pos.add(delta);
      overviewCam.look.add(delta);
    }
    liveBuildingXf.clear();
  }
  dropShellCache(); // 模型位置变了，缓存的壳体会错位
}
scene.add(realGroup);
const realBuildings = new Map(); // 楼名 -> mesh（2号楼/6号楼 可点击分层）
let realLoaded = false;
let realLoading = false;
let overviewCam = null;

let campusFocus = null; // 医院主体中心（楼群面积加权）
let campusRadius = 120;

function computeCampusFocus() {
  const bb = new THREE.Box3();
  let areaSum = 0;
  const acc = new THREE.Vector3();
  realBuildings.forEach((g) => {
    const b = new THREE.Box3().setFromObject(g);
    const sz = b.getSize(new THREE.Vector3());
    const area = sz.x * sz.z;
    const c = b.getCenter(new THREE.Vector3());
    acc.x += c.x * area; acc.z += c.z * area;
    areaSum += area;
    bb.expandByObject(g);
  });
  if (areaSum <= 0) return null;
  campusFocus = new THREE.Vector3(acc.x / areaSum, 0, acc.z / areaSum);
  const sz = bb.getSize(new THREE.Vector3());
  campusRadius = Math.max(Math.hypot(sz.x, sz.z) * 0.5, 100);
  syncViewLimit();
  return campusFocus;
}

// 新导出的树是 657 个独立 mesh，但只共享 10 个几何。直接开是 2100+ draw call
// （实测 14ms/帧），合并成 InstancedMesh 后只剩 13 个 draw call，GPU 侧 9.7M
// 三角形也只增加 ~0.1ms，院区绿化才开得起。
function buildTreeInstances(root) {
  const shu = root.name === 'shu' ? root : root.getObjectByName('shu');
  if (!shu) return null;
  shu.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(shu.matrixWorld).invert();
  const meshes = [];
  shu.traverse((o) => { if (o.isMesh) meshes.push(o); });
  if (!meshes.length) return null;
  const buckets = new Map();
  for (const m of meshes) {
    const key = m.geometry.uuid + '|' + m.material.uuid;
    if (!buckets.has(key)) buckets.set(key, { geo: m.geometry, mat: m.material, list: [] });
    buckets.get(key).list.push(m);
  }
  const group = new THREE.Group();
  group.name = '树木实例';
  const mtx = new THREE.Matrix4();
  for (const b of buckets.values()) {
    const inst = new THREE.InstancedMesh(b.geo, b.mat, b.list.length);
    b.list.forEach((m, i) => { mtx.multiplyMatrices(inv, m.matrixWorld); inst.setMatrixAt(i, mtx); });
    inst.instanceMatrix.needsUpdate = true;
    inst.castShadow = true;
    inst.receiveShadow = true;
    inst.frustumCulled = false;
    group.add(inst);
  }
  for (const m of meshes) m.visible = false;
  shu.add(group);
  return group;
}
let treeInstances = null;

// 树叶本来是 BLEND 半透明（不写深度、进透明排序队列）：14.8M 三角形既慢，
// 又会被画质档位/透明排序连带藏掉。改成 alphaTest 抠图后走不透明队列单遍绘制，
// 又快又不会再凭空消失。
function optimizeTreeMats(root) {
  root.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (m.transparent && !m.alphaTest) {
        m.alphaTest = 0.3;
        m.transparent = false;
        m.depthWrite = true;
        m.needsUpdate = true;
      }
    }
  });
}

// 树木从整体模型里拆出来单独成包（树.glb）。它和整体模型共用同一套建模坐标，
// 挂到模型节点下就自动继承配准（平移/旋转/缩放），不用另外算位置。
// 地面/公园景观同样是从整体模型里拆出来的独立包，坐标与整体模型一致，
// 照样挂到模型节点下继承配准；它们体量不大（12.7 万 / 49.8 万顶点），不用实例化。
const SCENERY = [
  { file: '/models/models/地面景观.glb?v=73be4a43', name: '地面景观' },
  { file: '/models/models/公园景观.glb?v=71740f91', name: '公园景观' },
];
// 树木/景观异步加载完成前，自动画质不开始测帧率：实例化这类大几何的突发帧
// 会拉低采样窗口的帧率，把本应 high 的机器误判成 medium，树就被隐藏了。
let sceneDecorDone = false;
let pendingDecor = 0;
function markDecorDone() {
  if (--pendingDecor <= 0) sceneDecorDone = true;
}
function loadScenery(parent) {
  for (const item of SCENERY) {
    pendingDecor++;
    makeGLTFLoader().load(item.file, (gltf) => {
      const root = gltf.scene;
      root.name = item.name;
      root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      parent.add(root);
      console.log('[场景]', item.name, '已加载');
      markDecorDone();
    }, undefined, (e) => { console.warn('[场景]', item.name, '加载失败', e); markDecorDone(); });
  }
}

function loadScatterTrees(parent) {
  pendingDecor++;
  const onDone = () => markDecorDone();
  const onFail = () => {
    console.warn('[树木] 加载失败，重试一次');
    makeGLTFLoader().load('/models/models/树.glb?v=9ab27142', (gltf) => {
      attachTreeGltf(gltf, parent);
      onDone();
    }, undefined, () => { console.warn('[树木] 重试仍失败'); onDone(); });
  };
  makeGLTFLoader().load('/models/models/树.glb?v=9ab27142', (gltf) => {
    attachTreeGltf(gltf, parent);
    onDone();
  }, undefined, onFail);
}
function attachTreeGltf(gltf, parent) {
  const root = gltf.scene;
  root.name = '树木';
  parent.add(root);
  const shuNode = root.getObjectByName('shu') || root;
  optimizeTreeMats(shuNode);
  treeInstances = buildTreeInstances(root);
  if (treeInstances) treeInstances.visible = QUALITY.value !== 'low';
  console.log('[树木] 实例化', treeInstances ? treeInstances.children.length : 0, '组，',
    treeInstances ? treeInstances.children.reduce((n, g) => n + g.count, 0) : 0, '棵');
}

// 模型导出时可能给节点名加序号（如 1号楼003），与中控 buildingName 对齐
const NODE_NAME_FIX = { '1号楼003': '1号楼' };

// 建筑透明度（工作台设置）作用于精模全部楼栋 + 连廊，地形/斑马线保持实心。
// 直接给楼栋开 transparent 会因为同一栋楼各材质块的排序随视角抖动而闪烁，
// 所以先用只写深度的副本垫一遍（排在所有不透明物体之后），正片关深度写入、只叠最近一层表面。
const bldFade = { mats: [], pre: null, on: null };
function setupBuildingFade(obj) {
  const cloned = new Map();
  const seen = new Set();
  const pre = new THREE.Group();
  pre.name = '建筑深度预通道';
  const preMat = (side) => new THREE.MeshBasicMaterial({
    colorWrite: false, side, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  const preFront = preMat(THREE.FrontSide), preDouble = preMat(THREE.DoubleSide);
  const roots = [...realBuildings.values(), obj.getObjectByName('连廊')].filter(Boolean);
  for (const root of roots) {
    root.traverse((o) => {
      if (!o.isMesh || !o.visible || seen.has(o) || Array.isArray(o.material)) return;
      seen.add(o);
      let m = cloned.get(o.material);
      if (!m) {
        // 克隆一份：楼栋与地形可能共用材质，不能把地形一起调透明
        m = o.material.clone();
        m.userData.fadeBase = { opacity: m.opacity, transparent: m.transparent, depthWrite: m.depthWrite, renderOrder: m.renderOrder };
        cloned.set(o.material, m);
        bldFade.mats.push(m);
      }
      o.material = m;
      if (m.userData.fadeBase.transparent) return; // 原本就是混合材质（玻璃），只缩放不透明度
      const d = new THREE.Mesh(o.geometry, m.side === THREE.DoubleSide ? preDouble : preFront);
      // 世界矩阵直接抄源网格，保证两遍绘制的深度逐位一致
      d.matrixAutoUpdate = false;
      d.updateMatrixWorld = function () { this.matrixWorld.copy(o.matrixWorld); };
      d.raycast = () => {};
      d.renderOrder = 9999;
      pre.add(d);
    });
  }
  obj.add(pre);
  bldFade.pre = pre;
  bldFade.on = null;
  syncOpacity();
}

function loadRealModel() {
  if (realLoaded || realLoading) return;
  realLoading = true;
  showLoader('正在加载整体模型…');
  // ?v= 取模型文件 sha256 前 8 位：换模型时改这里，让已经缓存过旧文件的浏览器立即重新下载
  makeGLTFLoader().load('/models/models/整体.glb?v=49d65f22', async (gltf) => {
    const obj = gltf.scene;
    const rawBox = new THREE.Box3().setFromObject(obj);
    const rawSize = rawBox.getSize(new THREE.Vector3());
    let s = 1;
    if (Math.max(rawSize.x, rawSize.y, rawSize.z) > 1000) s = 0.001; // 单位 mm → m（院区级模型为米制，不缩放）
    obj.scale.setScalar(s);
    obj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj);
    const size = box.getSize(new THREE.Vector3());
    // 先注册楼栋并顺手攒楼栋包围盒：配准基准必须取"楼栋"，不能取整包
    // 配准基准只取"老院区"这七栋：新增的 8/9/10 号楼会把楼栋包围盒中心拉偏，
    // 直接用会让整个院区相对底图/城市挪位。
    const ANCHOR_BUILDINGS = new Set(['1号楼', '2号楼', '3号楼', '5号楼', '5号楼01', '6号楼', '7号楼', '12号楼']);
    const refBox = new THREE.Box3();
    obj.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        // 模型里的贴片树按要求隐藏：老导出是 shu12 这种，新导出是 shu 组 + shu03_primitive0
        if (/^shu(\d|$)/i.test(o.name)) o.visible = false;
        // 整体 GLB 自带的“氛围建筑”是旧版周边白模(透明 BLEND)，与百度建筑体量重复
        if (o.name === '氛围建筑') o.visible = false;
      }
      // 注册所有楼栋节点（含 5号楼01 等拆分塔楼），供实时机器人落位
      // 导出偶尔会给节点加序号后缀（如 1号楼003），这里统一回中控的 buildingName
      const nm = NODE_NAME_FIX[o.name] || o.name;
      if (nm && /号楼\d*$/.test(nm) && (o.isMesh || o.children.length > 0)) {
        o.userData.buildingName = nm;
        o.traverse((c) => { if (c.isMesh) c.userData.buildingName = nm; });
        realBuildings.set(nm, o);
        if (o.children.length && ANCHOR_BUILDINGS.has(nm)) refBox.expandByObject(o);
      }
    });
    const shuNode = obj.getObjectByName('shu');
    if (shuNode) { optimizeTreeMats(shuNode); treeInstances = buildTreeInstances(shuNode); }
    // 树只在手动“低”档关闭：自动画质最多降到“中”，树永远在
    if (treeInstances) treeInstances.visible = QUALITY.value !== 'low';
    if (refBox.isEmpty()) refBox.copy(box);
    const c = refBox.getCenter(new THREE.Vector3());
    // 旧版是按"整包几何中心"配准的，而整包中心比楼栋中心偏 (+25.9, -12.7)；
    // 新导出多了地形和树，整包中心被拉走，所以基准改成"楼栋中心 + 这个历史偏移"，
    // 院区与底图/城市、以及 REAL_CAL 里的标定值都保持原样
    // 配准基准写死：几次导出里楼栋的建模坐标系一直没变，用常量比每次重算稳。
    // 之前按"楼栋包围盒中心 + 偏移"算，新增 8/9/10 号楼或某栋楼体微调都会让院区漂 1~30m。
    const ANCHOR = { x: 136.3, z: -22.35 };
    realModelRef = { obj, cx: ANCHOR.x, cy: refBox.min.y, cz: ANCHOR.z };
    applyRealCal();
    console.log('[模型] 配准 旋转', REAL_CAL.rotDeg, '° 平移', REAL_CAL.x + 'm,' + REAL_CAL.z + 'm',
      '楼栋包围盒', refBox.getSize(new THREE.Vector3()).toArray().map((v) => +v.toFixed(1)).join('x'));
    realGroup.add(obj);
    setupBuildingFade(obj);
    realLoaded = true; // 6号楼 直接用整体模型里的节点（实测与独立 6号楼.glb 像素差 0.26%）
    loadScatterTrees(obj); // 树单独成包，异步补进来，不挡首屏
    loadScenery(obj);      // 地面/公园景观同理
    schedulePrewarm();
    realLoading = false;
    realGroup.visible = document.getElementById('tg-real').checked;
    const r = Math.max(size.x, size.y, size.z) * s;
    // 初始视角：直接采用供应商场景的初始机位（Unity {x:76.3, z:194.7, h:106.5} 反解到我们世界），
    // 那边的高楼和城市更密，原来按半径推算的方位角会被新加的玻璃塔挡住
    const focus = computeCampusFocus() || new THREE.Vector3(0, 0, 0);
    if (vignettePlane) vignettePlane.position.set(focus.x, 0.6, focus.z);
    const rad = campusRadius;
    // 构图按"院区占满画面"重新收：比供应商初始机位近约 12%，主塔楼居左、裙楼居中
    const iv = new THREE.Vector3(-11, 99, 150);
    const it = new THREE.Vector3(41, 30, 16);
    flyToPos(iv, it);
    controls.maxDistance = 380; // 最多拉到 380m，主体保持是院区
    overviewCam = { pos: iv, look: it };
    maybeAutoUnity(); // 先隐藏自有世界层再撤 loading，避免先看到一帧 glb
    hideLoader();
  }, (ev) => {
    if (ev.total) setLoaderPct((ev.loaded / ev.total) * 100);
  }, (e) => {
    console.warn('整体模型加载失败', e);
    realLoading = false;
    hideLoader();
  });
}

// 空闲预热：透视最贵的是壳体边线（2号楼约 13 万条边）和逐层截面扫描，
// 提前在空闲时算好，单击进入就只剩 add + 相机飞行。
let prewarmed = false;
function prewarmDemos(retry = 0) {
  if (prewarmed) return;
  const names = ['2号楼', '6号楼'].filter((n) => realBuildings.get(n));
  // 模型/中控目录都可能还没就绪，等到齐了再预热（最多等 ~16s）
  if ((!names.length || !names.some((n) => floorInfoFor(n))) && retry < 8) {
    setTimeout(() => prewarmDemos(retry + 1), 2000);
    return;
  }
  if (!names.length) return;
  for (const name of names) {
    buildingVertices(realBuildings.get(name));
    prepareShell(name);
    const info = floorInfoFor(name);
    if (!info) continue;
    for (const n of info.floors) modelBandFrame(name, info.baseY + (n - 1) * info.h);
    for (const n of info.floors) cadPlanFor(name, n);
  }
  prewarmed = true;
  console.log('[预热] 2/6号楼壳体与楼层截面已就绪');
  // 真机模型 8~12MB/台，也趁空闲先拉，单击进透视时就不用等
  setTimeout(prefetchRobotModels, 4000);
}

// 预热机器人模型：只按当前真实在线设备的机型预热，最多 2 类，避免把大模型全下下来
function prefetchRobotModels() {
  const conn = navigator.connection;
  if (conn && (conn.saveData || /(^|-)2g$|(^|-)3g$/.test(conn.effectiveType || ''))) return;
  const wanted = new Set();
  for (const mk of liveMarkers.values()) {
    if (!mk.modelType || wanted.has(mk.modelType)) continue;
    if (wanted.size >= 2) break;
    wanted.add(mk.modelType);
  }
  for (const type of wanted) {
    const file = LIVE_TYPE_FILES[type];
    if (!file || gltfCache.has(file)) continue;
    makeGLTFLoader().loadAsync(file)
      .then((gltf) => { gltfCache.set(file, gltf); console.log('[预热] 机器人模型', file.split('/').pop()); })
      .catch(() => {});
  }
}
// 预热不抢首屏：模型就绪后趁空闲做；省流量/2G 直接跳过
let prewarmScheduled = false;
function schedulePrewarm() {
  if (prewarmScheduled) return;
  prewarmScheduled = true;
  const conn = navigator.connection;
  if (conn && (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || ''))) return;
  const run = () => {
    if ('requestIdleCallback' in window) requestIdleCallback(() => prewarmDemos(), { timeout: 8000 });
    else setTimeout(() => prewarmDemos(), 1200);
  };
  run();
}
schedulePrewarm();

loadRealModel();

const gltfCache = new Map();



const holoMat = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  side: THREE.DoubleSide,
  fog: true,
  uniforms: {
    uColor: { value: new THREE.Color(0xcfe4f4) },
    uRim: { value: new THREE.Color(0x2e6fa8) },
    uMinO: { value: 0.14 },
    uMaxO: { value: 0.44 },
    uPow: { value: 1.55 },
    uTime: { value: 0 },
    uCutY: { value: 1e6 }, // 掀顶：世界 Y 高于此值的片元丢弃，默认不裁
    uGain: { value: 1.0 }, // 建筑透明度（工作台设置）：整体乘在壳体透明度上
    fogColor: { value: new THREE.Color(0xffffff) },
    fogNear: { value: 900 },
    fogFar: { value: 2600 },
  },
  vertexShader: `
    varying vec3 vPosW;
    varying vec3 vNrmW;
    #include <fog_pars_vertex>
    void main() {
      vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
      vPosW = (modelMatrix * vec4(position, 1.0)).xyz;
      vNrmW = normalize(mat3(modelMatrix) * normal);
      gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }
  `,
  fragmentShader: `
    uniform vec3 uColor;
    uniform vec3 uRim;
    uniform float uMinO;
    uniform float uMaxO;
    uniform float uPow;
    uniform float uTime;
    uniform float uCutY;
    uniform float uGain;
    varying vec3 vPosW;
    varying vec3 vNrmW;
    #include <fog_pars_fragment>
    void main() {
      // 掀顶：选中层以上的壳体直接丢弃，留下剖口
      if (vPosW.y > uCutY) discard;
      vec3 V = normalize(cameraPosition - vPosW);
      float ndv = abs(dot(normalize(vNrmW), V));
      float fr = pow(1.0 - ndv, uPow);
      float a = mix(uMinO, uMaxO, fr);
      vec3 col = mix(uColor, uRim, fr * 0.9);
      // 剖口高光：紧贴切面上沿亮一圈，读起来是被剖开的截面而不是模型缺了一块
      float cutGlow = uCutY < 1e5 ? smoothstep(uCutY - 3.0, uCutY - 0.2, vPosW.y) : 0.0;
      a = min(1.0, a + cutGlow * 0.36);
      col += uRim * cutGlow * 0.6;
      // 剖面以下渐淡：离剖口越远越虚，视线自然落在被剖开的那层
      if (uCutY < 1e5) {
        float below = smoothstep(uCutY - 28.0, uCutY - 1.0, vPosW.y);
        a *= 0.45 + 0.55 * below;
      }
      float band = fract(vPosW.y * 0.045 - uTime * 0.05);
      col += uRim * smoothstep(0.0, 0.10, band) * smoothstep(0.30, 0.10, band) * 0.55;
      a = min(1.0, a * uGain);
      gl_FragColor = vec4(col, a);
      #include <fog_fragment>
    }
  `,
});
function flyToPos(pos, look) { if (cruiseState.on) stopCruise(); flyTarget = { pos, look }; }

// ---------- 掀顶：选中某层就把该层以上的壳体切掉 ----------
// 网格走着色器 discard（holoMat 是自定义 ShaderMaterial，不吃 clippingPlanes），
// 边线走内置材质的裁剪面；两者共用同一个 y，动画时一起往下走，看起来像顶盖被剖开。
const CUT = { plane: new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e6), anim: null };
function setCutY(y) {
  holoMat.uniforms.uCutY.value = y;
  CUT.plane.constant = y;
}
function cutTo(y, dur = 340) {
  CUT.anim = { from: holoMat.uniforms.uCutY.value, to: y, t0: performance.now(), dur };
}
function stepCut() {
  if (!CUT.anim) return;
  const k = Math.min(1, (performance.now() - CUT.anim.t0) / CUT.anim.dur);
  const e = 1 - (1 - k) ** 3;
  setCutY(CUT.anim.from + (CUT.anim.to - CUT.anim.from) * e);
  if (k >= 1) CUT.anim = null;
}

// ---------- 物流设备模型 ----------
// 设置项已移除：保持空组（聚焦模式显隐列表里引用）
const devicesGroup = new THREE.Group();
devicesGroup.visible = false;
scene.add(devicesGroup);

// ---------- 面板 ----------
const $ = (id) => document.getElementById(id);
let flyTarget = null;

// ---------- 开关 ----------
$('tg-tex').onchange = (e) => { ground.material = e.target.checked ? groundMapMat : groundPlainMat; };
$('tg-real').onchange = (e) => {
  if (e.target.checked) {
    if (!realLoaded) { loadRealModel(); return; }
    realGroup.visible = true;
  } else {
    realGroup.visible = false;
  }
};
// 物流设备模型开关已从设置中移除：保持默认关闭
devicesGroup.visible = false;

// ---------- 时间/天气 UI ----------
const timeSlider = $('time-slider'), timeVal = $('time-val'), timePlay = $('time-play');
function fmtTime(h) {
  const hh = Math.floor(h), mm = Math.floor((h - hh) * 60);
  return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
}
function syncTimeUI() {
  timeSlider.value = timeState.hour;
  timeVal.textContent = fmtTime(timeState.hour);
}
// 手动接管时间时必须解除「实时」锁定，否则每秒都被真实时间覆盖
function takeOverTime() {
  if (!timeRealtime.checked) return;
  timeRealtime.checked = false;
  timeSlider.disabled = timePlay.disabled = false;
}
timeSlider.oninput = () => { takeOverTime(); timeState.hour = +timeSlider.value; syncTimeUI(); };
timePlay.onclick = () => {
  takeOverTime();
  timeState.playing = !timeState.playing;
  timePlay.textContent = timeState.playing ? '⏸ 暂停' : '▶ 播放';
};
// 手动天气：刷新后保留（存 localStorage）；手动模式下实时天气只更新顶栏文字、不覆盖场景
let weatherManual = (() => {
  try {
    const s = JSON.parse(localStorage.getItem('dt.weather.v1') || 'null');
    return s && s.manual && WEATHER[s.mode] ? s.mode : null;
  } catch { return null; }
})();
let lastRealCode = null;
document.querySelectorAll('.weatherbox button').forEach((b) => {
  const syncOn = () => document.querySelectorAll('.weatherbox button').forEach((x) => x.classList.toggle('on', x.dataset.w === weatherManual));
  b.onclick = () => {
    // 再点一次当前手动模式 = 恢复跟随杭州实时天气
    if (weatherManual === b.dataset.w) {
      weatherManual = null;
      try { localStorage.removeItem('dt.weather.v1'); } catch { /* 隐私模式忽略 */ }
      setWeather(weatherModeFromCode(lastRealCode || 0));
      syncOn();
      return;
    }
    weatherManual = b.dataset.w;
    try { localStorage.setItem('dt.weather.v1', JSON.stringify({ mode: b.dataset.w, manual: true })); } catch { /* 隐私模式忽略 */ }
    setWeather(b.dataset.w);
    syncOn();
  };
  syncOn();
});
// ---------- 自动巡航（360° 逆时针环绕医院主体） ----------
const cruiseState = { on: false, automatic: false, angle: 0, r: 215, h: 120, center: new THREE.Vector3(), startPos: new THREE.Vector3(), ease: 1 };
const cruiseTV = new THREE.Vector3();
const cruiseButtons = [$('cruise-top-btn')];
// 巡航速度 5 档（弧度/秒）：5 档=原速（约52秒一圈），3 档=半速（默认）
const CRUISE_SPEEDS = [0.03, 0.042, 0.06, 0.085, 0.12];
// 无操作自动巡航等待时长：分钟，1~60 整数，默认 1；设置面板可改，存 localStorage
let cruiseIdleMin = (() => { try { const v = Math.round(+localStorage.getItem('dt.cruise.idleMin')); return v >= 1 && v <= 60 ? v : 1; } catch { return 1; } })();
let cruiseIdleMs = cruiseIdleMin * 60_000;
function setCruiseIdleMin(v) {
  v = Math.min(60, Math.max(1, Math.round(+v || 1)));
  cruiseIdleMin = v;
  cruiseIdleMs = v * 60_000;
  $('cruise-idle-min').value = v;
  try { localStorage.setItem('dt.cruise.idleMin', String(v)); } catch { /* 隐私模式忽略 */ }
}
$('cruise-idle-min').addEventListener('change', () => setCruiseIdleMin($('cruise-idle-min').value));
setCruiseIdleMin(cruiseIdleMin);
let cruiseSpeedLv = (() => { try { const v = Math.round(+localStorage.getItem('dt.cruise.speedLv')); return v >= 1 && v <= 5 ? v : 3; } catch { return 3; } })();
function setCruiseSpeedLv(v) {
  v = Math.min(5, Math.max(1, Math.round(+v || 3)));
  cruiseSpeedLv = v;
  document.querySelectorAll('#cruise-speed-seg button').forEach((b) => b.classList.toggle('on', +b.dataset.lv === v));
  try { localStorage.setItem('dt.cruise.speedLv', String(v)); } catch { /* 隐私模式忽略 */ }
}
document.querySelectorAll('#cruise-speed-seg button').forEach((b) => { b.onclick = () => setCruiseSpeedLv(b.dataset.lv); });
setCruiseSpeedLv(cruiseSpeedLv);
let lastActivityAt = performance.now();
let pendingDemoLoads = 0;
const activePointers = new Set();
function syncCruiseButtons() {
  for (const btn of cruiseButtons) {
    btn.disabled = !realLoaded || pendingDemoLoads > 0;
    btn.classList.toggle('on', cruiseState.on);
    btn.setAttribute('aria-pressed', String(cruiseState.on));
    // 顶栏按钮是整块 PNG 切图，文字已烘在图片里，不再改文案
  }
}
function startCruise(automatic = false) {
  if (cruiseState.on || !realLoaded || pendingDemoLoads > 0) return;
  if (automatic && focusState.active) return; // 自动巡航不打断透视
  // 巡航不再退出透视：保持当时的透视/X光/墙体状态绕着院区飞
  document.body.classList.remove('panel-open');
  $('settings-btn').classList.remove('on');
  flyTarget = null;
  const bounds = new THREE.Box3();
  realBuildings.forEach(g => bounds.expandByObject(g));
  const sphere = bounds.getBoundingSphere(new THREE.Sphere());
  // 巡航中心：5号楼正中间（用户指定），注视高度 38m（楼群视觉中心，主塔顶仍完整入画）；5号楼缺失时回退 2号楼
  const c = cruiseState.center;
  const cruiseCenterNode = scene.getObjectByName('5号楼') || realBuildings.get('2号楼');
  if (cruiseCenterNode) {
    const bc = new THREE.Box3().setFromObject(cruiseCenterNode);
    const cc = bc.getCenter(new THREE.Vector3());
    c.set(cc.x, 38, cc.z);
  } else {
    const cf = computeCampusFocus();
    c.set(cf ? cf.x : sphere.center.x, 38, cf ? cf.z : sphere.center.z);
  }
  const halfFov = Math.min(camera.fov * Math.PI / 360, Math.atan(Math.tan(camera.fov * Math.PI / 360) * camera.aspect));
  const distance = Math.min(controls.maxDistance, Math.max(100, sphere.radius / Math.sin(halfFov) * 1.15));
  // 巡视轨道再收紧一档：近景贴院区飞，医院占画面主体，且中心固定在医院
  // 巡视轨道收紧但保留医院全貌：太近只看到几栋楼，太远院区显小；150m 半径正好装下院区
  cruiseState.r = Math.min(distance * Math.cos(Math.PI / 6), 150);
  cruiseState.h = Math.min(distance * Math.sin(Math.PI / 6), 85);
  // 先按医院中心应用控制约束并清空惯性，缓入中暂停也不会跳动。
  const damping = controls.enableDamping;
  controls.enableDamping = false;
  controls.target.copy(c);
  controls.update();
  controls.enableDamping = damping;
  cruiseState.angle = Math.atan2(c.z - camera.position.z, camera.position.x - c.x);
  cruiseState.startPos.copy(camera.position);
  cruiseState.ease = 0;
  cruiseState.on = true;
  cruiseState.automatic = automatic;
  controls.enabled = false;
  syncCruiseButtons();
}
function stopCruise(reset = false) {
  if (!cruiseState.on) return;
  cruiseState.on = false;
  cruiseState.automatic = false;
  controls.target.copy(cruiseState.center);
  if (reset && overviewCam) {
    flyTarget = null;
    camera.position.copy(overviewCam.pos);
    controls.target.copy(overviewCam.look);
  }
  controls.enabled = true;
  controls.update();
  lastActivityAt = performance.now();
  syncCruiseButtons();
}
for (const btn of cruiseButtons) {
  btn.onclick = () => {
    lastActivityAt = performance.now();
    if (cruiseState.on) stopCruise();
    else startCruise();
  };
}
function recordActivity(event) {
  lastActivityAt = performance.now();
  if (event.type === 'pointerdown') activePointers.add(event.pointerId);
  if (event.type === 'pointerup' || event.type === 'pointercancel') activePointers.delete(event.pointerId);
  if (event.target instanceof Element && event.target.closest('#cruise-btn, #cruise-top-btn')) return;
  if (cruiseState.on && (cruiseState.automatic || event.type !== 'pointermove')) stopCruise(true);
}
for (const type of ['pointermove', 'pointerdown', 'pointerup', 'pointercancel', 'wheel', 'keydown', 'keyup', 'click']) {
  window.addEventListener(type, recordActivity, { capture: true, passive: true });
}
window.addEventListener('blur', () => {
  activePointers.clear();
  lastActivityAt = performance.now();
  if (cruiseState.automatic) stopCruise(true);
});
document.addEventListener('visibilitychange', () => {
  lastActivityAt = performance.now();
  if (document.hidden && cruiseState.automatic) stopCruise(true);
});
// 标定模式（?ucalib）：自动巡航会把相机拉走，标定时必须关掉
const CALIB_MODE = new URLSearchParams(location.search).has('ucalib');
function checkCruiseIdle() {
  syncCruiseButtons();
  // 透视模式下不自动巡航：自动巡航会退出透视并接管相机，用户正在看某一层时非常突兀
  if (focusState.active) return;
  if (CALIB_MODE) return;
  if (UNITY_LOADING) return;   // 高保真正在加载：别让空闲巡航把机位转走
  if (!document.hidden && !cruiseState.on && !flyTarget && !activePointers.size && performance.now() - lastActivityAt >= cruiseIdleMs) {
    startCruise(true);
  }
}
setInterval(checkCruiseIdle, 1000);

// 透视模式悬浮返回按钮
function setDemoBack(on) { $('demo-back').style.display = on ? 'block' : 'none'; }
$('demo-back').onclick = () => {
  if (demo6State.active) stopFocusDemo(demo6State);
  if (demo2State.active) stopFocusDemo(demo2State);
  setDemoBack(false);
};
if (weatherManual) setWeather(weatherManual);
else setWeather('sunny');
syncTimeUI();

// ---------- 实时时间 & 杭州实时天气 ----------
const timeRealtime = $('time-realtime');
const rtClock = $('rt-clock'), rtWeather = $('rt-weather');
const TZ_HZ = 'Asia/Shanghai';
function hangzhouNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: TZ_HZ }));
}
timeRealtime.onchange = () => {
  timeSlider.disabled = timePlay.disabled = timeRealtime.checked;
  if (timeRealtime.checked) {
    timeState.playing = false;
    timePlay.textContent = '▶ 播放';
    timeState.hour = (() => { const d = hangzhouNow(); return d.getHours() + d.getMinutes() / 60; })();
    syncTimeUI();
  }
};
timeSlider.disabled = timePlay.disabled = timeRealtime.checked; // 默认非实时：手动模式可用
setInterval(() => {
  const d = hangzhouNow();
  // 顶栏右上角日期 + 时钟（.tb-datetime 内的 #rt-date / #rt-clock）
  if (rtClock) rtClock.textContent = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
  const rtDate = $('rt-date');
  if (rtDate) {
    const week = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    rtDate.textContent = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')} 星期${week}`;
  }
  if (timeRealtime.checked) {
    timeState.hour = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
    syncTimeUI();
  }
}, 1000);

const WMO_TXT = { 0: '晴', 1: '晴间多云', 2: '多云', 3: '阴', 45: '雾', 48: '雾凇', 51: '毛毛雨', 53: '小雨', 55: '中雨', 56: '冻雨', 57: '冻雨', 61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨', 71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒', 80: '阵雨', 81: '阵雨', 82: '强阵雨', 85: '阵雪', 86: '阵雪', 95: '雷雨', 96: '雷雨伴冰雹', 99: '雷雨伴冰雹' };
function weatherModeFromCode(code) {
  if (code === 45 || code === 48) return 'fog';
  if (code === 2 || code === 3) return 'cloudy';
  if ([63, 65, 66, 67, 80, 81, 82, 95, 96, 99].includes(code)) return 'storm';
  if ((code >= 51 && code <= 61)) return 'rain';
  if ((code >= 71 && code <= 77) || (code >= 85 && code <= 86)) return 'snow';
  return 'sunny';
}
async function fetchRealWeather() {
  try {
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=30.2741&longitude=120.1551&current=temperature_2m,weather_code&timezone=Asia%2FShanghai';
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error('http ' + res.status);
    const j = await res.json();
    const code = j.current.weather_code;
    const temp = Math.round(j.current.temperature_2m);
    lastRealCode = code;
    rtWeather.textContent = `${WMO_TXT[code] || '多云'} ${temp}°C`;
    rtWeather.title = '杭州实时天气';
    if (!weatherManual) setWeather(weatherModeFromCode(code));
  } catch (e) {
    rtWeather.textContent = '天气获取失败';
    rtWeather.title = '杭州实时天气（获取失败，可手动切换）';
    console.warn('实时天气获取失败', e);
  }
}
fetchRealWeather();
setInterval(fetchRealWeather, 10 * 60 * 1000);

// ---------- 真实机器人（中控 openTwin 数据，经本服务 /twin 中继） ----------
const liveGroup = new THREE.Group();
liveGroup.visible = false; // 真机只在透视模式里显示，总览不出现
scene.add(liveGroup);
const liveHud = $('live-hud');
const liveState = { ws: null, connected: false, disabled: false, floors: new Map(), robots: new Map(), elevators: new Map(), tasks: new Map(), reconnectDelay: 1000 };
const liveMarkers = new Map(); // robotId -> { obj, modelType }
const liveBuildingXf = new Map(); // buildingName -> {cx, cz, baseY, s} 或 null
const LIVE_TYPE_FILES = {
  medicine: '/models/models/detail/medicine.glb',
  meal: '/models/models/detail/meal.glb',
  waste: '/models/models/detail/waste.glb',
  medical: '/models/models/detail/waste.glb',
  platform: '/models/models/detail/platform.glb',
};
// 车模自身的前向轴（按 glb 包围盒判定：medicine/meal/platform 长轴在 Z，waste/medical 长轴在 X）。
// 值是「让模型前向对齐世界朝向」需要额外加的 Y 轴旋转角。
const LIVE_MODEL_FWD = { medicine: 0, meal: 0, platform: 0, waste: -Math.PI / 2, medical: -Math.PI / 2 };
function liveTypeOf(r) {
  const m = (r.model || '') + (r.name || '');
  if (/drug|medicine|med|送药/i.test(m)) return 'medicine';
  if (/meal|food|送餐|餐/i.test(m)) return 'meal';
  if (/医废|医疗废物|感染性/i.test(m)) return 'medical';
  if (/waste|trash|污|垃圾/i.test(m)) return 'waste';
  return 'platform';
}
function readyPoseRaw(r) {
  return (r.cadLocations || []).find((l) => l.projectionStatus === 'ready' && l.cadPose) || null;
}
// 中控给的 CAD 坐标离楼体截面（该层模型截面）太远时，说明配准/地图选错了：这种点画到 3D 就是
// “机器人停在马路上”。这里统一判定，3D 落位、左侧列表、平面图都用同一个结论。
function poseOutsideBuilding(loc) {
  if (!loc || !loc.cadPose) return false;
  const floor = liveState.floors.get(loc.sceneId + '/' + loc.floorKey);
  if (!floor) return false;
  const fr = liveFloorFrame(floor.buildingName, floor.floorNumber);
  const band = fr && fr.band;
  if (!fr || !band) return false;             // 平面/截面还没就绪：不拦，等数据齐了自然会拦
  const [wx, wz] = fr.toWorld(loc.cadPose.x, loc.cadPose.y);
  const bx = fr.c * wx - fr.s * wz;           // 退回 band 坐标系（toWorld 的逆旋转）
  const bz = fr.s * wx + fr.c * wz;
  const m = 3;                                // 墙面外 3m 以内仍算楼内（CAD 墙线误差、台阶/雨棚）
  return bx < band.minX - m || bx > band.maxX + m || bz < band.minZ - m || bz > band.maxZ + m;
}
function readyPose(r) {
  const loc = readyPoseRaw(r);
  if (!loc) return null;
  const floor = liveState.floors.get(loc.sceneId + '/' + loc.floorKey);
  // 模型里没有这层（B1 之类的设备、或超出模型的楼层）就没法落位：
  // 按帧算出来会跑到地下或楼顶上空，不如老实显示未定位
  const info = floor && floorInfoFor(floor.buildingName);
  if (info && !info.floors.includes(floor.floorNumber)) {
    if (!r.__floorLogged) {
      r.__floorLogged = true;
      console.warn('[定位] 模型里没有该楼层，已忽略', r.name || r.robotId, floor.buildingName, floor.floorNumber);
    }
    return null;
  }
  // 楼外坐标也照常落位（中控配准偶有偏移，隐藏会让真实车辆"凭空消失"）：
  // 总览 100% 时真机本就隐藏，只有透视（透明度 ≤80%）/楼栋透视才显示，届时一并显示
  return loc;
}
// 中控 buildingName → 场景坐标映射配置（依据 CAD bounds 与 GLB 楼栋 bbox 标定）
const LIVE_BUILDING_CFG = {
  '1号楼': { glb: ['1号楼'], s: 1 },
  '5号楼': { glb: ['5号楼', '5号楼01'], s: 1 },
  '6号楼': { glb: ['6号楼'], s: 0.91 },
  '7号楼': { glb: ['7号楼'], s: 1 },
  '2号楼': { glb: ['2号楼'], s: 1 },
};
function buildingTransformFor(floor) {
  const name = floor.buildingName;
  if (!name) return null;
  if (liveBuildingXf.has(name)) return liveBuildingXf.get(name);
  let xf = null;
  const cfg = LIVE_BUILDING_CFG[name];
  const b = floor.bounds;
  if (cfg && b) {
    const cadCX = (b.minX + b.maxX) / 2, cadCY = (b.minY + b.maxY) / 2;
    if (cfg.glb) {
      const names = cfg.glb.filter((n) => realBuildings.has(n));
      if (names.length) {
        const bb = new THREE.Box3();
        names.forEach((n) => bb.expandByObject(realBuildings.get(n)));
        const center = bb.getCenter(new THREE.Vector3());
        xf = { cx: center.x, cz: center.z, baseY: bb.min.y, s: cfg.s || 1, cadCX, cadCY };
      }
    }
    if (!xf && cfg.approx) {
      xf = { cx: cfg.approx.cx, cz: cfg.approx.cz, baseY: 0, s: cfg.s || 1, cadCX, cadCY, approx: true };
    }
  }
  if (!xf) return null; // 整体模型未加载时先不缓存，稍后重试
  liveBuildingXf.set(name, xf);
  console.log('[twin] 楼栋映射:', name, 'center', xf.cx.toFixed(1), xf.cz.toFixed(1), 'scale', xf.s.toFixed(3), xf.approx ? '(近似)' : '');
  return xf;
}
function updateLiveHud() {
  const readyCount = Array.from(liveState.robots.values()).filter(readyPose).length;
  const stale = liveState.robots.size - readyCount;
  if (liveState.disabled) liveHud.textContent = '中控凭证未配置';
  else if (!liveState.connected) liveHud.textContent = '连接中…';
  else liveHud.textContent = `就位 ${readyCount}/${liveState.robots.size}${stale ? ' · ' + stale + ' 台未配准' : ''}`;
  renderRobotLiveList();
  renderTaskRecords();
}
// 真机模型（每台 8~12MB）只在透视里才需要；总览用方块占位，避免首屏被模型拖垮
async function loadLiveMarkerModel(mk, type, rid) {
  if (mk.loaded || mk.loading) return;
  mk.loading = true;
  const file = LIVE_TYPE_FILES[type];
  try {
    let gltf = gltfCache.get(file);
    if (!gltf) { gltf = await makeGLTFLoader().loadAsync(file); gltfCache.set(file, gltf); }
    if (liveMarkers.get(rid) !== mk) return;
    const model = gltf.scene.clone(true);
    const mb = new THREE.Box3().setFromObject(model);
    const ms = mb.getSize(new THREE.Vector3());
    const s = 1.1 / Math.max(ms.y, 0.01);
    model.scale.setScalar(s);
    model.position.set(0, -mb.min.y * s, 0);
    model.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    mk.obj.add(model);
    if (robotXray.on) applyXrayTo(mk.obj);
    if (mk.placeholder) { mk.obj.remove(mk.placeholder); mk.placeholder.geometry.dispose(); mk.placeholder.material.dispose(); mk.placeholder = null; }
    mk.loaded = true;
  } catch (e) {
    console.warn('[twin] 机器人模型加载失败', file, e);
  } finally {
    mk.loading = false;
  }
}
// 进入透视时只升级本栋楼的真机模型（另一栋留着占位，不白下 8~12MB）
function upgradeLiveMarkers(buildingName) {
  for (const [rid, mk] of liveMarkers) {
    if (buildingName && mk.building !== buildingName) continue;
    loadLiveMarkerModel(mk, mk.modelType, rid);
  }
}

function createLiveMarker(r) {
  const type = liveTypeOf(r);
  const g = new THREE.Group();
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.1, 0.7), new THREE.MeshLambertMaterial({ color: 0x2b7fd4 }));
  g.add(box);
  liveGroup.add(g);
  const loc = readyPose(r);
  const fl = loc && liveState.floors.get(loc.sceneId + '/' + loc.floorKey);
  const mk = { obj: g, modelType: type, loaded: false, loading: false, placeholder: box, building: fl?.buildingName || null };
  liveMarkers.set(r.robotId, mk);
  if (robotXray.on) applyXrayTo(g); // X 光模式下新建标记也要穿透渲染
  if (mk.placeholder) {
    const bc = addBeacon(g);
    mk.beacon = bc;
  }
  mk.floor = null;
  // 总览只保留方块；透视里再拉 8~12MB 的机器人模型
  if (focusState.active) loadLiveMarkerModel(mk, type, r.robotId);
  makeLiveInfoWindow(mk, r.robotId);
  refreshLiveMarkers();
}
function removeLiveMarker(rid) {
  const mk = liveMarkers.get(rid);
  if (!mk) return;
  const i = BEACONS.indexOf(mk.beacon);
  if (i >= 0) BEACONS.splice(i, 1);
  const rec = liveInfoEls.get(rid);
  if (rec) { rec.el.remove(); liveInfoEls.delete(rid); }
  liveGroup.remove(mk.obj);
  liveMarkers.delete(rid);
}
// 总览里的真机落位也要和楼层套件同源：CAD 平面缓存好之后现算一份楼层帧
const liveFrameCache = new Map();
function liveFloorFrame(name, n) {
  const key = name + '/' + n;
  if (liveFrameCache.has(key)) return liveFrameCache.get(key);
  const plan = cadPlanSync.get(key);
  const info = floorInfoFor(name);
  if (!plan || !info) return null;
  const frame = floorFrame(name, n, plan);
  if (frame) liveFrameCache.set(key, frame);
  return frame;
}

// 2/6 号楼必须等「该层 CAD 平面」：楼板、墙线、真机共用同一套变换，才不会各走各的。
// 平面还没拉下来时先把车藏起来（后台去取），不能先用 bbox 近似顶上——两套变换会让同一台车
// 在总览和透视里落在不同位置。
const frameReq = new Set();
const noFrameFloors = new Set();
function requestFloorFrame(floor) {
  const key = floor.buildingName + '/' + floor.floorNumber;
  if (frameReq.has(key)) return;
  frameReq.add(key);
  cadPlanFor(floor.buildingName, floor.floorNumber)
    .then((plan) => {
      if (!plan) {
        noFrameFloors.add(key);
        console.warn('[定位] 该层没有 CAD 平面，退回近似映射', key);
      } else {
        liveFrameCache.delete(key);
      }
    })
    .catch(() => {})
    .finally(() => { frameReq.delete(key); refreshLiveMarkers(); });
}
function refreshLiveMarkers() {
  for (const [rid, mk] of liveMarkers) {
    const r = liveState.robots.get(rid);
    const loc = r && readyPose(r);
    if (!loc) { removeLiveMarker(rid); continue; }
    const floor = liveState.floors.get(loc.sceneId + '/' + loc.floorKey);
    const xf = floor && buildingTransformFor(floor);
    if (!floor || !xf) { mk.obj.visible = false; continue; }
    const p = loc.cadPose;
    const st = floor.buildingName === '2号楼' ? demo2State : floor.buildingName === '6号楼' ? demo6State : null;
    const key = floor.buildingName + '/' + floor.floorNumber;
    const hasPlan = !!FLOOR_FIT[floor.buildingName];
    let fr = st?.frames?.get(floor.floorNumber) || null;
    if (!fr && hasPlan && !noFrameFloors.has(key)) {
      fr = liveFloorFrame(floor.buildingName, floor.floorNumber);
      if (!fr) { requestFloorFrame(floor); mk.obj.visible = false; continue; }  // 平面在路上，先不画
    }
    const fwd = LIVE_MODEL_FWD[mk.modelType] || 0;
    const yaw = p.yawRad || 0;
    if (fr) {
      const [wx, wz] = fr.toWorld(p.x, p.y);
      mk.obj.position.set(wx, fr.y + 0.8, wz);
      // 中控 yawRad 与场景轴同向（0 → 场景 +X 一侧），基准是 π/2 + yaw；
      // 楼栋转角（6 号楼 −4.5°、2 号楼≈0）与图纸翻转都由楼层帧统一处理
      mk.obj.rotation.y = fr.headingRot(yaw) + fwd;
    } else {
      // 其它楼栋（没有 CAD 平面）沿用 bbox 近似；2/6 号楼只有在确认这层没平面时才走到这里
      mk.obj.position.set(
        xf.cx + (p.x - xf.cadCX) * xf.s,
        xf.baseY + ((floor.floorNumber ?? 1) - 1) * (floorInfoFor(floor.buildingName)?.h || 3.8) + 0.8,
        xf.cz - (p.y - xf.cadCY) * xf.s
      );
      // bbox 近似映射就是 (x, -y)，转角为 0
      mk.obj.rotation.y = Math.PI / 2 + yaw + fwd;
    }
    mk.floor = floor.floorNumber;
    // 只显示「当前透视楼栋」的真机：整栋态全显示，选层后只剩当前层，别栋一律隐藏
    // 总览 X 光模式（建筑透明度 < 80%）下全部真机可见
    mk.obj.visible = (robotXray.on && !focusState.active)
      ? true
      : (!!st?.active && (st.selectedFloor == null || st.selectedFloor === flNum));
  }
  for (const [rid, r] of liveState.robots) {
    if (liveMarkers.has(rid)) continue;
    const loc = readyPose(r);
    if (!loc) continue;
    const floor = liveState.floors.get(loc.sceneId + '/' + loc.floorKey);
    if (!floor) continue;
    if (!buildingTransformFor(floor)) continue;
    createLiveMarker(r);
  }
  // 总览里不显示真机（X 光模式除外）：新建的标记也要在最后统一压掉，避免有一帧露出来
  if (!focusState.active && !robotXray.on) for (const mk of liveMarkers.values()) mk.obj.visible = false;
  updateLiveHud();
}
function handleLiveMessage(msg) {
  const t = msg.type;
  if (t === 'heartbeat' && msg.data && msg.data.pingId) {
    if (liveState.ws && liveState.ws.readyState === 1) liveState.ws.send(JSON.stringify({ type: 'pong', pingId: msg.data.pingId }));
    return;
  }
  if (t === 'server.ready') { liveState.connected = true; liveState.reconnectDelay = 1000; }
  if (t === 'snapshot.part' && msg.data && msg.data.entities) {
    const e = msg.data.entities;
    liveState.floors.clear();
    liveState.robots.clear();
    liveState.elevators.clear();
    liveState.tasks.clear();
    (e.floors || []).forEach((f) => liveState.floors.set(f.sceneId + '/' + f.floorKey, f));
    (e.robots || []).forEach((r) => liveState.robots.set(r.robotId, r));
    (e.elevators || []).forEach((el) => liveState.elevators.set(el.controllerId, el));
    (e.tasks || []).forEach((tk) => { if (tk._recvAt == null) tk._recvAt = Date.now(); liveState.tasks.set(tk.intakeId, tk); });
    // 中控目录恢复（此前流不可用、目录为空）：正在透视的楼栋自动补建楼层板/墙线/平面图
    if ((e.floors || []).length) onTwinDirectoryRestored();
  }
  if (t === 'snapshot.end') refreshLiveMarkers();
  if (t === 'state.delta' && msg.data) {
    const up = msg.data.upserts || {}, rm = msg.data.removes || {};
    (up.floors || []).forEach((f) => liveState.floors.set(f.sceneId + '/' + f.floorKey, f));
    (up.robots || []).forEach((r) => liveState.robots.set(r.robotId, r));
    (rm.robots || []).forEach((id) => liveState.robots.delete(id));
    (up.elevators || []).forEach((el) => liveState.elevators.set(el.controllerId, el));
    (rm.elevators || []).forEach((id) => liveState.elevators.delete(id));
    (up.tasks || []).forEach((tk) => { if (tk._recvAt == null) tk._recvAt = Date.now(); liveState.tasks.set(tk.intakeId, tk); });
    (rm.tasks || []).forEach((id) => liveState.tasks.delete(id));
    refreshLiveMarkers();
  }
  if (t === 'error' || t === 'auth.error') {
    console.warn('[twin] 数据流错误:', JSON.stringify(msg).slice(0, 300));
    if (msg.data && msg.data.code === 'RELAY_UNCONFIGURED') {
      liveState.connected = false;
      liveState.disabled = true;
      const w = liveState.ws;
      liveState.ws = null; // 停止重连，直到刷新页面
      if (w) w.close();
      updateLiveHud();
      return;
    }
    if (liveState.ws) liveState.ws.close();
  }
}
// 中控目录恢复后，正在透视的楼栋自动补建楼层板/墙线/平面图（此前流不可用时目录为空）
let directoryRestoreTimer = null;
function onTwinDirectoryRestored() {
  const st = demo6State.active ? demo6State : demo2State.active ? demo2State : null;
  if (!st || st.plates.size > 0) return;
  if (directoryRestoreTimer) return;
  directoryRestoreTimer = setTimeout(async () => {
    directoryRestoreTimer = null;
    if (!st.active || st.plates.size > 0) return;
    const name = st === demo6State ? '6号楼' : '2号楼';
    if (!floorInfoFor(name)) return;
    buildFloorStack(st, name);
    await loadDemoCad(name);
    upgradeLiveMarkers(name);
    fpDraw(true);
  }, 600);
}
function connectLive() {
  if (liveState.disabled) return;
  try {
    // 统一走中控 WS 透传服务（中控只由该服务单点连接）：?twinws= 可覆盖，默认阿里云 8081
    const twinWsUrl = new URLSearchParams(location.search).get('twinws')
      || ((location.protocol === 'https:' ? 'wss://' : 'ws://') + '121.41.198.247:8081/');
    const ws = new WebSocket(twinWsUrl);
    liveState.ws = ws;
    ws.onopen = () => console.log('[twin] 已连接中控 WS 透传服务');
    ws.onmessage = (ev) => { try { handleLiveMessage(JSON.parse(ev.data)); } catch (e) { console.warn('[twin] 消息解析失败', e); } };
    ws.onclose = () => {
      if (liveState.ws !== ws) return; // 已主动放弃（如凭证未配置）
      liveState.connected = false;
      liveHud.textContent = '重连中…';
      setTimeout(connectLive, Math.min(liveState.reconnectDelay, 30000));
      liveState.reconnectDelay *= 2;
    };
    ws.onerror = () => {};
  } catch (e) {
    liveHud.textContent = '连接不可用';
    console.warn('[twin] 中继连接失败', e);
  }
}
connectLive();
setInterval(refreshLiveMarkers, 2000); // 兜底刷新位置

// ---------- 工作台设置弹窗（默认隐藏，顶部按钮弹出） ----------
function closePanel() {
  document.body.classList.remove('panel-open');
  $('settings-btn').classList.remove('on');
}
$('settings-btn').onclick = () => {
  const open = document.body.classList.toggle('panel-open');
  $('settings-btn').classList.toggle('on', open);
};
$('panel-close').onclick = closePanel;
$('panel-cancel').onclick = closePanel;
$('panel-done').onclick = closePanel;
// 设置弹窗：标题和底部按钮固定，中间内容单独滚动（展开更多设置时不会撑爆页面）
(function initPanelScroll() {
  const box = document.querySelector('#panel .panel-box');
  if (!box || box.querySelector('.panel-scroll')) return;
  const scroll = document.createElement('div');
  scroll.className = 'panel-scroll';
  const keep = new Set([box.querySelector('.panel-title'), box.querySelector('.panel-foot'), box.querySelector('#panel-close')]);
  for (const el of [...box.children]) if (!keep.has(el)) scroll.appendChild(el);
  box.insertBefore(scroll, box.querySelector('.panel-foot'));
})();
// 设置窗口可拖动：按住标题栏移动，拖离默认居中位置后就钉在新位置
(function () {
  const panel = $('panel'), title = panel.querySelector('.panel-title');
  let drag = null;
  title.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const r = panel.getBoundingClientRect();
    panel.style.left = r.left + 'px';
    panel.style.top = r.top + 'px';
    panel.style.transform = 'none';
    panel.classList.add('dragged');
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    title.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  title.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const x = Math.min(Math.max(e.clientX - drag.dx, 0), window.innerWidth - panel.offsetWidth);
    const y = Math.min(Math.max(e.clientY - drag.dy, 0), window.innerHeight - panel.offsetHeight);
    panel.style.left = x + 'px';
    panel.style.top = y + 'px';
  });
  const end = () => { drag = null; };
  title.addEventListener('pointerup', end);
  title.addEventListener('pointercancel', end);
})();
// 渲染质量分段按钮 ↔ 画质下拉
function syncQualitySeg() {
  const q = $('quality-select').value;
  document.querySelectorAll('#quality-seg button').forEach((b) => b.classList.toggle('on', b.dataset.q === q));
}
$('quality-select').addEventListener('change', syncQualitySeg);
$('quality-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  $('quality-select').value = b.dataset.q;
  $('quality-select').dispatchEvent(new Event('change'));
  syncQualitySeg();
});
syncQualitySeg();
// 显示/关闭 分段按钮 ↔ 复选框
document.querySelectorAll('#panel .seg button[data-k]').forEach((b) => {
  b.addEventListener('click', () => {
    const cb = $(b.dataset.k);
    if (!cb) return;
    cb.checked = b.dataset.v === '1';
    cb.dispatchEvent(new Event('change'));
    b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  });
});
// 建筑透明度 ≤ 80%（总览）：显示楼内真机并开 X 光渲染，透过楼栋看到机器人
const robotXray = { on: false };
function applyXrayTo(root) {
  root.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    let xrayable = false;
    for (const m of mats) {
      if (!m.userData.xrayBase) m.userData.xrayBase = { depthTest: m.depthTest, depthWrite: m.depthWrite, transparent: m.transparent };
      const b = m.userData.xrayBase;
      if (!b.depthTest) continue; // 信标本来就是穿透渲染
      xrayable = true;
      if (robotXray.on) { m.transparent = true; m.depthTest = false; m.depthWrite = false; }
      else { m.transparent = b.transparent; m.depthTest = b.depthTest; m.depthWrite = b.depthWrite; }
      m.needsUpdate = true;
    }
    if (xrayable) {
      // 画序按 Object3D.renderOrder 而非材质：真机 X 光排在半透明楼栋（0 层）之后
      if (o.userData.xrayRO == null) o.userData.xrayRO = o.renderOrder;
      o.renderOrder = robotXray.on ? 20 : o.userData.xrayRO;
    }
  });
}
function syncRobotXray() {
  const on = (+$('bld-opacity').value) <= 80 && !focusState.active;
  if (robotXray.on === on) return;
  robotXray.on = on;
  if (!focusState.active) liveGroup.visible = on;
  for (const mk of liveMarkers.values()) applyXrayTo(mk.obj);
  refreshLiveMarkers(); // 总览可见性随 X 光开关切换
  syncXraySim(); // 总览 X 光模拟机器人随开关联动
}
// ---------- 模拟机器人（工作台设置「显示模拟机器人」，默认关闭） ----------
// 2/6 号楼各 2 台（送药 3F + 送餐 4F）：透视模式和总览 X 光（建筑透明度 ≤ 80%）共用同一套生成，
// 在楼体包围盒内随机游走；沿用了中控真机的发光占位 + detail 车模 + 楼层信标的观感。
// 带 building + cad 的是按中控校对图给的 CAD 坐标定点放置的室外车，不游走，与真机走同一套楼层帧换算。
const simDefs = [
  { type: 'medicine', floor: 3, color: 0x4dc3ff, name: '送药机器人M-01' },
  { type: 'meal', floor: 4, color: 0xffb35c, name: '送餐机器人C-01' },
  { type: 'medicine', floor: 1, color: 0x4dc3ff, name: '送药车05·模拟', building: '6号楼',
    cad: { x: -30.42843, y: -71.451373, yaw: 3.129291 } },
  { type: 'medicine', floor: 1, color: 0x4dc3ff, name: '送药车-07·模拟', building: '6号楼',
    cad: { x: -20.721397, y: -43.041796, yaw: -Math.PI / 2 } },
];
const simState = { on: false, xray: { active: false, group: null, robots: [] } };
const simInfoEls = new Set();
function makeSimInfoWindow(def, g, buildingName) {
  const batt = 18 + ((def.name.length * 131 + def.floor * 17) % 79);
  const el = document.createElement('div');
  el.className = 'sim-info';
  const head = document.createElement('div'); head.className = 'si-head';
  const nm = document.createElement('span'); nm.className = 'si-name'; nm.textContent = def.name;
  const bd = document.createElement('span'); bd.className = 'si-badge ' + (def.type === 'medicine' ? 'run' : 'ok');
  bd.textContent = def.type === 'medicine' ? '在线·运行中' : '在线·空闲';
  head.append(nm, bd);
  const row = document.createElement('div'); row.className = 'si-row';
  const loc = document.createElement('span'); loc.className = 'si-loc'; loc.textContent = buildingName + '·' + def.floor + 'F' + (def.cad ? '·室外' : '');
  const bt = document.createElement('span'); bt.className = 'si-batt'; bt.textContent = '电量' + batt + '%';
  row.append(loc, bt);
  el.append(head, row);
  document.body.appendChild(el);
  const rec = { el, g, floor: def.floor };
  simInfoEls.add(rec);
  return rec;
}
function simUnregister(robots) {
  for (const r of robots) {
    const i = BEACONS.indexOf(r.mk.beacon);
    if (i >= 0) BEACONS.splice(i, 1);
    if (r.win) { r.win.el.remove(); simInfoEls.delete(r.win); r.win = null; }
  }
  robots.length = 0;
}
async function simLoadModel(mk, type) {
  const file = LIVE_TYPE_FILES[type];
  try {
    let gltf = gltfCache.get(file);
    if (!gltf) { gltf = await makeGLTFLoader().loadAsync(file); gltfCache.set(file, gltf); }
    const model = gltf.scene.clone(true);
    const mb = new THREE.Box3().setFromObject(model);
    const ms = mb.getSize(new THREE.Vector3());
    const s = 1.1 / Math.max(ms.y, 0.01);
    model.scale.setScalar(s);
    model.position.set(0, -mb.min.y * s, 0);
    model.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    mk.obj.add(model);
    if (robotXray.on) applyXrayTo(mk.obj);
    if (mk.placeholder) { mk.obj.remove(mk.placeholder); mk.placeholder.geometry.dispose(); mk.placeholder.material.dispose(); mk.placeholder = null; }
    mk.loaded = true;
  } catch (e) {
    console.warn('[模拟机器人] 模型加载失败', file, e);
  }
}
function simSpawn(robots, group, name, bbox, baseY) {
  const h = floorInfoFor(name)?.h || 3.8;
  const w = bbox.max.x - bbox.min.x, d = bbox.max.z - bbox.min.z;
  simDefs.forEach((def, i) => {
    if (def.building && def.building !== name) return;
    const g = new THREE.Group();
    const placeAtCad = () => {
      const fr = liveFloorFrame(name, def.floor);
      if (!fr) return false;
      const [wx, wz] = fr.toWorld(def.cad.x, def.cad.y);
      g.position.set(wx, fr.y + 0.8, wz);
      g.rotation.y = fr.headingRot(def.cad.yaw) + (LIVE_MODEL_FWD[def.type] || 0);
      return true;
    };
    if (def.cad) {
      if (!placeAtCad()) {
        // 平面还没拉下来：先藏起来，取到再落位
        g.visible = false;
        g.userData.pending = true;
        const st = group === demo2State.group ? demo2State : group === demo6State.group ? demo6State : null;
        cadPlanFor(name, def.floor)
          .then((plan) => {
            if (!plan || !g.parent) return;
            placeAtCad();
            g.userData.pending = false;
            if (st) applySimFloorFilter(st); else g.visible = true;
          })
          .catch(() => {});
      }
    } else {
      g.position.set(
        bbox.min.x + w * (0.42 + 0.08 * i),
        baseY + (def.floor - 1) * h + 0.8,
        bbox.min.z + d * (0.4 + 0.08 * i)
      );
    }
    const ph = new THREE.Mesh(
      new THREE.BoxGeometry(0.62, 1.05, 0.62),
      new THREE.MeshLambertMaterial({ color: def.color, transparent: true, opacity: 0.8, depthWrite: false, depthTest: false })
    );
    ph.renderOrder = 269;
    g.add(ph);
    group.add(g);
    const mk = { obj: g, modelType: def.type, loaded: false, loading: false, placeholder: ph };
    mk.beacon = addBeacon(g);
    if (robotXray.on) applyXrayTo(g);
    const rover = {
      mk, name: def.name, floor: def.floor, building: name, bbox: bbox.clone(),
      wander: def.cad ? null : { tx: g.position.x, tz: g.position.z, timer: 4 },
    };
    rover.win = makeSimInfoWindow(def, g, name);
    robots.push(rover);
    simLoadModel(mk, def.type);
  });
}
function stopXraySim() {
  simState.xray.active = false;
  simUnregister(simState.xray.robots);
  if (simState.xray.group) {
    disposeDemoSubtree(simState.xray.group, '总览模拟');
    scene.remove(simState.xray.group);
    simState.xray.group = null;
  }
}
async function syncXraySim() {
  const want = robotXray.on && simState.on;
  if (want === simState.xray.active) return;
  if (!want) { stopXraySim(); return; }
  simState.xray.active = true;
  const group = new THREE.Group();
  scene.add(group);
  simState.xray.group = group;
  for (const name of ['2号楼', '6号楼']) {
    // 精模与楼层信息就绪后才有层高 / 楼体范围
    const t0 = Date.now();
    while (!(realBuildings.get(name) && floorInfoFor(name)) && Date.now() - t0 < 20000) {
      await new Promise((r) => setTimeout(r, 500));
      if (!simState.xray.active) return;
    }
    const node = realBuildings.get(name);
    if (!node) continue;
    const bbox = new THREE.Box3().setFromObject(node);
    simSpawn(simState.xray.robots, group, name, bbox, bbox.min.y);
  }
}
function stepSimRobots(dt) {
  const sets = [simState.xray.robots, demo2State.sims, demo6State.sims];
  for (const robots of sets) {
    if (!robots || !robots.length) continue;
    for (const r of robots) {
      const w = r.wander;
      if (!w) continue; // 定点放置的室外车不游走
      w.timer -= dt;
      const dx = w.tx - r.mk.obj.position.x, dz = w.tz - r.mk.obj.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.6 || w.timer <= 0) {
        const m = 4;
        w.tx = r.bbox.min.x + m + Math.random() * Math.max(1, r.bbox.max.x - r.bbox.min.x - 2 * m);
        w.tz = r.bbox.min.z + m + Math.random() * Math.max(1, r.bbox.max.z - r.bbox.min.z - 2 * m);
        w.timer = 6 + Math.random() * 8;
      } else {
        const step = Math.min(0.9 * dt, dist);
        r.mk.obj.position.x += dx / dist * step;
        r.mk.obj.position.z += dz / dist * step;
        r.mk.obj.rotation.y = Math.atan2(dx, dz);
      }
    }
  }
}
function applySimFloorFilter(state) {
  // 透视模式选中某层后，模拟机器人只显示该层（与真机过滤口径一致）
  for (const r of state.sims || []) {
    r.mk.obj.visible = !r.mk.obj.userData.pending && (state.selectedFloor == null || state.selectedFloor === r.floor);
  }
}
function syncSimLegend() {
  const el = $('fp-legend-sim');
  if (el) el.style.display = simState.on ? '' : 'none';
}
$('tg-sim').addEventListener('change', () => {
  simState.on = $('tg-sim').checked;
  syncSimLegend();
  for (const [st, name] of [[demo2State, '2号楼'], [demo6State, '6号楼']]) {
    if (!st.active) continue;
    if (simState.on) {
      st.sims = st.sims || [];
      if (!st.sims.length) simSpawn(st.sims, st.group, name, st.bbox, st.bbox.min.y);
      applySimFloorFilter(st);
    } else if (st.sims?.length) {
      simUnregister(st.sims); // 网格随 state.group 一起销毁，这里只摘信标
      st.sims = [];
    }
  }
  syncXraySim();
});
$('tg-sim').checked = false;
// 建筑透明度：精模楼栋整体不透明度（100% = 实心）+ 透视壳体着色器增益
function syncOpacity() {
  const v = +$('bld-opacity').value;
  $('bld-opacity-val').textContent = v + '%';
  $('xray-top-btn').setAttribute('aria-pressed', String(v === 70));
  holoMat.uniforms.uGain.value = v / 100; // 默认 100% 时透视壳体保持原设计的观感
  const on = v < 100;
  for (const m of bldFade.mats) {
    const b = m.userData.fadeBase;
    m.opacity = b.opacity * v / 100;
    // 只在跨过 100% 时切换混合模式：切换要重编着色器，拖动过程中不能每帧来一次
    if (bldFade.on !== on) {
      m.transparent = on || b.transparent;
      m.depthWrite = on ? false : b.depthWrite;
      m.renderOrder = on ? 10 : b.renderOrder; // 半透明楼栋永远画在虚化城市之后
      m.needsUpdate = true;
    }
  }
  if (bldFade.pre) bldFade.pre.visible = on;
  bldFade.on = on;
  syncRobotXray();
}
// 全局透视（Unity 打底时）：Unity 的楼是不透明的，看不到楼内。
// 打开时临时切回自有精模渲染，楼栋统一半透明 + 机器人/轨迹按 X 光画序画在最上层。
let xrayAll = false;
const XRAY_OPACITY = 0.15; // 0~1，Unity 侧材质透明度；0.15 能看穿楼体又保留轮廓
function sendUnity(obj, method, arg) {
  if (!UNITY.ready || !UNITY.instance) return;
  try { UNITY.instance.SendMessage(obj, method, arg); } catch (e) { /* 实例销毁中 */ }
}
// 全局透视：Unity 端一次性把 10 栋楼都设为半透明（SelectAllBuildings），
// 我们这边只关掉"只写深度"的遮挡层，让叠加的机器人/轨迹能透出来。渲染始终是 Unity 的。
function setXrayAll(on, opacity) {
  if (!UNITY.on || on === xrayAll) return;
  xrayAll = on;
  const op = opacity == null ? XRAY_OPACITY : opacity;
  if (on) {
    sendUnity('Main Camera', 'SelectAllBuildings');
    // 半透明楼体染成科技蓝，和仪表盘配色一致；退出时恢复白色（原纹理色）
    sendUnity('Main Camera', 'SetBuildingColor', '#6FD3FF');
    sendUnity('Main Camera', 'SetBuildingOpacity', op);
    setOccluderDepth(false);
    $('bld-opacity').value = Math.round(op * 100);
  } else {
    sendUnity('Main Camera', 'SetBuildingColor', '#FFFFFF');
    sendUnity('Main Camera', 'ClearBuilding');
    sendUnity('Main Camera', 'SetBuildingOpacity', 0.35);
    setOccluderDepth(true);
    $('bld-opacity').value = 100;
  }
  syncOpacity();                    // 自有渲染层（透视时隐藏）的透明度保持一致
  if (on) refreshLiveMarkers();
  $('xray-top-btn').setAttribute('aria-pressed', String(on));
  $('xray-top-btn').title = on ? '退出透视（恢复楼栋原材质）' : '全楼透视（10 栋同时半透明，可见楼内机器人与轨迹）';
}
// 遮挡层开关：Unity 模式下我们的楼只写深度用来挡住机器人；透视时必须关掉
function setOccluderDepth(on) {
  for (const entry of UNITY.occluder) {
    const m = entry[0];
    m.depthWrite = on ? entry[2] !== false : false;
  }
  UNITY.occluderDepthOff = !on;
}

$('bld-opacity').addEventListener('input', () => {
  const v = +$('bld-opacity').value;
  if (UNITY.on) {
    if (v >= 100) { if (xrayAll) setXrayAll(false); }
    else if (!xrayAll) setXrayAll(true, v / 100);            // 首次进入用当前值
    else sendUnity('Main Camera', 'SetBuildingOpacity', v / 100); // 连续调节
  }
  syncOpacity();
});
$('xray-top-btn').addEventListener('click', () => {
  if (UNITY.on) { setXrayAll(!xrayAll); return; }
  $('bld-opacity').value = +$('bld-opacity').value === 70 ? 100 : 70;
  syncOpacity();
});
syncOpacity();

// ---------- 外立面调光（诊断参数）：曝光 / 阳光强度 / 立面托底 / 贴图锐度 ----------
$('tune-exposure').addEventListener('input', () => {
  const v = +$('tune-exposure').value;
  renderer.toneMappingExposure = v;
  $('tune-exposure-val').textContent = v.toFixed(2);
});
$('tune-sun').addEventListener('input', () => {
  sunBoost = +$('tune-sun').value;
  $('tune-sun-val').textContent = '×' + sunBoost.toFixed(2);
  updateSun();
});
// 立面托底：给精模楼栋加恒定自发光（同周边城市的托底思路），抬升背光面
$('tune-lift').addEventListener('input', () => {
  const v = +$('tune-lift').value;
  realGroup.traverse((o) => {
    if (!o.isMesh || !o.userData.buildingName) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (m.isMeshStandardMaterial && !m.emissiveMap) {
        m.emissive.setRGB(1, 1, 1);
        m.emissiveIntensity = v;
      }
    }
  });
  $('tune-lift-val').textContent = v.toFixed(2);
});
$('tune-sharp').addEventListener('input', () => {
  const a = Math.min(+$('tune-sharp').value, renderer.capabilities.getMaxAnisotropy());
  const seen = new Set();
  realGroup.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      for (const t of [m.map, m.normalMap, m.roughnessMap, m.aoMap]) {
        if (t && !seen.has(t)) { seen.add(t); t.anisotropy = a; t.needsUpdate = true; }
      }
    }
  });
  $('tune-sharp-val').textContent = a + 'x';
});

// ---------- ECharts 指标面板 ----------
// 1MB 的 echarts 不参与首屏：首帧渲染完、浏览器空闲时再拉，面板打开时也兜底加载
const chartsState = { inited: false, charts: {}, series: {} };
let echartsPromise = null;
function ensureEcharts() {
  if (window.echarts) return Promise.resolve(window.echarts);
  if (echartsPromise) return echartsPromise;
  echartsPromise = new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = './vendor/echarts.min.js';
    el.onload = () => resolve(window.echarts);
    el.onerror = () => { echartsPromise = null; reject(new Error('echarts 加载失败')); };
    document.head.appendChild(el);
  });
  return echartsPromise;
}
async function initCharts() {
  if (chartsState.inited) return;
  if (!window.echarts) {
    try { await ensureEcharts(); } catch { return; }
    if (chartsState.inited) return;
  }
  chartsState.inited = true;
  const mk = (id) => { const el = $(id); if (!el) return null; const c = window.echarts.init(el, null, { renderer: 'canvas' }); chartsState.charts[id] = c; return c; };
  mk('ch-trend');
  renderTrendChart();
  refreshDeviceBoard();
  refreshTaskBoard();
  renderTaskRecords();
  refreshTwinStats(); // 中控统计接口（任务汇总 + 趋势），每 60s 刷新一次（上游限流 60 次/分钟）
  setInterval(refreshDeviceBoard, 3000);
  setInterval(refreshTaskBoard, 3000);
  setInterval(refreshTwinStats, 60000);
  setTimeout(() => Object.values(chartsState.charts).forEach((c) => c.resize()), 1000);
  window.addEventListener('resize', () => { if ($('charts-panel').classList.contains('show')) Object.values(chartsState.charts).forEach((c) => c.resize()); });
}
// ---------- 左右指标栏（蓝湖设计稿）：全部对接真实数据，缺失时显示空/0，不造数 ----------
const rnd = (a, b) => a + Math.random() * (b - a);
const pad2 = (n) => String(n).padStart(2, '0');
const fmtTS = (t) => { const d = new Date(t); return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; };

// ---------- 中控任务统计接口（GET /twin/statistics，经本服务代理） ----------
const twinStats = { today: null, week: null, todayHourly: null, err: null, busy: false };
async function fetchTwinStatistics(startISO, endISO, granularity) {
  try {
    const r = await fetch(`/twin/statistics?startTime=${encodeURIComponent(startISO)}&endTime=${encodeURIComponent(endISO)}&granularity=${granularity}`);
    const j = await r.json();
    return r.ok && j && j.code === 0 && j.data ? j.data : null;
  } catch (e) {
    twinStats.err = e;
    return null;
  }
}
function shISO(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:00:00+08:00`;
}
async function refreshTwinStats() {
  if (twinStats.busy) return;
  twinStats.busy = true;
  try {
    const now = hangzhouNow();
    const t0 = new Date(now); t0.setHours(0, 0, 0, 0);
    const t1 = new Date(t0); t1.setDate(t1.getDate() + 1);
    const w0 = new Date(t0); w0.setDate(w0.getDate() - 6);
    const [today, week, hourly] = await Promise.all([
      fetchTwinStatistics(shISO(t0), shISO(t1), 'day'),
      fetchTwinStatistics(shISO(w0), shISO(t1), 'day'),
      // 正在看「今日」曲线时同步刷新小时桶，页面跨零点也不会停留在昨天的数据
      trendMode === 'day' ? fetchTwinStatistics(shISO(t0), shISO(t1), 'hour') : null,
    ]);
    if (today) twinStats.today = today;
    if (week) twinStats.week = week;
    if (hourly) twinStats.todayHourly = hourly;
    if (today || week) { refreshTaskBoard(); renderTrendChart(); }
  } catch (e) { twinStats.err = e; }
  twinStats.busy = false;
}

// ---------- 近一周任务趋势（中控统计接口；接口不可用时图表留空，不造数） ----------
const trendData = { labels: null, week: null, todayLabels: null, day: null, todayTotal: null };
// 统计桶的 startTime 是 UTC ISO：平移 8h 后按 UTC 字段读，得到东八区墙钟时间（与浏览器时区无关）
function bucketLabel(iso, hourly) {
  const hz = new Date(new Date(iso).getTime() + 8 * 3600000);
  return hourly ? pad2(hz.getUTCHours()) + ':00' : (hz.getUTCMonth() + 1) + '/' + hz.getUTCDate();
}
function trendSeriesData() {
  const w = twinStats.week;
  if (w && w.trend && w.trend.buckets && w.trend.buckets.length) {
    trendData.labels = w.trend.buckets.map((b) => bucketLabel(b.startTime, false));
    trendData.week = w.trend.buckets.map((b) => b.submitted);
  }
  const h = twinStats.todayHourly;
  if (h && h.trend && h.trend.buckets && h.trend.buckets.length) {
    // 今日曲线只画 0 点到当前整点，还没到的整点不显示（桶起点是真实 UTC 时刻，直接比 Date.now）
    const arrived = h.trend.buckets.filter((b) => new Date(b.startTime).getTime() <= Date.now());
    const buckets = arrived.length ? arrived : h.trend.buckets;
    trendData.todayLabels = buckets.map((b) => bucketLabel(b.startTime, true));
    trendData.day = buckets.map((b) => b.submitted);
    trendData.todayTotal = h.trend.buckets.reduce((a, b) => a + b.submitted, 0);
  }
  return trendData;
}
let trendMode = 'week';
function renderTrendChart() {
  const c = chartsState.charts['ch-trend'];
  if (!c) return;
  const td = trendSeriesData();
  const isWeek = trendMode === 'week';
  c.setOption({
    backgroundColor: 'transparent',
    grid: { left: 8, right: 20, top: 18, bottom: 6, containLabel: true },
    tooltip: { trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: 'rgba(2,183,255,.5)' } } },
    xAxis: { type: 'category', boundaryGap: false, data: (isWeek ? td.labels : td.todayLabels) || [], axisLabel: { color: '#7a95b0', fontSize: 9.5 }, axisLine: { lineStyle: { color: 'rgba(2,183,255,.3)' } } },
    yAxis: { type: 'value', splitLine: { lineStyle: { color: 'rgba(2,183,255,.1)' } }, axisLabel: { color: '#7a95b0', fontSize: 9.5 } },
    series: [{
      type: 'line', smooth: true, symbol: 'circle', symbolSize: 5, data: (isWeek ? td.week : td.day) || [],
      lineStyle: { width: 2, color: '#3cc0ff', shadowColor: 'rgba(2,183,255,.6)', shadowBlur: 8 },
      itemStyle: { color: '#9fe8ff', borderColor: '#0289ff' },
      areaStyle: { color: new window.echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: 'rgba(2,183,255,.4)' }, { offset: 1, color: 'rgba(2,183,255,.02)' }]) },
    }],
  });
}

// ---------- 设备看板（中控实时统计；未连接时全 0，不造数） ----------
function refreshDeviceBoard() {
  const robots = Array.from(liveState.robots.values());
  let total, online, busy, idle, alarm;
  if (robots.length) {
    total = robots.length;
    online = robots.filter((r) => r.state && r.state.onlineStatus === 'online').length;
    busy = robots.filter((r) => r.state && r.state.operationStatus === 'busy').length;
    idle = robots.filter((r) => r.state && r.state.onlineStatus === 'online' && r.state.operationStatus !== 'busy').length;
    alarm = robots.filter((r) => {
      const st = r.state || {};
      if (st.onlineStatus === 'offline') return true;
      if (st.freshness === 'stale') return true;
      const loc = (r.cadLocations || [])[0];
      return !!loc && !!loc.projectionStatus && ['stale', 'unsupported'].includes(loc.projectionStatus);
    }).length;
  } else {
    total = 0; online = 0; busy = 0; idle = 0; alarm = 0;
  }
  // 只写数字 span，保留「在线设备」等标签
  const set = (id, v) => { const el = $(id); if (el) (el.querySelector('.v') || el).textContent = v; };
  set('dev-total', total); set('dev-online', online); set('dev-busy', busy); set('dev-idle', idle); set('dev-alarm', alarm);
}

// ---------- 机器人设备列表（左侧面板，中控实时数据 + 类型图标） ----------
const ROBOT_REASON_TEXT = {
  POSE_STALE: '位姿过期', MAP_UNRESOLVED: '地图未解析', POSE_UNAVAILABLE: '无位姿',
  ROBOT_DISABLED: '已停用', ADAPTER_UNSUPPORTED: '适配不支持', REGISTRATION_MISSING: '缺配准', REGISTRATION_STALE: '配准过期',
};
const RB_ICONS = {
  medicine: '/digital-twin/assets/ui/送药.png?v=cee57ecc',
  meal: '/digital-twin/assets/ui/送餐.png?v=0a1a759b',
  waste: '/digital-twin/assets/ui/送货.png?v=c64b734b',
  medical: '/digital-twin/assets/ui/医废.png?v=3d808bfa',
  platform: '/digital-twin/assets/ui/送货.png?v=c64b734b',
};
const RB_TAB_NAMES = { all: '全部', medicine: '送药', meal: '送餐', waste: '送货', medical: '医废' };
const robotRows = new Map();
let rbTab = 'all', rbStatusF = 'all', rbSearch = '';
function displayTypeOf(r) {
  const t = liveTypeOf(r);
  return t === 'platform' ? 'waste' : t;
}
function robotStatusText(r) {
  const st = r.state || {};
  if (st.onlineStatus === 'online') return st.operationStatus === 'busy' ? '运行中' : st.operationStatus === 'free' ? '空闲' : '在线';
  if (st.onlineStatus === 'offline') return '离线';
  return '未知';
}
function robotLocText(r) {
  const loc = readyPose(r);
  if (loc) {
    const f = liveState.floors.get(loc.sceneId + '/' + loc.floorKey);
    if (f) return f.buildingName + ' ' + f.floorNumber + 'F';
  }
  if (poseOutsideBuilding(readyPoseRaw(r))) return '定位异常·超出楼体';
  const raw = readyPoseRaw(r);
  const rf = raw && liveState.floors.get(raw.sceneId + '/' + raw.floorKey);
  const rfInfo = rf && floorInfoFor(rf.buildingName);
  if (rfInfo && !rfInfo.floors.includes(rf.floorNumber)) return '定位异常·该层无模型';
  const lc = (r.cadLocations || [])[0];
  return ROBOT_REASON_TEXT[lc && lc.reasonCode] || (lc && lc.reasonCode) || '未定位';
}
function robotBattery(r) {
  const st = r.state || {};
  if (st.batteryPercent != null) return st.batteryPercent;
  // 中控未提供电量时不伪造数值（接口约定可空项不能造假；monitor 页同样显示“-”）
  return null;
}
function buildRobotRow() {
  const root = document.createElement('div');
  root.className = 'rb-item';
  const ico = document.createElement('span'); ico.className = 'rb-ico';
  const img = document.createElement('img'); ico.appendChild(img);
  const main = document.createElement('div'); main.className = 'rb-main';
  const name = document.createElement('div'); name.className = 'rb-name';
  const loc = document.createElement('div'); loc.className = 'rb-loc';
  main.append(name, loc);
  const side = document.createElement('div'); side.className = 'rb-side';
  const badge = document.createElement('span'); badge.className = 'rb-badge';
  const batt = document.createElement('span'); batt.className = 'rb-batt';
  const bar = document.createElement('span'); bar.className = 'bar';
  const fill = document.createElement('i'); bar.appendChild(fill);
  const pct = document.createElement('span'); pct.className = 'pct';
  batt.append(bar, pct);
  side.append(badge, batt);
  root.append(ico, main, side);
  return { root, img, name, loc, badge, fill, pct };
}
function updateRobotRow(row, r) {
  const st = r.state || {};
  const online = st.onlineStatus;
  const type = displayTypeOf(r);
  const want = RB_ICONS[type] || RB_ICONS.platform;
  if (row.img.getAttribute('src') !== want) row.img.src = want;
  row.name.textContent = r.name || r.sn || ('机器人 ' + r.robotId);
  const locText = robotLocText(r);
  row.loc.textContent = readyPose(r) ? locText : locText;
  let cls = 'off', label = robotStatusText(r);
  if (online === 'online') {
    if (st.operationStatus === 'busy') { cls = 'busy'; label = '在线·运行中'; }
    else { cls = 'on'; label = '在线·' + (st.operationStatus === 'free' ? '空闲' : '在线'); }
    if (st.freshness === 'stale') { cls = 'warn'; label += '·过期'; }
  } else if (online === 'unknown') { cls = 'warn'; label = '状态未知'; }
  else { cls = 'off'; label = '离线'; }
  row.badge.className = 'rb-badge ' + cls;
  row.badge.textContent = label;
  const batt = robotBattery(r);
  if (batt == null) {
    row.fill.style.width = '0%';
    row.fill.style.background = 'transparent';
    row.pct.textContent = '电量--';
  } else {
    row.fill.style.width = batt + '%';
    row.fill.style.background = batt >= 50 ? '#4cd98a' : batt >= 20 ? '#ffc84d' : '#ff6b6b';
    row.pct.textContent = '电量' + batt + '%';
  }
  row.root.title = row.name.textContent + ' · ' + locText + ' · ' + label + (batt == null ? '' : ' · 电量 ' + batt + '%');
}
function robotPassFilter(r) {
  if (rbTab !== 'all' && displayTypeOf(r) !== rbTab) return false;
  if (rbStatusF !== 'all') {
    const st = r.state || {};
    if (rbStatusF === 'online' && st.onlineStatus !== 'online') return false;
    if (rbStatusF === 'busy' && st.operationStatus !== 'busy') return false;
    if (rbStatusF === 'free' && !(st.onlineStatus === 'online' && st.operationStatus !== 'busy')) return false;
    if (rbStatusF === 'offline' && !(st.onlineStatus && st.onlineStatus !== 'online')) return false;
    if (rbStatusF === 'alert' && st.onlineStatus === 'online' && st.freshness !== 'stale' && readyPose(r)) return false;
  }
  if (rbSearch) {
    // 名称/编号/类型中文名都参与匹配，搜「送药」「医废」也能按类别过滤
    const q = (r.name || '') + ' ' + (r.sn || '') + ' ' + (r.robotId || '') + ' ' + (RB_TAB_NAMES[displayTypeOf(r)] || '');
    if (!q.toLowerCase().includes(rbSearch.toLowerCase())) return false;
  }
  return true;
}
function renderRobotLiveList() {
  const box = $('robot-live-list');
  if (!box) return;
  const robots = Array.from(liveState.robots.values()).filter(robotPassFilter);
  let empty = box.querySelector('.rl-empty');
  if (!robots.length) {
    for (const row of robotRows.values()) row.root.remove();
    robotRows.clear();
    if (!empty) { empty = document.createElement('div'); empty.className = 'rl-empty'; empty.textContent = liveState.robots.size ? '没有符合条件的机器人' : '等待中控数据…'; box.appendChild(empty); }
    return;
  }
  if (empty) empty.remove();
  const seen = new Set();
  const ordered = robots.slice().sort((a, b) => {
    const rank = (r) => {
      const st = r.state || {};
      const on = st.onlineStatus === 'online' ? 0 : st.onlineStatus === 'unknown' ? 2 : 1;
      return (readyPose(r) ? 0 : 100) + on;
    };
    const ka = rank(a), kb = rank(b);
    if (ka !== kb) return ka - kb;
    return (parseInt(a.robotId, 10) || 0) - (parseInt(b.robotId, 10) || 0);
  });
  for (const r of ordered) {
    seen.add(r.robotId);
    let row = robotRows.get(r.robotId);
    if (!row) { row = buildRobotRow(); robotRows.set(r.robotId, row); }
    updateRobotRow(row, r);
    box.appendChild(row.root);
  }
  for (const [id, row] of robotRows) {
    if (seen.has(id)) continue;
    row.root.remove();
    robotRows.delete(id);
  }
}

// ---------- 任务看板 + 今日任务记录（中控 tasks；缺失时造数） ----------
const TASK_STATUS = {
  pending_assignment: { n: '待分配', cls: 'warn' }, resolving: { n: '解析中', cls: 'run' },
  ready: { n: '待执行', cls: 'run' }, assigned: { n: '已分配', cls: 'run' }, running: { n: '执行中', cls: 'run' },
  resetting: { n: '重置中', cls: 'run' }, success: { n: '已完成', cls: 'ok' },
  failed: { n: '异常', cls: 'bad' }, canceled: { n: '已取消', cls: 'bad' }, unknown: { n: '未知', cls: 'warn' },
};
// 任务类型 → 中文显示名（设计稿：类型用中文）
// 注意中控 systemCode 有连字符/下划线两种写法（med-waste / med_transit 等）
const TASK_TYPE_CN = {
  'meal-order': '点餐配送', meal: '点餐配送',
  medicine: '送药配送', med_transit: '送药配送',
  'med-waste': '医废回收', med_waste: '医废回收', waste: '医废回收', medical: '医废回收',
  'material-transit': '物资配送', material: '物资配送',
  delivery: '常规配送',
};
function taskTypeName(tk) {
  const sc = tk.systemCode || tk.type || '';
  if (TASK_TYPE_CN[sc]) return TASK_TYPE_CN[sc];
  if (/meal|点餐|送餐/.test(sc)) return '点餐配送';
  if (/medicine|med[-_]|送药|药品/.test(sc)) return '送药配送';
  if (/waste|医废|垃圾/.test(sc)) return '医废回收';
  if (/material|物资|送货/.test(sc)) return '物资配送';
  if (tk.description && tk.description.length <= 14 && !/[\[（]/.test(tk.description)) return tk.description;
  if (tk.description && tk.description.length <= 22) return tk.description.split(/[\[（]/)[0];
  return '常规配送';
}
function taskTabOf(tk) {
  // 中控任务大多未分配（robotId=null），按 systemCode 归类；机器人侧类型作兜底
  // 注意先判 waste：med-waste 含 "med-" 前缀，放后面会被误归到送药
  const sc = tk.systemCode || '';
  if (/meal|送餐|点餐/.test(sc)) return 'meal';
  if (/waste|医废/.test(sc)) return 'medical';
  if (/medicine|med[-_]transit|送药/.test(sc)) return 'medicine';
  if (/material|送货|物资/.test(sc)) return 'waste';
  const r = liveState.robots.get(tk.robotId);
  if (r) return displayTypeOf(r);
  return tk.type || 'waste';
}
function taskStatusInfo(tk) { return TASK_STATUS[tk.status] || { n: tk.status || '未知', cls: 'warn' }; }
function refreshTaskBoard() {
  const tasks = Array.from(liveState.tasks.values());
  let total, done, running, fail;
  // 优先用中控统计接口（今日口径）；接口没回来时退到 WebSocket 窗口内计数，再退到演示数据
  const st = twinStats.today && twinStats.today.summary;
  if (st && Number.isFinite(st.total)) {
    total = st.total;
    done = st.succeeded || 0;
    running = (st.running || 0) + (st.pending || 0) + (st.paused || 0);
    fail = (st.abnormal || 0) + (st.canceled || 0) + (st.other || 0);
    const tag = $('tk-tag');
    if (tag) tag.textContent = '统计接口';
  } else if (tasks.length) {
    total = tasks.length;
    done = tasks.filter((t) => t.status === 'success').length;
    running = tasks.filter((t) => ['pending_assignment', 'resolving', 'ready', 'assigned', 'running', 'resetting'].includes(t.status)).length;
    fail = tasks.filter((t) => t.status === 'failed' || t.status === 'canceled').length;
    const tag = $('tk-tag');
    if (tag) tag.textContent = '中控推送';
  } else {
    // 无任何数据源：显示 0，不造数
    total = 0; done = 0; running = 0; fail = 0;
    const tag = $('tk-tag');
    if (tag) tag.textContent = '暂无数据';
  }
  const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
  set('tk-total', total); set('tk-done', done); set('tk-running', running); set('tk-fail', fail);
}
let tkTab = 'all';
const tkRows = new Map();
function renderTaskRecords() {
  const box = $('task-record-list');
  if (!box) return;
  let tasks = Array.from(liveState.tasks.values());
  tasks = tasks.filter((t) => tkTab === 'all' || taskTabOf(t) === tkTab);
  let empty = box.querySelector('.rl-empty');
  if (!tasks.length) {
    for (const row of tkRows.values()) row.root.remove();
    tkRows.clear();
    if (!empty) { empty = document.createElement('div'); empty.className = 'rl-empty'; empty.textContent = '暂无任务记录…'; box.appendChild(empty); }
    return;
  }
  if (empty) empty.remove();
  const seen = new Set();
  tasks = tasks.slice().sort((a, b) => (b._recvAt || 0) - (a._recvAt || 0)).slice(0, 20);
  for (const t of tasks) {
    seen.add(t.intakeId);
    let row = tkRows.get(t.intakeId);
    if (!row) {
      const root = document.createElement('div');
      root.className = 'tk-item';
      const left = document.createElement('div'); left.className = 'tk-left';
      const ty = document.createElement('div'); ty.className = 'ty';
      const idrow = document.createElement('div'); idrow.className = 'idrow';
      const id = document.createElement('span'); id.className = 'id';
      const ico = document.createElement('span'); ico.className = 'ico'; ico.textContent = '⋯';
      const st = document.createElement('span'); st.className = 'st';
      const time = document.createElement('div'); time.className = 'tk-time';
      const d = document.createElement('div'); d.className = 'd';
      const tm = document.createElement('div'); tm.className = 't';
      idrow.append(id, ico, st);
      left.append(ty, idrow);
      time.append(d, tm);
      root.append(left, time);
      row = { root, ty, id, st, d, tm };
      tkRows.set(t.intakeId, row);
    }
    row.ty.textContent = taskTypeName(t);
    row.id.textContent = t.taskId || t.intakeId;
    const info = taskStatusInfo(t);
    row.st.className = 'st ' + info.cls;
    row.st.textContent = info.n;
    const ts = fmtTS(t._recvAt || Date.now()); // YYYYMMDD HH:MM:SS
    row.d.textContent = ts.slice(0, 8);
    row.tm.textContent = ts.slice(9);
    box.appendChild(row.root);
  }
  for (const [id, row] of tkRows) {
    if (seen.has(id)) continue;
    row.root.remove();
    tkRows.delete(id);
  }
}

// ---------- 面板显隐 ----------
function setChartsVisible(show) {
  $('charts-left').classList.toggle('show', show);
  $('charts-panel').classList.toggle('show', show);
  $('hide-left-btn').classList.toggle('collapsed', !show);
  $('hide-right-btn').classList.toggle('collapsed', !show);
  if (show) {
    initCharts();
    setTimeout(() => Object.values(chartsState.charts).forEach((c) => c.resize()), 450);
  }
}
$('hide-left-btn').onclick = () => {
  const show = !$('charts-left').classList.contains('show');
  $('charts-left').classList.toggle('show', show);
  $('hide-left-btn').classList.toggle('collapsed', !show);
};
$('hide-right-btn').onclick = () => {
  const show = !$('charts-panel').classList.contains('show');
  $('charts-panel').classList.toggle('show', show);
  $('hide-right-btn').classList.toggle('collapsed', !show);
};
// 机器人列表筛选
document.querySelectorAll('#rb-tabs button').forEach((b) => {
  b.addEventListener('click', () => {
    rbTab = b.dataset.t;
    document.querySelectorAll('#rb-tabs button').forEach((x) => x.classList.toggle('on', x === b));
    renderRobotLiveList();
  });
});
// 搜索：input 之外再挂 keyup/change/compositionend/search，兼容 IME 输入法和个别内核
// 不派发 input 的情况（中文组合输入、粘贴后鼠标点击等）
const onRbSearchInput = () => { rbSearch = $('rb-search').value.trim(); renderRobotLiveList(); };
['input', 'keyup', 'change', 'compositionend', 'search'].forEach((ev) => $('rb-search').addEventListener(ev, onRbSearchInput));
$('rb-status').addEventListener('change', (e) => { rbStatusF = e.target.value; renderRobotLiveList(); });
document.querySelectorAll('#tk-tabs button').forEach((b) => {
  b.addEventListener('click', () => {
    tkTab = b.dataset.t;
    document.querySelectorAll('#tk-tabs button').forEach((x) => x.classList.toggle('on', x === b));
    renderTaskRecords();
  });
});
// 趋势图切换
$('trend-week').onclick = () => { trendMode = 'week'; $('trend-week').classList.add('on'); $('trend-day').classList.remove('on'); renderTrendChart(); };
$('trend-day').onclick = async () => {
  trendMode = 'day';
  $('trend-day').classList.add('on'); $('trend-week').classList.remove('on');
  // 每次点击都重新拉当天小时桶：缓存跨零点会显示成昨天的曲线
  const now = hangzhouNow();
  const t0 = new Date(now); t0.setHours(0, 0, 0, 0);
  const t1 = new Date(t0); t1.setDate(t1.getDate() + 1);
  twinStats.todayHourly = await fetchTwinStatistics(shISO(t0), shISO(t1), 'hour');
  renderTrendChart();
};
// 首帧之后空闲时再加载图表库，避免和模型争夺带宽
function scheduleCharts() {
  const run = () => { initCharts(); };
  if (document.readyState === 'complete') setTimeout(run, 800);
  else window.addEventListener('load', () => setTimeout(run, 800), { once: true });
}
scheduleCharts();

// ---------- 天地图卫星底图 ----------
// 坐标基准：浙江省人民医院朝晖院区（上塘路158号，南应加河北岸）
// 模型平面 = 总平图坐标系，正北 = 模型 -Z；底图按 Web Mercator 拼贴，南北向按 1/cos(φ) 还原成真实米。
const BASEMAP = {
  center: { lon: 120.16375, lat: 30.28745 },
  rotationDeg: -10,        // 总平图建筑坐标系相对正北的旋转（实测约 10°）
  offset: { x: 35, z: 10 },// 平移校准（米）：+X 向东、+Z 向南
  context: { z: 16, canvas: 2048, y: -0.35 },   // ~4.2km 背景，常驻不闪
  lod: {
    canvas: 2048, y: -0.35,                     // 与背景共面，避免换级时视差
    levels: [{ maxDist: 550, z: 18 }, { maxDist: 1200, z: 17 }],
  },
  detail: { canvasW: 4096, y: -0.03, maxOpacity: 0.95, near: 260, far: 520 }, // 总平图贴花
};
try {
  const saved = JSON.parse(localStorage.getItem('dt.basemap.v2') || 'null');
  if (saved) {
    if (saved.center) BASEMAP.center = saved.center;
    if (typeof saved.rotationDeg === 'number') BASEMAP.rotationDeg = saved.rotationDeg;
    if (saved.offset) BASEMAP.offset = saved.offset;
  }
} catch { /* 忽略损坏的本地校准值 */ }

const mapGroup = new THREE.Group();
mapGroup.visible = false;
scene.add(mapGroup);
// 周边建筑体量（按卫星影像标定）与底图共用同一套变换，校准时一起移动
const surroundGroup = new THREE.Group();
scene.add(surroundGroup);
// 3D 环境：水系/高架/公园树木/地标，与底图/城市共用同一套地图变换
const contextRoot = new THREE.Group();
const waterGroup = new THREE.Group(); waterGroup.name = 'waterGroup';
const viaductGroup = new THREE.Group(); viaductGroup.name = 'viaductGroup';
const greenGroup = new THREE.Group(); greenGroup.name = 'greenGroup';
const bridgeGroup = new THREE.Group(); bridgeGroup.name = 'bridgeGroup';
const roadGroup = new THREE.Group(); roadGroup.name = 'roadGroup';
const transitGroup = new THREE.Group(); transitGroup.name = 'transitGroup';
roadGroup.add(transitGroup);
const contextLabelGroup = new THREE.Group(); contextLabelGroup.name = 'contextLabels';
const poiLabelGroup = new THREE.Group(); poiLabelGroup.name = 'poiLabels';
contextRoot.add(waterGroup, viaductGroup, greenGroup, bridgeGroup, roadGroup, contextLabelGroup, poiLabelGroup);
scene.add(contextRoot);
let mapReady = false;
const MAP_TILE = 256, MAP_R = 6378137;
const MAP_COS = Math.cos((BASEMAP.center.lat * Math.PI) / 180);
const lonToMerc = (lon) => ((lon + 180) / 360) * 2 * Math.PI * MAP_R;
const latToMerc = (lat) => (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2 * 2 * Math.PI * MAP_R;

function applyMapTransform() {
  mapGroup.position.set(BASEMAP.offset.x, 0, BASEMAP.offset.z);
  mapGroup.rotation.y = (BASEMAP.rotationDeg * Math.PI) / 180;
  surroundGroup.position.copy(mapGroup.position);
  surroundGroup.rotation.y = mapGroup.rotation.y;
  contextRoot.position.copy(mapGroup.position);
  contextRoot.rotation.y = mapGroup.rotation.y;
}

// 世界坐标 → 底图局部坐标（东/北，米）
function worldToGeoLocal(v) {
  const th = (BASEMAP.rotationDeg * Math.PI) / 180;
  const dx = v.x - BASEMAP.offset.x, dz = v.z - BASEMAP.offset.z;
  const lx = dx * Math.cos(th) - dz * Math.sin(th);
  const lz = dx * Math.sin(th) + dz * Math.cos(th);
  return { east: lx, north: -lz };
}

// 瓦片缓存：同一张瓦片在平移/换级时只请求一次
const tileCache = new Map();
function fetchTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (!tileCache.has(key)) {
    tileCache.set(key, fetch(`/tdt/img_w/${z}/${x}/${y}`)
      .then((r) => { if (!r.ok) throw new Error('http ' + r.status); return r.blob(); })
      .then((blob) => createImageBitmap(blob))
      .catch((e) => { tileCache.delete(key); throw e; }));
  }
  return tileCache.get(key);
}
function trimTileCache() {
  if (tileCache.size <= 900) return;
  let drop = 200;
  for (const key of tileCache.keys()) {
    if (drop-- <= 0) break;
    tileCache.delete(key);
  }
}

// 把画布四周做成渐变透明，用于与下一级底图无缝叠合
function featherAlpha(ctx, w, h, px) {
  if (px <= 0) return;
  const mask = document.createElement('canvas');
  mask.width = w; mask.height = h;
  const m = mask.getContext('2d');
  m.fillStyle = '#fff';
  m.fillRect(0, 0, w, h);
  m.globalCompositeOperation = 'destination-out';
  const edge = (x0, y0, x1, y1, rx, ry, rw, rh) => {
    const g = m.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    m.fillStyle = g;
    m.fillRect(rx, ry, rw, rh);
  };
  edge(0, 0, px, 0, 0, 0, px, h);
  edge(w, 0, w - px, 0, w - px, 0, px, h);
  edge(0, 0, 0, px, 0, 0, w, px);
  edge(0, h, 0, h - px, 0, h - px, w, px);
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0);
  ctx.restore();
}

// 拼一个正方形 Mercator 画布，中心落在 geo（相对 BASEMAP.center 的东/北米）
async function stitchPlane(z, planeY, canvasPx, geo, featherPx = 0) {
  const mercPerPx = (2 * Math.PI * MAP_R) / (Math.pow(2, z) * MAP_TILE);
  const cxM = lonToMerc(BASEMAP.center.lon) + geo.east / MAP_COS;
  const cyM = latToMerc(BASEMAP.center.lat) - geo.north / MAP_COS;
  const px0 = cxM / mercPerPx - canvasPx / 2;
  const py0 = cyM / mercPerPx - canvasPx / 2;
  const t0x = Math.floor(px0 / MAP_TILE), t0y = Math.floor(py0 / MAP_TILE);
  const offX = px0 - t0x * MAP_TILE, offY = py0 - t0y * MAP_TILE;
  const cols = Math.ceil((canvasPx + offX) / MAP_TILE);
  const rows = Math.ceil((canvasPx + offY) / MAP_TILE);

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = canvasPx;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#aab4bd';
  ctx.fillRect(0, 0, canvasPx, canvasPx);
  let failed = 0;
  const jobs = [];
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      jobs.push(fetchTile(z, t0x + i, t0y + j)
        .then((bmp) => ctx.drawImage(bmp, i * MAP_TILE - offX, j * MAP_TILE - offY))
        .catch(() => { failed++; }));
    }
  }
  await Promise.all(jobs);
  if (failed) console.warn(`[天地图] z${z} 有 ${failed} 块瓦片失败（底色填充）`);
  trimTileCache();
  featherAlpha(ctx, canvasPx, canvasPx, featherPx);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const span = canvasPx * mercPerPx * MAP_COS;
  // 共面底图按绘制顺序叠加，不能互相写入深度遮挡。
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(span, span),
    new THREE.MeshLambertMaterial({ map: tex, color: 0xffffff, toneMapped: false, depthWrite: false })
  );
  plane.rotation.x = -Math.PI / 2;      // 纹理上边 = 北 = -Z
  plane.position.set(geo.east, planeY, -geo.north);
  plane.receiveShadow = true;
  return plane;
}

// LOD 平面：按相机距离切换 z17/z18，目标点移出覆盖范围时重拼
const lodState = { plane: null, z: 0, east: 0, north: 0, span: 0, busy: false, nextCheck: 0 };
const CAL_MODE = new URLSearchParams(location.search).has('calib');
const mapFades = [];
function fadeTo(mat, to, dur, done) {
  for (let i = mapFades.length - 1; i >= 0; i--) if (mapFades[i].mat === mat) mapFades.splice(i, 1);
  mapFades.push({ mat, from: mat.opacity, to, t0: performance.now(), dur, done });
}
function updateFades(now) {
  for (let i = mapFades.length - 1; i >= 0; i--) {
    const f = mapFades[i];
    const k = Math.min(1, (now - f.t0) / f.dur);
    f.mat.opacity = f.from + (f.to - f.from) * k;
    if (k >= 1) { mapFades.splice(i, 1); if (f.done) f.done(); }
  }
}

async function rebuildLod(z, geo, span) {
  if (lodState.busy) return;
  lodState.busy = true;
  try {
    const plane = await stitchPlane(z, BASEMAP.lod.y, BASEMAP.lod.canvas, geo, Math.round(BASEMAP.lod.canvas * 0.035));
    plane.material.transparent = true;
    plane.material.depthWrite = false;
    plane.material.opacity = 0;
    plane.renderOrder = 3;
    const old = lodState.plane;
    if (old) old.renderOrder = 2;
    lodState.plane = plane;
    lodState.z = z;
    lodState.east = geo.east;
    lodState.north = geo.north;
    lodState.span = span;
    mapGroup.add(plane);
    fadeTo(plane.material, 1, 450);
    if (old) {
      fadeTo(old.material, 0, 450, () => {
        mapGroup.remove(old);
        old.geometry.dispose();
        old.material.map.dispose();
        old.material.dispose();
      });
    }
  } catch (e) {
    console.warn('[天地图] LOD 加载失败', e);
  } finally {
    lodState.busy = false;
  }
}

function updateBasemap(now) {
  if (!mapReady) return;
  updateFades(now);
  const on = mapGroup.visible;
  const dist = camera.position.distanceTo(controls.target);
  if (!on || now < lodState.nextCheck) return;
  lodState.nextCheck = now + 250;
  const lv = BASEMAP.lod.levels.find((l) => dist < l.maxDist);
  if (!lv) {
    if (lodState.plane) lodState.plane.visible = false;
    return;
  }
  if (lodState.plane) lodState.plane.visible = true;
  const geo = worldToGeoLocal(controls.target);
  const span = BASEMAP.lod.canvas * ((2 * Math.PI * MAP_R) / Math.pow(2, lv.z) / MAP_TILE) * MAP_COS;
  const moved = lodState.plane
    ? Math.max(Math.abs(geo.east - lodState.east), Math.abs(geo.north - lodState.north))
    : Infinity;
  if (lodState.plane && lodState.z === lv.z && moved < span * 0.3) return;
  rebuildLod(lv.z, geo, span);
}

async function loadBasemap() {
  if (mapReady) return;
  mapReady = true;
  applyMapTransform();
  const toast = document.createElement('div');
  toast.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:35;background:rgba(20,30,40,.82);color:#dfe8f0;font-size:12px;padding:6px 16px;border-radius:14px;pointer-events:none';
  toast.textContent = '卫星底图加载中…';
  document.body.appendChild(toast);
  try {
    const contextPlane = await stitchPlane(BASEMAP.context.z, BASEMAP.context.y, BASEMAP.context.canvas, { east: 0, north: 0 }, 0);
    mapGroup.add(contextPlane);
    mapGroup.visible = $('tg-map').checked;
    if (mapGroup.visible) groundGroup.visible = false;
    lodState.nextCheck = 0; // 下一帧按当前相机拉取 LOD
    console.log('[天地图] 卫星底图就绪', BASEMAP.center.lon + ',' + BASEMAP.center.lat);
  } catch (e) {
    console.warn('[天地图] 底图加载失败', e);
  }
  toast.remove();
}

$('tg-map').onchange = (e) => {
  if (e.target.checked) {
    mapGroup.visible = true;
    groundGroup.visible = false;
    loadBasemap();
  } else {
    mapGroup.visible = false;
    groundGroup.visible = true;
  }
};
if ($('tg-map').checked) loadBasemap();

// 底图校准：?calib=1；方向键平移（Shift ×10）、Q/E 旋转、P 打印配置，自动存 localStorage
const calibHuds = []; // ?calib 时的两个校准浮层，进透视要临时收起来
if (CAL_MODE) {
  const hud = document.createElement('div');
  hud.style.cssText = 'position:fixed;bottom:56px;right:12px;z-index:60;background:rgba(20,30,40,.86);color:#dfe8f0;font:12px/1.6 Menlo,monospace;padding:10px 12px;border-radius:10px;white-space:pre;pointer-events:none';
  document.body.appendChild(hud);
  calibHuds.push(hud);
  const sync = () => {
    hud.textContent = `底图校准\n中心 ${BASEMAP.center.lon.toFixed(6)}, ${BASEMAP.center.lat.toFixed(6)}\n偏移 ${BASEMAP.offset.x.toFixed(1)}, ${BASEMAP.offset.z.toFixed(1)} m\n旋转 ${BASEMAP.rotationDeg.toFixed(2)}°\n方向键平移 · Q/E 旋转 · Shift ×10 · P 导出`;
  };
  sync();
  window.addEventListener('keydown', (e) => {
    const k = e.shiftKey ? 10 : 1;
    let hit = true;
    if (e.key === 'ArrowLeft') BASEMAP.offset.x -= k;
    else if (e.key === 'ArrowRight') BASEMAP.offset.x += k;
    else if (e.key === 'ArrowUp') BASEMAP.offset.z -= k;
    else if (e.key === 'ArrowDown') BASEMAP.offset.z += k;
    else if (e.key === 'q' || e.key === 'Q') BASEMAP.rotationDeg -= e.shiftKey ? 1 : 0.1;
    else if (e.key === 'e' || e.key === 'E') BASEMAP.rotationDeg += e.shiftKey ? 1 : 0.1;
    else if (e.key === 'p' || e.key === 'P') {
      console.log(JSON.stringify({ center: BASEMAP.center, rotationDeg: +BASEMAP.rotationDeg.toFixed(2), offset: { x: +BASEMAP.offset.x.toFixed(1), z: +BASEMAP.offset.z.toFixed(1) } }));
      return;
    } else hit = false;
    if (!hit) return;
    e.preventDefault();
    applyMapTransform();
    sync();
    localStorage.setItem('dt.basemap.v2', JSON.stringify({ center: BASEMAP.center, rotationDeg: BASEMAP.rotationDeg, offset: BASEMAP.offset }));
  });

  // 模型配准校准：W/A/S/D 平移（Shift ×10）、Z/C 旋转、M 打印配置，自动存 localStorage
  const modelHud = document.createElement('div');
  modelHud.style.cssText = 'position:fixed;bottom:56px;left:12px;z-index:60;background:rgba(20,30,40,.86);color:#dfe8f0;font:12px/1.6 Menlo,monospace;padding:10px 12px;border-radius:10px;white-space:pre;pointer-events:none';
  document.body.appendChild(modelHud);
  calibHuds.push(modelHud);
  const syncModel = () => {
    modelHud.textContent = `模型配准校准\n平移 ${REAL_CAL.x.toFixed(1)}, ${REAL_CAL.z.toFixed(1)} m\n旋转 ${REAL_CAL.rotDeg.toFixed(2)}°\nW/A/S/D 平移 · Z/C 旋转 · Shift ×10 · M 导出`;
  };
  syncModel();
  window.addEventListener('keydown', (e) => {
    const k = e.shiftKey ? 10 : 1;
    let hit = true;
    if (e.key === 'w' || e.key === 'W') REAL_CAL.z -= k;
    else if (e.key === 's' || e.key === 'S') REAL_CAL.z += k;
    else if (e.key === 'a' || e.key === 'A') REAL_CAL.x -= k;
    else if (e.key === 'd' || e.key === 'D') REAL_CAL.x += k;
    else if (e.key === 'z' || e.key === 'Z') REAL_CAL.rotDeg -= e.shiftKey ? 1 : 0.25;
    else if (e.key === 'c' || e.key === 'C') REAL_CAL.rotDeg += e.shiftKey ? 1 : 0.25;
    else if (e.key === 'm' || e.key === 'M') {
      console.log('[模型配准]', JSON.stringify({ x: +REAL_CAL.x.toFixed(1), z: +REAL_CAL.z.toFixed(1), rotDeg: +REAL_CAL.rotDeg.toFixed(2) }));
      return;
    } else hit = false;
    if (!hit) return;
    e.preventDefault();
    applyRealCal();
    syncModel();
    localStorage.setItem('dt.realmodel.v2', JSON.stringify({ x: REAL_CAL.x, z: REAL_CAL.z, rotDeg: REAL_CAL.rotDeg }));
  });
}


// 真实建筑轮廓（百度建筑 2020，WGS84；已换算到地图坐标系），与底图共用变换
const CITY_HEIGHT_SCALE = 1.0;
// 医院周边精细半径：近处高精度立面/女儿墙/底商，远处做轻量体量，保证聚焦区域质感
const CITY_DETAIL_R = 650;
const CITY_HEIGHT_MAX = 260;
const CITY_BAY = 4.0, CITY_FLOOR = 3.2;
const CITY_TILE_U = CITY_BAY * 2, CITY_TILE_V = CITY_FLOOR * 2;
const CITY_ZONE_PRIORITY = { hospital: 0, school: 1, sports: 2, commercial: 3, residential: 4 };
let roofPropsGroup = null;
let cityShellGroup = null;
let aviationMat = null;
let lampMat = null;
let lampGlowMat = null;
const cityMats = [];
const cityNearBuildings = [];

function cityHash(ax, az) {
  let h = (Math.round(ax * 13.7) * 374761393 + Math.round(az * 7.3) * 668265263) >>> 0;
  h = (h ^ (h >>> 13)) * 1274126177 >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], zi = ring[i][1], xj = ring[j][0], zj = ring[j][1];
    if (((zi > z) !== (zj > z)) && (x < ((xj - xi) * (z - zi)) / (zj - zi) + xi)) inside = !inside;
  }
  return inside;
}
function cityCategory(cx, cz, h, area) {
  let best = null;
  for (const zn of CONTEXT.zones || []) {
    if (!pointInRing(cx, cz, zn.ring)) continue;
    const p = CITY_ZONE_PRIORITY[zn.cls];
    if (p == null) continue;
    if (!best || p < best.p) best = { cls: zn.cls, p };
  }
  if (best) return best.cls;
  if (h >= 60 || area > 3000) return 'office';
  if (h <= 50) return 'residential';
  return 'mixed';
}
function cityFacadeKind(cat, h, area) {
  if (cat === 'school' || cat === 'sports') return 'mixed';
  if (cat === 'hospital') return 'office';
  if (h >= 70 && area > 260) return 'glass';
  if (cat === 'residential') return h >= 42 ? 'office' : 'residential';
  if (cat === 'office' || h >= 60) return 'office';
  return 'mixed';
}
// 低饱和、暖灰到冷蓝灰的分区色；高度越高越冷、略暗，再叠加确定性微扰
function cityColor(cat, h, seed) {
  const pal = {
    residential: [0xd3cabb, 0xccc2b2, 0xc5bbaa],
    office: [0xb4c1c8, 0xa9b8c1, 0x9fb2bd],
    mixed: [0xc8c5bd, 0xbfbeb7, 0xb6bab8],
    school: [0xd0c09f, 0xc6b794],
    hospital: [0xd7e0de, 0xccd8d6],
    sports: [0xc7cdcb, 0xbdc4c2],
    commercial: [0xc1cacd, 0xb6c1c5],
  }[cat] || [0xc8c5bd];
  const c = new THREE.Color(pal[Math.floor(seed * pal.length) % pal.length]);
  const t = THREE.MathUtils.clamp(h / 100, 0, 1);
  c.offsetHSL((seed - 0.5) * 0.028, (seed - 0.5) * 0.06 - t * 0.02, 0.02 - t * 0.07 + (seed - 0.5) * 0.045);
  return c;
}

function facadeCanvas(kind, size, emissive) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const cell = size / 2;
  const glass = kind === 'glass' || kind === 'office';
  if (emissive) {
    g.fillStyle = '#000000';
    g.fillRect(0, 0, size, size);
  } else {
    g.fillStyle = kind === 'glass' ? '#c2d2da' : kind === 'office' ? '#d7e0e4' : kind === 'residential' ? '#dcd9d1' : '#d6d3cb';
    g.fillRect(0, 0, size, size);
    g.fillStyle = 'rgba(120,130,135,0.075)';
    for (let i = 0; i < 2; i++) g.fillRect(i * cell + cell * 0.5 - 1, 0, 2, size);
  }
  const litRate = kind === 'residential' ? 3 : kind === 'glass' ? 4 : kind === 'office' ? 4 : 2;
  for (let r = 0; r < 2; r++) {
    for (let col = 0; col < 2; col++) {
      const x = col * cell, y = r * cell;
      const mx = kind === 'residential' ? cell * 0.22 : glass ? cell * 0.05 : cell * 0.11;
      const my = kind === 'residential' ? cell * 0.18 : cell * 0.12;
      const ww = cell - mx * 2, wh = cell - my * 2 - cell * 0.06;
      const wx = x + mx, wy = y + my;
      const variant = (r * 2 + col) % 4;
      const lit = ((r * 11 + col * 7 + (kind === 'office' ? 3 : 0) + (kind === 'glass' ? 5 : 0)) % 10) < litRate;
      if (emissive) {
        if (!lit) continue;
        const cool = kind === 'office' || kind === 'glass';
        const a = 0.20 + ((r * 5 + col * 3) % 4) * 0.07;
        g.fillStyle = cool ? `rgba(168,208,232,${a})` : `rgba(255,188,118,${a})`;
        g.fillRect(wx, wy, ww, wh);
        g.fillStyle = cool ? 'rgba(212,234,246,0.50)' : 'rgba(255,214,158,0.52)';
        g.fillRect(wx + ww * 0.16, wy + wh * 0.14, ww * 0.68, wh * 0.66);
        continue;
      }
      g.fillStyle = glass ? '#a9b8bf' : '#bdb7ab';
      g.fillRect(wx - 2, wy - 2, ww + 4, wh + 4);
      const gr = g.createLinearGradient(0, wy, 0, wy + wh);
      if (glass) {
        gr.addColorStop(0, '#22343f');
        gr.addColorStop(0.45, '#67818f');
        gr.addColorStop(1, '#9fb8c5');
      } else {
        gr.addColorStop(0, '#1d2a31');
        gr.addColorStop(0.5, '#4b5e68');
        gr.addColorStop(1, '#7d9099');
      }
      g.fillStyle = gr;
      g.fillRect(wx, wy, ww, wh);
      g.fillStyle = glass ? '#b1c0c7' : '#c0baae';
      g.fillRect(wx + ww * 0.5 - 1, wy, 2, wh);
      if (glass) {
        g.fillRect(wx + ww * 0.25 - 1, wy, 2, wh);
        g.fillRect(wx + ww * 0.75 - 1, wy, 2, wh);
      }
      g.fillStyle = 'rgba(80,90,95,0.18)';
      g.fillRect(wx - 2, wy + wh + 2, ww + 4, 2);
      if (kind === 'residential') {
        if (variant === 0) {
          g.fillStyle = 'rgba(205,202,192,0.58)';
          g.fillRect(x + cell * 0.10, y + cell * 0.80, cell * 0.80, cell * 0.10);
        } else if (variant === 1) {
          g.fillStyle = 'rgba(225,221,210,0.42)';
          for (let b = 0; b < 4; b++) g.fillRect(wx + 2, wy + wh * (0.16 + b * 0.2), ww - 4, 2);
        } else if (variant === 2) {
          g.fillStyle = 'rgba(120,124,126,0.9)';
          g.fillRect(wx + ww * 0.68, wy + wh * 0.62, ww * 0.26, wh * 0.26);
          g.fillStyle = 'rgba(70,74,76,0.6)';
          g.fillRect(wx + ww * 0.70, wy + wh * 0.64, ww * 0.22, 2);
        } else {
          g.fillStyle = 'rgba(244,233,214,0.28)';
          g.fillRect(wx + ww * 0.08, wy + wh * 0.10, ww * 0.84, wh * 0.8);
          g.fillStyle = 'rgba(220,205,182,0.5)';
          g.fillRect(wx + ww * 0.08, wy + wh * 0.1, ww * 0.18, wh * 0.8);
        }
      } else if (variant === 1) {
        g.fillStyle = 'rgba(220,226,228,0.32)';
        for (let b = 0; b < 5; b++) g.fillRect(wx + 2, wy + wh * (0.12 + b * 0.17), ww - 4, 2);
      } else if (variant === 2) {
        g.fillStyle = 'rgba(38,54,64,0.30)';
        g.fillRect(wx + ww * 0.55, wy, ww * 0.45, wh);
      }
    }
  }
  if (!emissive) {
    g.fillStyle = 'rgba(48,55,59,0.34)';
    for (let r = 1; r < 2; r++) g.fillRect(0, r * cell - 1, size, 3);
  }
  return c;
}
function podiumCanvas(emissive) {
  const w = 256, h = 128;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = emissive ? '#000000' : '#2f3a41';
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < 8; i++) {
    const x = i * 32;
    if (!emissive) {
      const gr = g.createLinearGradient(0, 12, 0, h);
      gr.addColorStop(0, '#6d8b99');
      gr.addColorStop(0.55, '#8ba4b0');
      gr.addColorStop(1, '#42525c');
      g.fillStyle = gr;
      g.fillRect(x + 4, 14, 24, h - 20);
      g.fillStyle = 'rgba(220,235,240,0.22)';
      g.fillRect(x + 4, 14, 24, 6);
      g.fillStyle = '#1f282e';
      g.fillRect(x + 30, 0, 2, h);
    } else if ((i * 7) % 10 < 6) {
      g.fillStyle = `rgba(255,206,146,${0.45 + (i % 3) * 0.15})`;
      g.fillRect(x + 6, 20, 20, h - 34);
      g.fillStyle = 'rgba(255,235,200,0.75)';
      g.fillRect(x + 10, 26, 12, 10);
    }
  }
  if (!emissive) {
    g.fillStyle = 'rgba(230,238,240,0.7)';
    g.fillRect(0, 0, w, 6);
    g.fillStyle = 'rgba(10,16,20,0.4)';
    g.fillRect(0, h - 6, w, 6);
  }
  return c;
}
function canvasTexture(c, repeat = true) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}
function facadeSet(kind) {
  return {
    high: { day: canvasTexture(facadeCanvas(kind, 512, false)), night: canvasTexture(facadeCanvas(kind, 512, true)) },
    low: { day: canvasTexture(facadeCanvas(kind, 128, false)), night: canvasTexture(facadeCanvas(kind, 128, true)) },
  };
}
function makeCityMat(kind, opts = {}) {
  const set = facadeSet(kind);
  const m = new THREE.MeshStandardMaterial({
    map: set.high.day,
    vertexColors: true,
    side: THREE.DoubleSide,
    roughness: opts.roughness ?? 0.82,
    metalness: opts.metalness ?? 0.04,
    emissive: 0xffffff,
    emissiveMap: set.high.night,
    emissiveIntensity: 0,
    envMapIntensity: opts.env ?? 0.55,
  });
  m.userData.facade = { highMap: set.high.day, lowMap: set.low.day, highEmissive: set.high.night, lowEmissive: set.low.night };
  m.userData.nightGain = opts.nightGain ?? 1;
  cityMats.push(m);
  return m;
}
function buildRoofProps() {
  roofPropsGroup = new THREE.Group();
  roofPropsGroup.name = 'roofProps';
  surroundGroup.add(roofPropsGroup);
  const boxMat = new THREE.MeshStandardMaterial({ color: 0x8f9496, roughness: 0.82, metalness: 0.04, envMapIntensity: 0.2 });
  const tankMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a2, roughness: 0.78, metalness: 0.08, envMapIntensity: 0.22 });
  const boxes = [], tanks = [], antennas = [];
  let seed = 1234567;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3();
  for (const b of cityNearBuildings) {
    const { minX, maxX, minZ, maxZ, h, area, cx, cz } = b;
    if (h < 12 || area < 90) continue;
    const w = maxX - minX, d = maxZ - minZ;
    if (w < 5 || d < 5) continue;
    const count = w * d > 520 ? 2 : 1;
    for (let k = 0; k < count; k++) {
      const sx = 1.2 + rnd() * 2.6;
      const sy = 0.7 + rnd() * 1.5;
      const sz = 1.2 + rnd() * 2.6;
      const x = minX + w * (0.18 + rnd() * 0.64);
      const z = minZ + d * (0.18 + rnd() * 0.64);
      v.set(x, h + sy / 2 + 0.02, z);
      sc.set(sx, sy, sz);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * Math.PI);
      m4.compose(v, q, sc);
      if (rnd() < 0.78) boxes.push({ m: m4.clone(), c: rnd() });
      else tanks.push({ m: m4.clone(), c: rnd() });
    }
    if (h >= 80) antennas.push({ x: cx, z: cz, h });
  }
  const tint = (mesh, list) => {
    const col = new THREE.Color();
    list.forEach(({ c }, i) => {
      col.setHSL(0.56, 0.02, 0.22 + c * 0.10);
      mesh.setColorAt(i, col);
    });
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  };
  const addInst = (geo, mat, list) => {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach(({ m }, i) => mesh.setMatrixAt(i, m));
    mesh.instanceMatrix.needsUpdate = true;
    tint(mesh, list);
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    roofPropsGroup.add(mesh);
  };
  addInst(new THREE.BoxGeometry(1, 1, 1), boxMat, boxes);
  addInst(new THREE.CylinderGeometry(0.55, 0.55, 1, 10), tankMat, tanks);
  if (antennas.length) {
    const geo = new THREE.CylinderGeometry(0.09, 0.14, 5, 5);
    const mat = new THREE.MeshStandardMaterial({ color: 0x6f777c, roughness: 0.5, metalness: 0.5, envMapIntensity: 0.6 });
    const mesh = new THREE.InstancedMesh(geo, mat, antennas.length);
    antennas.forEach((a, i) => {
      v.set(a.x, a.h + 2.5, a.z);
      sc.set(1, 1, 1); q.identity();
      m4.compose(v, q, sc);
      mesh.setMatrixAt(i, m4);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    roofPropsGroup.add(mesh);
  }
  console.log('[屋顶] 设备', boxes.length + tanks.length, '个 · 天线', antennas.length, '根');
}

// 改变窗间墙面时，同步调整贴图周期以保持窗洞实际尺寸。
const CITY_WINDOW_PERIOD_X = 1.31, CITY_WINDOW_PERIOD_Y = 1.33;
// 墙面单独提亮，窗洞不发光，避免背阴面过暗或出现异色窗。
function whiteFacadeCanvas(emissive) {
  const size = 2048, CW = 3, cell = size / CW;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#d6d6d6';
  g.fillRect(0, 0, size, size);
  g.fillStyle = emissive ? '#000000' : '#999999';
  for (let gy = 0; gy < CW; gy++) {
    for (let gx = 0; gx < CW; gx++) {
      const x = gx * cell, y = gy * cell;
      const wf = 0.69 / CITY_WINDOW_PERIOD_X, hf = 0.67 / CITY_WINDOW_PERIOD_Y;
      const wx = Math.round(x + cell * (1 - wf) / 2), wy = Math.round(y + cell * (1 - hf) / 2);
      const ww = Math.round(cell * wf), wh = Math.round(cell * hf);
      g.fillRect(wx, wy, ww, wh);
    }
  }
  return c;
}

// 周边城市体量：浅灰外立面 + 窗户贴图；关夜景窗户发光与阴影
function darkCity() {
  const white = new THREE.Color(0xffffff);
  const facadeWhite = new THREE.Color(1.25, 1.25, 1.25);
  const lift = new THREE.Color(0x8a97a1);
  const winDay = canvasTexture(whiteFacadeCanvas(false));
  const winNight = canvasTexture(whiteFacadeCanvas(true));
  winDay.repeat.set(1 / CITY_WINDOW_PERIOD_X, 1 / CITY_WINDOW_PERIOD_Y);
  winNight.repeat.copy(winDay.repeat);
  surroundGroup.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (m.transparent) continue; // 航空灯等本来就透明的保持原样
      m.vertexColors = false;
      m.color = white;
      m.needsUpdate = true;
      if (m.userData.facade) {
        // 立面：窗户贴图 + 发光图（墙体提亮已烘焙进图，随昼夜整体缩放）
        m.map = winDay;
        m.color = facadeWhite; // >1 抵消 ACES+0.82 曝光对白墙的压灰，窗色在贴图里已相应压暗
        m.emissiveMap = winNight;
        m.emissive = white;
        m.emissiveIntensity = 1;
        m.userData.emissiveBase = 1;
        m.userData.nightGain = (m.userData.nightGain || 1) / 0.32;
      } else {
        // 屋面等：保持纯白 + 基础自发光托底
        m.map = null;
        m.emissiveMap = null;
        m.emissive = lift;
        m.emissiveIntensity = 0;
        m.userData.emissiveBase = 0.32;
      }
    }
    o.castShadow = false;
    o.receiveShadow = false;
  });
  if (cityShellGroup) cityShellGroup.visible = false;
  if (roofPropsGroup) roofPropsGroup.visible = false;
}
function wallBucket() { return { pos: [], nrm: [], uv: [], col: [] }; }
function pushWalls(dst, contour, h, color, u0, v0) {
  const m = contour.length;
  const cb = color.clone().multiplyScalar(0.72);
  const ct = color.clone().multiplyScalar(1.0);
  for (let i = 0; i < m; i++) {
    const a = contour[i], b = contour[(i + 1) % m];
    const dx = b.x - a.x, dz = b.y - a.y;
    const len = Math.hypot(dx, dz);
    if (len < 0.15) continue;
    const nx = dz / len, nz = -dx / len;
    const u = len / CITY_TILE_U, v = h / CITY_TILE_V;
    dst.pos.push(a.x, 0, a.y, b.x, 0, b.y, b.x, h, b.y);
    dst.pos.push(a.x, 0, a.y, b.x, h, b.y, a.x, h, a.y);
    for (let k = 0; k < 6; k++) dst.nrm.push(nx, 0, nz);
    dst.uv.push(u0, v0, u0 + u, v0, u0 + u, v0 + v);
    dst.uv.push(u0, v0, u0 + u, v0 + v, u0, v0 + v);
    dst.col.push(cb.r, cb.g, cb.b, cb.r, cb.g, cb.b, ct.r, ct.g, ct.b);
    dst.col.push(cb.r, cb.g, cb.b, ct.r, ct.g, ct.b, ct.r, ct.g, ct.b);
  }
}
function pushRoof(r, contour, h, color) {
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  const rc = color.clone().lerp(new THREE.Color(0x6f7578), 0.72).multiplyScalar(0.86);
  for (const t of tris) {
    const a = contour[t[0]], b = contour[t[1]], c = contour[t[2]];
    r.pos.push(a.x, h, a.y, b.x, h, b.y, c.x, h, c.y);
    for (let k = 0; k < 3; k++) r.col.push(rc.r, rc.g, rc.b);
  }
}
function pushParapet(p, contour, h, color) {
  const ph = h + 0.78, inn = 0.30;
  const co = color.clone().multiplyScalar(1.08);
  const cc = color.clone().multiplyScalar(1.16);
  const ci = color.clone().multiplyScalar(0.93);
  const m = contour.length;
  for (let i = 0; i < m; i++) {
    const a = contour[i], b = contour[(i + 1) % m];
    const dx = b.x - a.x, dz = b.y - a.y;
    const len = Math.hypot(dx, dz);
    if (len < 0.3) continue;
    const nx = dz / len, nz = -dx / len;
    const ix = -nx * inn, iz = -nz * inn;
    // 外墙
    p.pos.push(a.x, h, a.y, b.x, h, b.y, b.x, ph, b.y);
    p.pos.push(a.x, h, a.y, b.x, ph, b.y, a.x, ph, a.y);
    for (let k = 0; k < 6; k++) { p.nrm.push(nx, 0, nz); p.col.push(co.r, co.g, co.b); }
    // 顶面压顶
    p.pos.push(a.x, ph, a.y, b.x, ph, b.y, b.x + ix, ph, b.y + iz);
    p.pos.push(a.x, ph, a.y, b.x + ix, ph, b.y + iz, a.x + ix, ph, a.y + iz);
    for (let k = 0; k < 6; k++) { p.nrm.push(0, 1, 0); p.col.push(cc.r, cc.g, cc.b); }
    // 内侧回落，形成有厚度的女儿墙
    p.pos.push(a.x + ix, ph, a.y + iz, b.x + ix, ph, b.y + iz, b.x + ix, h, b.y + iz);
    p.pos.push(a.x + ix, ph, a.y + iz, b.x + ix, h, b.y + iz, a.x + ix, h, a.y + iz);
    for (let k = 0; k < 6; k++) { p.nrm.push(-nx, 0, -nz); p.col.push(ci.r, ci.g, ci.b); }
  }
}
function pushPodium(p, contour, h, color, u0) {
  const ph = Math.min(4.2, Math.max(2.8, h * 0.32));
  const cb = color.clone().multiplyScalar(0.92);
  const m = contour.length;
  for (let i = 0; i < m; i++) {
    const a = contour[i], b = contour[(i + 1) % m];
    const dx = b.x - a.x, dz = b.y - a.y;
    const len = Math.hypot(dx, dz);
    if (len < 0.3) continue;
    const nx = dz / len, nz = -dx / len;
    const u = len / 10;
    p.pos.push(a.x, 0, a.y, b.x, 0, b.y, b.x, ph, b.y);
    p.pos.push(a.x, 0, a.y, b.x, ph, b.y, a.x, ph, a.y);
    for (let k = 0; k < 6; k++) { p.nrm.push(nx, 0, nz); p.col.push(cb.r, cb.g, cb.b); }
    p.uv.push(u0, 0, u0 + u, 0, u0 + u, 1);
    p.uv.push(u0, 0, u0 + u, 1, u0, 1);
  }
}
function pushCanopy(c, contour, h, color) {
  const ph = Math.min(4.2, Math.max(2.8, h * 0.32)) + 0.16;
  const out = 0.72;
  const ct = color.clone().multiplyScalar(1.18);
  const cf = color.clone().multiplyScalar(1.02);
  const m = contour.length;
  for (let i = 0; i < m; i++) {
    const a = contour[i], b = contour[(i + 1) % m];
    const dx = b.x - a.x, dz = b.y - a.y;
    const len = Math.hypot(dx, dz);
    if (len < 0.3) continue;
    const nx = dz / len, nz = -dx / len;
    // 雨棚顶面
    c.pos.push(a.x, ph, a.y, b.x, ph, b.y, b.x + nx * out, ph, b.y + nz * out);
    c.pos.push(a.x, ph, a.y, b.x + nx * out, ph, b.y + nz * out, a.x + nx * out, ph, a.y + nz * out);
    for (let k = 0; k < 6; k++) { c.nrm.push(0, 1, 0); c.col.push(ct.r, ct.g, ct.b); }
    // 前沿
    c.pos.push(a.x + nx * out, ph, a.y + nz * out, b.x + nx * out, ph, b.y + nz * out, b.x + nx * out, ph - 0.28, b.y + nz * out);
    c.pos.push(a.x + nx * out, ph, a.y + nz * out, b.x + nx * out, ph - 0.28, b.y + nz * out, a.x + nx * out, ph - 0.28, a.y + nz * out);
    for (let k = 0; k < 6; k++) { c.nrm.push(nx, 0, nz); c.col.push(cf.r, cf.g, cf.b); }
  }
}
function buildCity() {
  if (!CITY || !CITY.buildings.length) return;
  const matNearRes = makeCityMat('residential', { roughness: 0.9, env: 0.18, nightGain: 0.44 });
  const matNearOffice = makeCityMat('office', { roughness: 0.72, metalness: 0.08, env: 0.32, nightGain: 0.52 });
  const matNearMixed = makeCityMat('mixed', { roughness: 0.88, env: 0.2, nightGain: 0.36 });
  const matNearGlass = makeCityMat('glass', { roughness: 0.26, metalness: 0.42, env: 0.65, nightGain: 0.65 });
  const matFarA = makeCityMat('mixed', { roughness: 0.92, env: 0.12, nightGain: 0.28 });
  const matFarB = makeCityMat('office', { roughness: 0.82, metalness: 0.05, env: 0.2, nightGain: 0.36 });
  const podiumDay = canvasTexture(podiumCanvas(false), true);
  podiumDay.wrapT = THREE.ClampToEdgeWrapping;
  const podiumNight = canvasTexture(podiumCanvas(true), true);
  podiumNight.wrapT = THREE.ClampToEdgeWrapping;
  const matPodium = new THREE.MeshStandardMaterial({
    map: podiumDay, vertexColors: true, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.18,
    emissive: 0xffffff, emissiveMap: podiumNight, emissiveIntensity: 0, envMapIntensity: 0.7,
  });
  matPodium.userData.facade = { highMap: podiumDay, lowMap: podiumDay, highEmissive: podiumNight, lowEmissive: podiumNight };
  matPodium.userData.nightGain = 0.3;
  cityMats.push(matPodium);
  const matParapet = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.8, metalness: 0.02, envMapIntensity: 0.45 });
  const matCanopy = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.62, metalness: 0.12, envMapIntensity: 0.6 });
  const matRoof = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.9, metalness: 0.03, envMapIntensity: 0.3 });

  const buckets = {
    nearRes: wallBucket(), nearOffice: wallBucket(), nearMixed: wallBucket(), nearGlass: wallBucket(),
    farA: wallBucket(), farB: wallBucket(),
  };
  const roofs = { near: { pos: [], col: [] }, far: { pos: [], col: [] } };
  const parapet = { pos: [], nrm: [], col: [] };
  const podium = { pos: [], nrm: [], uv: [], col: [] };
  const canopy = { pos: [], nrm: [], col: [] };
  const aviation = [];
  cityNearBuildings.length = 0;
  const contour = [];
  let nearCount = 0, farCount = 0;

  for (const item of CITY.buildings) {
    const h = Math.min(CITY_HEIGHT_MAX, Math.max(3, item[0] * CITY_HEIGHT_SCALE));
    const n = (item.length - 1) / 2;
    if (n < 3) continue;
    contour.length = 0;
    for (let i = 0; i < n; i++) {
      const x = item[1 + i * 2], z = item[2 + i * 2];
      if (i === n - 1 && Math.abs(x - item[1]) < 0.01 && Math.abs(z - item[2]) < 0.01) break;
      contour.push(new THREE.Vector2(x, z));
    }
    const m = contour.length;
    if (m < 3) continue;
    let area2 = 0, cx = 0, cz = 0;
    for (let i = 0; i < m; i++) {
      const p = contour[i], q = contour[(i + 1) % m];
      area2 += p.x * q.y - q.x * p.y;
      cx += p.x; cz += p.y;
    }
    const area = Math.abs(area2) / 2;
    if (area < 12) continue;
    if (area2 < 0) contour.reverse();
    cx /= m; cz /= m;
    const cat = cityCategory(cx, cz, h, area);
    const seed = cityHash(cx, cz);
    const baseCol = cityColor(cat, h, seed);
    const near = Math.hypot(cx, cz) <= CITY_DETAIL_R;
    const kind = cityFacadeKind(cat, h, area);
    const u0 = Math.floor(seed * 2) / 2;
    const v0 = Math.floor(((seed * 7) % 1) * 2) / 2;
    let bucket;
    if (near) {
      bucket = kind === 'glass' ? buckets.nearGlass : kind === 'office' ? buckets.nearOffice : kind === 'residential' ? buckets.nearRes : buckets.nearMixed;
    } else {
      bucket = cat === 'office' || h >= 50 ? buckets.farB : buckets.farA;
    }
    pushWalls(bucket, contour, h, baseCol, u0, v0);
    pushRoof(near ? roofs.near : roofs.far, contour, h, baseCol);
    if (near) {
      nearCount++;
      let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
      for (const p of contour) {
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minZ = Math.min(minZ, p.y); maxZ = Math.max(maxZ, p.y);
      }
      cityNearBuildings.push({ cx, cz, minX, maxX, minZ, maxZ, h, area, cat });
      if (h >= 8 && area >= 80) pushParapet(parapet, contour, h, baseCol);
      if (h >= 8 && area >= 220) pushPodium(podium, contour, h, baseCol, u0);
      if (h >= 10 && area >= 300) pushCanopy(canopy, contour, h, baseCol);
      if (h >= 80) aviation.push(cx, h + 1.1, cz);
    } else {
      farCount++;
    }
  }

  const addWalls = (bucket, mat, name) => {
    if (!bucket.pos.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(bucket.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(bucket.nrm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(bucket.uv, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(bucket.col, 3));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.castShadow = mesh.receiveShadow = true;
    surroundGroup.add(mesh);
  };
  const addSimple = (data, mat, group, computeNormals) => {
    if (!data.pos.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(data.pos, 3));
    if (data.nrm) geo.setAttribute('normal', new THREE.Float32BufferAttribute(data.nrm, 3));
    if (data.uv) geo.setAttribute('uv', new THREE.Float32BufferAttribute(data.uv, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(data.col, 3));
    if (computeNormals) geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  };

  addWalls(buckets.nearRes, matNearRes, 'cityNearRes');
  addWalls(buckets.nearOffice, matNearOffice, 'cityNearOffice');
  addWalls(buckets.nearMixed, matNearMixed, 'cityNearMixed');
  addWalls(buckets.nearGlass, matNearGlass, 'cityNearGlass');
  addWalls(buckets.farA, matFarA, 'cityFarA');
  addWalls(buckets.farB, matFarB, 'cityFarB');
  addSimple(roofs.near, matRoof, surroundGroup, true);
  addSimple(roofs.far, matRoof, surroundGroup, true);

  cityShellGroup = new THREE.Group();
  cityShellGroup.name = 'cityShell';
  surroundGroup.add(cityShellGroup);
  addSimple(parapet, matParapet, cityShellGroup, false);
  addSimple(podium, matPodium, cityShellGroup, false);
  addSimple(canopy, matCanopy, cityShellGroup, false);

  if (aviation.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(aviation, 3));
    aviationMat = new THREE.PointsMaterial({
      color: 0xff4a3d, map: makeGlowTexture(64), size: 6, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true, toneMapped: false,
    });
    const pts = new THREE.Points(geo, aviationMat);
    pts.frustumCulled = false;
    surroundGroup.add(pts);
  }
  console.log('[城市体量] 真实轮廓', CITY.buildings.length, '栋（半径 ' + CITY.radius + 'm）',
    '· 近景', nearCount, '远景区', farCount,
    '· 立面组', Object.entries(buckets).map(([k, v]) => k + ':' + (v.pos.length / 18)).join(','));
}
buildCity();
buildRoofProps();
darkCity();
makeVignette();
// 周边建筑有两套来源，互斥：
//   · 高保真模式：周边完全由 Unity 的"杭州"模型渲染，我们自己的程序化城市必须保持隐藏，
//     开关只调 SetHangzhouOpacity（1 显示 / 0 透明）
//   · 精模模式：Unity 不参与，开关只切我们自己的 surroundGroup
function applySurroundVisibility() {
  const on = $('tg-surround').checked;
  surroundGroup.visible = on && !UNITY_ACTIVE;
  if (UNITY_ACTIVE) pushHangzhouOpacity();
}
$('tg-surround').onchange = () => applySurroundVisibility();
applySurroundVisibility();
function pushHangzhouOpacity() {
  if (!UNITY.on || !UNITY.ready || !UNITY.instance) return;
  const on = $('tg-surround').checked;
  sendUnity('Main Camera', 'SetHangzhouOpacity', on ? 1 : 0);
}
// 前景虚拟人（APNG 吉祥物）：工作台设置「显示虚拟人」控制，默认显示
function syncGreet() { $('greet-apng').style.display = $('tg-greet').checked ? '' : 'none'; }
$('tg-greet').addEventListener('change', syncGreet);
syncGreet();

// ---------- 画质档位：自动按帧率，手动可切高/中/低 ----------
const QUALITY = { mode: 'auto', value: 'high', done: false, started: false, frames: 0, t0: 0 };
const UNITY_SCALE = { auto: 1, high: 1, medium: 0.85, low: 0.7 };
function applyQuality(q) {
  QUALITY.value = q;
  // 城市为白膜：无贴图可切换；屋顶装饰/壳层细节已移除
  if (cityShellGroup) cityShellGroup.visible = false;
  if (treeInstances) treeInstances.visible = q !== 'low';
  if (roofPropsGroup) roofPropsGroup.visible = false;
  if (aviationMat) aviationMat.size = q === 'high' ? 6 : 4.2;
  // 全屏 1080p@1.5x 填充率吃紧：high 档渲染分辨率压到 1.25，观感几乎无损
  const px = q === 'high' ? 1.25 : 1;
  // Unity 模式下叠加层只剩机器人/标签，保持 1x
  renderer.setPixelRatio(UNITY_ACTIVE ? 1 : Math.min(window.devicePixelRatio || 1, px));
  applyRendererSize();
  if (UNITY_ACTIVE) setUnityRenderScale(UNITY_SCALE[q] ?? 1);
  renderer.shadowMap.enabled = q !== 'low';
  renderer.shadowMap.needsUpdate = true;
  const size = q === 'high' ? 4096 : q === 'medium' ? 2048 : 512;
  sunLight.shadow.mapSize.set(size, size);
  shadowExtent = q === 'high' ? 520 : q === 'medium' ? 380 : 300;
  const sc = sunLight.shadow.camera;
  sc.left = -shadowExtent; sc.right = shadowExtent;
  sc.top = shadowExtent; sc.bottom = -shadowExtent;
  sc.updateProjectionMatrix();
  if (sunLight.shadow.map) { sunLight.shadow.map.dispose(); sunLight.shadow.map = null; }
  console.log('[画质]', q, 'shadow', size, 'pixelRatio', px);
}
(function initQuality() {
  const qs = $('quality-select');
  const saved = localStorage.getItem('dt.quality');
  if (saved && ['medium', 'low'].includes(saved)) {
    QUALITY.mode = saved; QUALITY.done = true; if (qs) qs.value = saved; applyQuality(saved);
  } else {
    // 默认高画质（历史遗留的 auto/旧值也一律回落到高画质）
    if (qs) qs.value = 'high';
    QUALITY.mode = 'high'; QUALITY.done = true; applyQuality('high');
  }
  syncQualitySeg();
  if (qs) qs.onchange = () => {
    const v = qs.value;
    localStorage.setItem('dt.quality', v);
    QUALITY.mode = v; QUALITY.done = true;
    if (v === 'auto') {
      QUALITY.done = false; QUALITY.started = false; QUALITY.frames = 0;
      applyQuality('high');
    } else {
      applyQuality(v);
    }
  };
})();

// ---------- 3D 环境：水系 / 上塘高架 / 公园树木 / 地标 ----------
let waterTex = null;
let waterNormal = null;

function waterBankGeometry(ring, topY, bottomY, width) {
  const n = ring.length;
  if (n < 3) return null;
  let cx = 0, cz = 0;
  for (const p of ring) { cx += p[0]; cz += p[1]; }
  cx /= n; cz /= n;
  const pos = [], idx = [];
  const addQuad = (ax, az, bx, bz, cx1, cz1, dx, dz, y0, y1) => {
    const base = pos.length / 3;
    pos.push(ax, y0, az, bx, y0, bz, cx1, y1, cz1, dx, y1, dz);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < 0.2) continue;
    let nx = dz / len, nz = -dx / len;
    const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
    if ((mx - cx) * nx + (mz - cz) * nz < 0) { nx = -nx; nz = -nz; }
    // 河岸立面
    addQuad(a[0], a[1], b[0], b[1], b[0], b[1], a[0], a[1], bottomY, topY);
    // 压顶石带（向陆侧外扩）
    addQuad(a[0], a[1], b[0], b[1], b[0] + nx * width, b[1] + nz * width,
      a[0] + nx * width, a[1] + nz * width, topY, topY);
  }
  if (!idx.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function contextRingGeometry(ring, uvScale) {
  const contour = ring.map((p) => new THREE.Vector2(p[0], p[1]));
  const faces = THREE.ShapeUtils.triangulateShape(contour, []);
  if (!faces.length) return null;
  const pos = new Float32Array(contour.length * 3);
  const uv = new Float32Array(contour.length * 2);
  const nrm = new Float32Array(contour.length * 3);
  contour.forEach((p, i) => {
    pos[i * 3] = p.x; pos[i * 3 + 1] = 0; pos[i * 3 + 2] = p.y;
    uv[i * 2] = p.x / uvScale; uv[i * 2 + 1] = p.y / uvScale;
    nrm[i * 3 + 1] = 1;
  });
  const idx = [];
  for (const f of faces) idx.push(f[0], f[1], f[2]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setIndex(idx);
  return g;
}

function buildContext() {
  greenGroup.position.y = 0.06;
  // 水面：贴图缓慢流动，颜色与天空/雾一致，不抢主体
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const cg = c.getContext('2d');
  cg.fillStyle = '#6fa6b8'; cg.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 26; i++) {
    cg.strokeStyle = `rgba(232,246,251,${0.06 + Math.random() * 0.10})`;
    cg.lineWidth = 1 + Math.random() * 1.2;
    cg.beginPath();
    const y = Math.random() * 128;
    for (let x = 0; x <= 128; x += 8) cg.lineTo(x, y + Math.sin(x * 0.11 + i) * 2.5);
    cg.stroke();
  }
  waterTex = new THREE.CanvasTexture(c);
  waterTex.wrapS = waterTex.wrapT = THREE.RepeatWrapping;
  waterTex.colorSpace = THREE.SRGBColorSpace;
  waterTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  // 程序化法线贴图：给水面增加细碎高光，不再是一块静态蓝布
  const nc = document.createElement('canvas');
  nc.width = nc.height = 128;
  const ng = nc.getContext('2d');
  const nimg = ng.createImageData(128, 128);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      const nx = Math.sin(x * 0.21 + y * 0.04) * 0.6 + Math.sin(x * 0.07 - y * 0.15) * 0.4;
      const ny = Math.cos(y * 0.17 + x * 0.03) * 0.6 + Math.cos(y * 0.08 + x * 0.11) * 0.4;
      const o = (y * 128 + x) * 4;
      nimg.data[o] = 128 + nx * 34;
      nimg.data[o + 1] = 128 + ny * 34;
      nimg.data[o + 2] = 255;
      nimg.data[o + 3] = 255;
    }
  }
  ng.putImageData(nimg, 0, 0);
  waterNormal = new THREE.CanvasTexture(nc);
  waterNormal.wrapS = waterNormal.wrapT = THREE.RepeatWrapping;
  waterNormal.colorSpace = THREE.NoColorSpace;
  waterNormal.repeat.set(1.6, 1.6);
  waterNormal.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const waterMat = new THREE.MeshStandardMaterial({
    map: waterTex, normalMap: waterNormal,
    color: 0x7fc4d4, roughness: 0.42, metalness: 0.0,
    emissive: 0x1c4652, emissiveIntensity: 0.55,
    envMapIntensity: 0.22, transparent: true, opacity: 0.97,
    normalScale: new THREE.Vector2(0.12, 0.12), side: THREE.DoubleSide,
  });
  const bankMat = new THREE.MeshStandardMaterial({ color: 0x9a9b93, roughness: 0.94, metalness: 0.01, side: THREE.DoubleSide });
  for (const w of CONTEXT.water) {
    const g = contextRingGeometry(w.ring, 70);
    if (!g) continue;
    const m = new THREE.Mesh(g, waterMat);
    m.position.y = 0.18;
    m.receiveShadow = true;
    waterGroup.add(m);
    const bank = waterBankGeometry(w.ring, 0.58, 0.16, 0.45);
    if (bank) {
      const bm = new THREE.Mesh(bank, bankMat);
      bm.castShadow = bm.receiveShadow = true;
      waterGroup.add(bm);
    }
  }

  // 绿地：草地细纹 + 逐块色差 + 公园步道 + 运动场
  const gc = document.createElement('canvas');
  gc.width = gc.height = 256;
  const gctx = gc.getContext('2d');
  gctx.fillStyle = '#536b46'; gctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 1500; i++) {
    const x = Math.random() * 256, y = Math.random() * 256;
    gctx.fillStyle = Math.random() < 0.5
      ? `rgba(34,52,30,${0.05 + Math.random() * 0.10})`
      : `rgba(126,150,98,${0.04 + Math.random() * 0.08})`;
    gctx.fillRect(x, y, 1 + Math.random() * 1.6, 1 + Math.random() * 1.4);
  }
  const grassTex = new THREE.CanvasTexture(gc);
  grassTex.wrapS = grassTex.wrapT = THREE.RepeatWrapping;
  grassTex.colorSpace = THREE.SRGBColorSpace;
  grassTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const grassMat = new THREE.MeshStandardMaterial({ map: grassTex, color: 0xffffff, roughness: 0.98, envMapIntensity: 0.10 });
  CONTEXT.green.forEach((gr, i) => {
    const g = contextRingGeometry(gr.ring, 34);
    if (!g) return;
    const mat = grassMat.clone();
    mat.color.setHSL(0.25, 0.10, 0.80 + (i % 4) * 0.025);
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    greenGroup.add(m);
  });

  if (CONTEXT.footpaths && CONTEXT.footpaths.length) {
    const pos = [], idx = [];
    for (const part of CONTEXT.footpaths) {
      for (let i = 1; i < part.length; i++) {
        const a = part[i - 1], b = part[i];
        const dx = b[0] - a[0], dz = b[1] - a[1];
        const len = Math.hypot(dx, dz);
        if (len < 0.4) continue;
        const nx = -dz / len, nz = dx / len, half = 0.82, y = 0.035;
        const base = pos.length / 3;
        pos.push(a[0] + nx * half, y, a[1] + nz * half,
          a[0] - nx * half, y, a[1] - nz * half,
          b[0] + nx * half, y, b[1] + nz * half,
          b[0] - nx * half, y, b[1] - nz * half);
        idx.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
      }
    }
    if (idx.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
        color: 0x8c8577, roughness: 0.98, metalness: 0, side: THREE.DoubleSide, envMapIntensity: 0.06,
      }));
      m.receiveShadow = false;
      greenGroup.add(m);
    }
  }

  if (CONTEXT.sports && CONTEXT.sports.length) {
    const fieldMat = new THREE.MeshStandardMaterial({ color: 0x547a52, roughness: 0.95, envMapIntensity: 0.10 });
    const lineMat = new THREE.LineBasicMaterial({ color: 0xe9efe4, transparent: true, opacity: 0.52 });
    for (const s of CONTEXT.sports) {
      const g = contextRingGeometry(s.ring, 40);
      if (!g) continue;
      const m = new THREE.Mesh(g, fieldMat);
      m.position.y = 0.012;
      m.receiveShadow = true;
      greenGroup.add(m);
      const pts = s.ring.map((p) => new THREE.Vector3(p[0], 0.045, p[1]));
      if (pts.length > 2) {
        pts.push(pts[0].clone());
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat);
        greenGroup.add(line);
      }
    }
  }

  // 公交场站：沥青地面、停车线、两辆低模公交
  if (CONTEXT.busDepots && CONTEXT.busDepots.length) {
    const asphaltMat = new THREE.MeshStandardMaterial({
      color: 0x6a7074, emissive: 0x25292b, emissiveIntensity: 0.8,
      roughness: 0.94, metalness: 0.01, side: THREE.DoubleSide,
    });
    const bayLineMat = new THREE.LineBasicMaterial({ color: 0xe4e8e5, transparent: true, opacity: 0.38 });
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xe7edef, roughness: 0.62, metalness: 0.03 });
    const greenMat = new THREE.MeshStandardMaterial({ color: 0x2f8a64, roughness: 0.64, metalness: 0.03 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x1b3038, roughness: 0.28, metalness: 0.25 });
    const wheelMat = new THREE.MeshStandardMaterial({ color: 0x15191b, roughness: 0.9 });
    const wheelGeo = new THREE.CylinderGeometry(0.52, 0.52, 0.34, 12);
    wheelGeo.rotateZ(Math.PI / 2);
    const makeBus = () => {
      const bus = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(9.8, 2.4, 2.5), bodyMat);
      body.position.y = 1.45; body.castShadow = true;
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(9.7, 0.38, 2.53), greenMat);
      stripe.position.y = 1.05;
      const windows = new THREE.Mesh(new THREE.BoxGeometry(8.7, 0.78, 2.53), glassMat);
      windows.position.y = 2.06;
      const roof = new THREE.Mesh(new THREE.BoxGeometry(8.5, 0.16, 2.25), bodyMat);
      roof.position.y = 2.72;
      const front = new THREE.Mesh(new THREE.BoxGeometry(0.10, 1.15, 2.28), glassMat);
      front.position.set(4.92, 1.85, 0);
      bus.add(body, stripe, windows, roof, front);
      for (const x of [-3.2, 3.2]) for (const z of [-1.26, 1.26]) {
        const wheel = new THREE.Mesh(wheelGeo, wheelMat);
        wheel.position.set(x, 0.56, z); bus.add(wheel);
      }
      return bus;
    };
    for (const d of CONTEXT.busDepots) {
      const g = contextRingGeometry(d.ring, 22);
      if (g) {
        const ground = new THREE.Mesh(g, asphaltMat);
        ground.position.y = 0.075; ground.receiveShadow = false;
        transitGroup.add(ground);
        const pts = d.ring.map((p) => new THREE.Vector3(p[0], 0.09, p[1]));
        pts.push(pts[0].clone());
        transitGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), bayLineMat));
      }
      let cx = 0, cz = 0;
      for (const p of d.ring) { cx += p[0]; cz += p[1]; }
      cx /= d.ring.length; cz /= d.ring.length;
      let best = { len: 0, ang: 0 };
      for (let i = 0; i < d.ring.length; i++) {
        const a = d.ring[i], b = d.ring[(i + 1) % d.ring.length];
        const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
        if (len > best.len) best = { len, ang: Math.atan2(-dz, dx) };
      }
      const dx = Math.cos(best.ang), dz = -Math.sin(best.ang);
      const nx = -dz, nz = dx;
      const bayPts = [];
      for (const off of [-7, -2.4, 2.4, 7]) {
        bayPts.push(
          new THREE.Vector3(cx - dx * 17 + nx * off, 0.09, cz - dz * 17 + nz * off),
          new THREE.Vector3(cx + dx * 17 + nx * off, 0.09, cz + dz * 17 + nz * off),
        );
      }
      transitGroup.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(bayPts), bayLineMat));
      for (const off of [-10.5, 10.5]) {
        const bus = makeBus();
        bus.position.set(cx + dx * off, 0.075, cz + dz * off);
        bus.rotation.y = best.ang;
        transitGroup.add(bus);
      }
    }
  }

  // 上塘高架：桥面 + 护栏 + 桥墩（无高度字段，按 11.5m 桥面/24m 宽近似）
  const deckMat = new THREE.MeshStandardMaterial({ color: 0x70757a, roughness: 0.92 });
  const concreteMat = new THREE.MeshStandardMaterial({ color: 0xd0d3d5, roughness: 0.95 });
  const railMat = new THREE.MeshStandardMaterial({ color: 0xe3e6e8, roughness: 0.9 });
  const DECK_Y = 11.5, DECK_T = 1.4, W = 24;
  const deckGeos = [], railGeos = [], pierGeos = [];
  const one = new THREE.Vector3(1, 1, 1), p3 = new THREE.Vector3(), q3 = new THREE.Quaternion(), m4 = new THREE.Matrix4(), upY = new THREE.Vector3(0, 1, 0);
  const addBox = (arr, w, h, d, x, y, z, ang) => {
    const geo = new THREE.BoxGeometry(w, h, d);
    q3.setFromAxisAngle(upY, ang);
    p3.set(x, y, z);
    m4.compose(p3, q3, one);
    geo.applyMatrix4(m4);
    arr.push(geo);
  };
  for (const v of CONTEXT.viaduct) {
    for (const part of v.parts) {
      for (let i = 1; i < part.length; i++) {
        const a = part[i - 1], b = part[i];
        const dx = b[0] - a[0], dz = b[1] - a[1];
        const len = Math.hypot(dx, dz);
        if (len < 0.4) continue;
        const ang = Math.atan2(dx, dz);
        const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
        addBox(deckGeos, W, DECK_T, len + 0.35, mx, DECK_Y - DECK_T / 2, mz, ang);
        const nx = Math.cos(ang), nz = -Math.sin(ang);
        for (const side of [-1, 1]) {
          addBox(railGeos, 0.35, 0.9, len + 0.35,
            mx + nx * side * (W / 2 - 0.25), DECK_Y + 0.45, mz + nz * side * (W / 2 - 0.25), ang);
        }
      }
      let acc = 0, target = 0;
      for (let i = 1; i < part.length; i++) {
        const a = part[i - 1], b = part[i];
        const dx = b[0] - a[0], dz = b[1] - a[1];
        const len = Math.hypot(dx, dz);
        if (len < 0.4) continue;
        while (target <= acc + len) {
          const t = (target - acc) / len;
          const x = a[0] + dx * t, z = a[1] + dz * t;
          addBox(pierGeos, 1.8, DECK_Y - DECK_T, 1.8, x, (DECK_Y - DECK_T) / 2, z, 0);
          addBox(pierGeos, 6, 0.8, 2.4, x, DECK_Y - DECK_T - 0.4, z, Math.atan2(dx, dz));
          target += 30;
        }
        acc += len;
      }
    }
  }
  const addMerged = (geos, mat) => {
    if (!geos.length) return;
    const g = mergeGeometries(geos, false);
    if (!g) return;
    const m = new THREE.Mesh(g, mat);
    m.castShadow = m.receiveShadow = true;
    viaductGroup.add(m);
  };
  addMerged(deckGeos, deckMat);
  addMerged(railGeos, railMat);
  addMerged(pierGeos, concreteMat);

  // 桥：4 座，低模桥面 + 栏杆
  const bridgeDeckMat = new THREE.MeshStandardMaterial({ color: 0x8b9096, roughness: 0.94 });
  const bridgeRailMat = new THREE.MeshStandardMaterial({ color: 0xc4c9ce, roughness: 0.9 });
  const bDeck = [], bRail = [];
  for (const b of CONTEXT.bridges) {
    for (const part of b.parts) {
      for (let i = 1; i < part.length; i++) {
        const a = part[i - 1], c = part[i];
        const dx = c[0] - a[0], dz = c[1] - a[1];
        const len = Math.hypot(dx, dz);
        if (len < 0.5) continue;
        const ang = Math.atan2(dx, dz);
        const mx = (a[0] + c[0]) / 2, mz = (a[1] + c[1]) / 2;
        addBox(bDeck, 4.6, 0.35, len + 0.2, mx, 2.4, mz, ang);
        const nx = Math.cos(ang), nz = -Math.sin(ang);
        for (const side of [-1, 1]) {
          addBox(bRail, 0.2, 0.9, len + 0.2, mx + nx * side * 2.2, 2.95, mz + nz * side * 2.2, ang);
        }
      }
    }
  }
  const mergeTo = (group, geos, mat) => {
    if (!geos.length) return;
    const g = mergeGeometries(geos, false);
    if (!g) return;
    const m = new THREE.Mesh(g, mat);
    m.castShadow = m.receiveShadow = true;
    group.add(m);
  };
  mergeTo(bridgeGroup, bDeck, bridgeDeckMat);
  mergeTo(bridgeGroup, bRail, bridgeRailMat);

  // 地面路网：按数据宽度（米）分主干/街巷，沥青+车道线+路缘石+人行道
  const makeAsphalt = (kind) => {
    const w = 128, h = 512;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = kind === 'arterial' ? '#363b3e' : kind === 'street' ? '#3f4447' : '#494d4f';
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 900; i++) {
      g.fillStyle = `rgba(255,255,255,${0.012 + Math.random() * 0.03})`;
      g.fillRect(Math.random() * w, Math.random() * h, 1, 1);
    }
    for (let i = 0; i < 40; i++) {
      g.fillStyle = `rgba(20,22,24,${0.02 + Math.random() * 0.04})`;
      g.fillRect(Math.random() * w, Math.random() * h, 2 + Math.random() * 6, 1);
    }
    if (kind !== 'lane') {
      g.fillStyle = 'rgba(225,226,220,0.82)';
      g.fillRect(4, 0, 2, h);
      g.fillRect(w - 7, 0, 2, h);
    }
    if (kind === 'arterial') {
      g.fillStyle = '#c5a04a';
      g.fillRect(w / 2 - 5, 0, 2, h);
      g.fillRect(w / 2 + 3, 0, 2, h);
      g.fillStyle = 'rgba(228,231,228,0.82)';
      for (let y = 0; y < h; y += 72) {
        g.fillRect(w / 4 - 1, y, 2, 38);
        g.fillRect(w * 3 / 4 - 1, y, 2, 38);
      }
    } else if (kind === 'street') {
      g.fillStyle = 'rgba(214,186,110,0.85)';
      for (let y = 0; y < h; y += 72) g.fillRect(w / 2 - 1, y, 2, 34);
    }
    const t = canvasTexture(c, true);
    return t;
  };
  const makeSidewalkTex = () => {
    const w = 64, h = 128;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = '#9aa0a3'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 260; i++) {
      g.fillStyle = `rgba(255,255,255,${0.02 + Math.random() * 0.04})`;
      g.fillRect(Math.random() * w, Math.random() * h, 1, 1);
    }
    g.strokeStyle = 'rgba(92,98,101,0.20)';
    g.lineWidth = 1;
    for (let y = 0; y <= h; y += 16) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    for (let x = 0; x <= w; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
    g.fillStyle = 'rgba(255,255,255,0.10)';
    g.fillRect(0, 0, w, 3);
    return canvasTexture(c, true);
  };
  const roadMats = {
    arterial: new THREE.MeshStandardMaterial({ map: makeAsphalt('arterial'), roughness: 0.88, metalness: 0.02, side: THREE.DoubleSide, envMapIntensity: 0.28 }),
    street: new THREE.MeshStandardMaterial({ map: makeAsphalt('street'), roughness: 0.9, metalness: 0.02, side: THREE.DoubleSide, envMapIntensity: 0.24 }),
    lane: new THREE.MeshStandardMaterial({ map: makeAsphalt('lane'), roughness: 0.92, metalness: 0.01, side: THREE.DoubleSide, envMapIntensity: 0.2 }),
  };
  const walkMat = new THREE.MeshStandardMaterial({ map: makeSidewalkTex(), roughness: 0.94, metalness: 0, side: THREE.DoubleSide, envMapIntensity: 0.2 });
  const curbMat = new THREE.MeshStandardMaterial({ color: 0xaeb3b5, roughness: 0.9, metalness: 0, side: THREE.DoubleSide, envMapIntensity: 0.12 });
  const roadR = { arterial: { pos: [], uv: [], idx: [] }, street: { pos: [], uv: [], idx: [] }, lane: { pos: [], uv: [], idx: [] } };
  const walkR = { pos: [], uv: [], idx: [] }, curbR = { pos: [], idx: [] };
  const addRoadQuad = (dst, ax, az, bx, bz, nx, nz, half, y, vLen) => {
    const base = dst.pos.length / 3;
    dst.pos.push(
      ax + nx * half, y, az + nz * half,
      ax - nx * half, y, az - nz * half,
      bx + nx * half, y, bz + nz * half,
      bx - nx * half, y, bz - nz * half,
    );
    dst.uv.push(0, 0, 1, 0, 0, vLen, 1, vLen);
    dst.idx.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
  };
  const addWalkQuad = (ax, az, bx, bz, nx, nz, inner, outer, vLen) => {
    const base = walkR.pos.length / 3;
    walkR.pos.push(
      ax + nx * inner, 0.155, az + nz * inner,
      ax + nx * outer, 0.155, az + nz * outer,
      bx + nx * inner, 0.155, bz + nz * inner,
      bx + nx * outer, 0.155, bz + nz * outer,
    );
    walkR.uv.push(0, 0, 1, 0, 0, vLen, 1, vLen);
    walkR.idx.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
  };
  const addCurbQuad = (ax, az, bx, bz, nx, nz, off) => {
    const base = curbR.pos.length / 3;
    curbR.pos.push(
      ax + nx * off, 0.155, az + nz * off,
      bx + nx * off, 0.155, bz + nz * off,
      bx + nx * off, 0.0, bz + nz * off,
      ax + nx * off, 0.0, az + nz * off,
    );
    curbR.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const sidewalkWidth = (w) => w >= 10 ? 3.2 : w >= 4.5 ? 1.9 : 0.7;
  for (const road of CONTEXT.roads) {
    const wM = road.w || 5.5;
    const kind = wM >= 10 ? 'arterial' : wM >= 4 ? 'street' : 'lane';
    const half = wM / 2;
    const sw = sidewalkWidth(wM);
    const y = kind === 'arterial' ? 0.132 : kind === 'street' ? 0.126 : 0.12;
    const dst = roadR[kind];
    for (const part of road.parts) {
      for (let i = 1; i < part.length; i++) {
        const a = part[i - 1], b = part[i];
        const dx = b[0] - a[0], dz = b[1] - a[1];
        const len = Math.hypot(dx, dz);
        if (len < 0.8) continue;
        const nx = -dz / len, nz = dx / len;
        addRoadQuad(dst, a[0], a[1], b[0], b[1], nx, nz, half, y, len / 8);
        for (const side of [-1, 1]) {
          const sx = nx * side, sz = nz * side;
          addWalkQuad(a[0], a[1], b[0], b[1], sx, sz, half + 0.06, half + sw, len / 3);
          addCurbQuad(a[0], a[1], b[0], b[1], sx, sz, half + 0.035);
        }
      }
    }
  }
  const makeRoadMesh = (r, mat, withUv) => {
    if (!r.pos.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(r.pos, 3));
    if (withUv) {
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(r.uv, 2));
      geo.setIndex(r.idx);
      geo.computeVertexNormals();
    } else {
      geo.setIndex(r.idx);
      geo.computeVertexNormals();
    }
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    roadGroup.add(mesh);
  };
  makeRoadMesh(roadR.arterial, roadMats.arterial, true);
  makeRoadMesh(roadR.street, roadMats.street, true);
  makeRoadMesh(roadR.lane, roadMats.lane, true);
  makeRoadMesh(walkR, walkMat, true);
  makeRoadMesh(curbR, curbMat, false);

  // 近处主路路灯：灯杆 + 灯头 + 夜间光点，增强智慧城市夜景层次
  {
    const lamps = [];
    const CAMPUS_RECT = { x0: -175, x1: 160, z0: -130, z1: 110 };
    let flip = 0;
    for (const road of CONTEXT.roads) {
      const wM = road.w || 5.5;
      if (wM < 4) continue;
      const sw = sidewalkWidth(wM);
      const off = wM / 2 + sw + 0.75;
      for (const part of road.parts) {
        for (let i = 1; i < part.length; i++) {
          const a = part[i - 1], b = part[i];
          const dx = b[0] - a[0], dz = b[1] - a[1];
          const len = Math.hypot(dx, dz);
          if (len < 12) continue;
          const nx = -dz / len, nz = dx / len;
          for (let t = 10; t < len; t += 38) {
            const x0 = a[0] + (dx * t) / len, z0 = a[1] + (dz * t) / len;
            if (Math.hypot(x0, z0) > 850) continue;
            if (x0 > CAMPUS_RECT.x0 && x0 < CAMPUS_RECT.x1 && z0 > CAMPUS_RECT.z0 && z0 < CAMPUS_RECT.z1) continue;
            const side = flip++ % 2 ? 1 : -1;
            lamps.push([x0 + nx * off * side, z0 + nz * off * side, Math.atan2(dx, dz), side]);
            if (lamps.length >= 260) break;
          }
          if (lamps.length >= 260) break;
        }
        if (lamps.length >= 260) break;
      }
      if (lamps.length >= 260) break;
    }
    if (lamps.length) {
      const poleGeo = new THREE.CylinderGeometry(0.09, 0.13, 8, 5);
      poleGeo.translate(0, 4, 0);
      const headGeo = new THREE.BoxGeometry(0.72, 0.16, 0.34);
      const poleMat = new THREE.MeshStandardMaterial({ color: 0x3c4348, roughness: 0.55, metalness: 0.6, envMapIntensity: 0.5 });
      lampMat = new THREE.MeshStandardMaterial({ color: 0xfff1d2, emissive: 0xffb45a, emissiveIntensity: 0.06, roughness: 0.35, metalness: 0.1, toneMapped: false });
      const poles = new THREE.InstancedMesh(poleGeo, poleMat, lamps.length);
      const heads = new THREE.InstancedMesh(headGeo, lampMat, lamps.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3(1, 1, 1);
      const up = new THREE.Vector3(0, 1, 0);
      lamps.forEach(([x, z, ang, side], i) => {
        v.set(x, 0, z); q.identity();
        m4.compose(v, q, sc); poles.setMatrixAt(i, m4);
        v.set(x, 8.02, z); q.setFromAxisAngle(up, ang);
        m4.compose(v, q, sc); heads.setMatrixAt(i, m4);
      });
      poles.instanceMatrix.needsUpdate = true;
      heads.instanceMatrix.needsUpdate = true;
      poles.frustumCulled = heads.frustumCulled = false;
      poles.castShadow = heads.castShadow = false;
      roadGroup.add(poles, heads);
      const glowGeo = new THREE.BufferGeometry();
      const gp = new Float32Array(lamps.length * 3);
      lamps.forEach(([x, z], i) => { gp[i * 3] = x; gp[i * 3 + 1] = 7.9; gp[i * 3 + 2] = z; });
      glowGeo.setAttribute('position', new THREE.BufferAttribute(gp, 3));
      lampGlowMat = new THREE.PointsMaterial({
        color: 0xffc478, map: makeGlowTexture(64), size: 5.5, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true, toneMapped: false,
      });
      const glow = new THREE.Points(glowGeo, lampGlowMat);
      glow.frustumCulled = false;
      roadGroup.add(glow);
    }
  }

  // 路名 / POI：单独一组，按距离 LOD
  for (const l of [...CONTEXT.roadLabels, ...CONTEXT.poiLabels]) {
    const isRoad = l.kind === 'road';
    const sp = makeLabel(
      l.text,
      isRoad ? 'rgba(5,14,24,0.56)' : 'rgba(6,16,28,0.64)',
      isRoad ? '#a9c9dc' : '#d0e2ee',
      isRoad ? 0.43 : 0.56,
    );
    sp.position.set(l.x, isRoad ? 4.2 : 18, l.z);
    sp.userData.kind = l.kind;
    sp.material.depthTest = true;
    sp.material.depthWrite = false;
    poiLabelGroup.add(sp);
  }

  // 功能区/社区名：补足住宅区、学校、医院等面数据，避免只有零散 POI
  const labelTexts = new Set([...CONTEXT.roadLabels, ...CONTEXT.poiLabels].map((l) => l.text));
  const zoneStyle = {
    residential: ['rgba(5,14,24,0.54)', '#b9d2e2', 0.40, 13],
    school: ['rgba(22,16,5,0.58)', '#e9d39b', 0.46, 15],
    hospital: ['rgba(4,18,12,0.58)', '#a9d6bf', 0.46, 15],
    commercial: ['rgba(22,11,7,0.58)', '#e0b8a2', 0.44, 14],
  };
  for (const z of CONTEXT.zones || []) {
    const st = zoneStyle[z.cls];
    if (!st || !z.name || labelTexts.has(z.name)) continue;
    const [bg, fg, scale, y] = st;
    let cx = 0, cz = 0;
    for (const p of z.ring) { cx += p[0]; cz += p[1]; }
    cx /= z.ring.length; cz /= z.ring.length;
    const sp = makeLabel(z.name, bg, fg, scale);
    sp.position.set(cx, y, cz);
    sp.userData.kind = 'poi';
    sp.material.depthTest = true;
    sp.material.depthWrite = false;
    poiLabelGroup.add(sp);
    labelTexts.add(z.name);
  }

  // 地标
  for (const l of CONTEXT.labels) {
    const sp = makeLabel(
      l.text,
      'rgba(5,14,24,0.58)',
      '#b6d5e5',
      l.kind === 'viaduct' ? 0.54 : 0.66,
    );
    sp.position.set(l.x, l.kind === 'viaduct' ? 22 : l.kind === 'water' ? 15 : 19, l.z);
    sp.userData.kind = l.kind;
    sp.material.depthTest = true;
    sp.material.depthWrite = false;
    contextLabelGroup.add(sp);
  }

  const toggles = [
    ['tg-water', waterGroup],
    ['tg-road', roadGroup],
    ['tg-viaduct', viaductGroup],
    ['tg-green', greenGroup],
    ['tg-bridge', bridgeGroup],
    ['tg-landmark', contextLabelGroup],
    ['tg-poi', poiLabelGroup],
  ];
  for (const [id, g] of toggles) {
    const el = $(id);
    if (!el) continue;
    g.visible = el.checked;
    el.onchange = () => { g.visible = el.checked; };
  }
  console.log('[环境] 水系', CONTEXT.water.length, '公园/绿地', CONTEXT.green.length, '高架段', CONTEXT.viaduct.reduce((s, v) => s + v.parts.length, 0),
    '步道', (CONTEXT.footpaths || []).length, '运动场', (CONTEXT.sports || []).length,
    '公交场站', (CONTEXT.busDepots || []).length, '桥', CONTEXT.bridges.length,
    '地标', CONTEXT.labels.length, '路名', CONTEXT.roadLabels.length, 'POI', CONTEXT.poiLabels.length);
}
buildContext();

// ---------- 透视会话资源回收 ----------
// 每次进入透视都会新建壳体边线、楼板、轨迹、信标与聚焦舞台，退出时必须 dispose，
// 否则反复进入会持续占用显存。克隆壳体与缓存模型共享几何/贴图，全局 holoMat 也在复用，这些不能释放。
function demoSharedResources(srcName) {
  const geometries = new Set();
  realBuildings.get(srcName)?.traverse((o) => { if (o.geometry) geometries.add(o.geometry); });
  const textures = new Set([beaconGlowTex]);
  for (const gltf of gltfCache.values()) {
    gltf.scene.traverse((o) => {
      const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of mats) for (const k in m) { const v = m[k]; if (v && v.isTexture) textures.add(v); }
    });
  }
  return { geometries, materials: new Set([holoMat]), textures };
}
function disposeDemoSubtree(root, srcName) {
  if (!root) return;
  const shared = demoSharedResources(srcName);
  root.traverse((o) => {
    if (o.geometry && !shared.geometries.has(o.geometry)) o.geometry.dispose();
    const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
    for (const m of mats) {
      if (shared.materials.has(m)) continue;
      for (const k in m) { const v = m[k]; if (v && v.isTexture && !shared.textures.has(v)) v.dispose(); }
      m.dispose();
    }
  });
}

// 取景距离：用真实相机位姿投影包围盒 8 个角，二分求「刚好全部落在画面内」的距离。
// 只按高度/进深估算会把靠近相机的一侧裁掉（透视里近角投影更大）。
function fitFocusDistance(box, camera, cameraPosFor, target, margin = 1.08) {
  const probe = camera.clone();
  const corners = [];
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) corners.push(new THREE.Vector3(x, y, z));
  const tmp = new THREE.Vector3();
  const fits = (d) => {
    probe.position.copy(cameraPosFor(d));
    probe.lookAt(target);
    probe.updateMatrixWorld(true);
    probe.updateProjectionMatrix();
    for (const c of corners) {
      tmp.copy(c).applyMatrix4(probe.matrixWorldInverse);
      if (tmp.z > -0.5) return false; // 角点在相机后方/贴脸
      tmp.copy(c).project(probe);
      if (Math.abs(tmp.x) > 1 || Math.abs(tmp.y) > 1) return false;
    }
    return true;
  };
  let lo = 1, hi = 4000;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) hi = mid; else lo = mid;
  }
  return hi * margin;
}

// ---------- 楼层套件：层高 / CAD↔场景配准 / 楼板 ----------
// 标定表（实测 CAD 平面 bbox 与 GLB 该高度截面 bbox 的比值，逐层稳定）：
//  - 2号楼：x 向 1.06、进深 1.20（模型比图纸多出北侧外廊），CAD 轴即场景轴
//  - 6号楼：图纸与模型差 90°（CAD x ↔ 场景 z），约 1.09 等比
// flipU/flipV 决定 CAD 坐标轴正方向，墙体接入后再按现场目视校正。
// 6 号楼 flipV=+1 按现场校对：1F 出口在西北角朝 8 号楼、室外走廊由此向西；flipV=-1 会把出口镜像到西侧朝 5 号楼。
// 尺度固定 1（CAD 单位即米），只标轴向与翻转；进入透视时 calibrateBuilding 会复核 swap
const FLOOR_FIT = {
  '2号楼': { swap: false, sx: 1, sz: 1, flipU: 1, flipV: -1 },
  '6号楼': { swap: true, sx: 1, sz: 1, flipU: 1, flipV: 1 },
};
const floorInfoCache = new Map();
const buildingVertexCache = new Map();
const cadPlanCache = new Map();   // 楼层 CAD 平面（promise 缓存）
const cadResCache = new Map();    // /twin-resource 原始线段，按 resourceId 复用
const cadPlanSync = new Map(); // 解析完成的平面，供实时落位同步取用

// 楼栋全部顶点（world 坐标，扁平 Float32Array），供按高度带取截面
function buildingVertices(node) {
  const cached = buildingVertexCache.get(node.uuid);
  if (cached) return cached;
  node.updateWorldMatrix(true, true);
  const meshes = [];
  let total = 0;
  node.traverse((o) => {
    if (o.isMesh && o.geometry?.attributes?.position) { meshes.push(o); total += o.geometry.attributes.position.count; }
  });
  const buf = new Float32Array(total * 3);
  const v = new THREE.Vector3();
  let k = 0;
  for (const o of meshes) {
    const pos = o.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      buf[k++] = v.x; buf[k++] = v.y; buf[k++] = v.z;
    }
  }
  buildingVertexCache.set(node.uuid, buf);
  return buf;
}

// 楼栋层高信息：层高 = 楼高 / 地上层数（1F 板贴 baseY，顶层板贴屋面）
function floorInfoFor(name) {
  const cached = floorInfoCache.get(name);
  if (cached) return cached;
  const node = realBuildings.get(name);
  if (!node) return null;
  const floors = [...liveState.floors.values()]
    .filter((f) => f.buildingName === name && f.floorNumber >= 1)
    .map((f) => f.floorNumber)
    .sort((a, b) => a - b);
  if (!floors.length) return null; // 中控目录未就绪，先不缓存
  const box = new THREE.Box3().setFromObject(node);
  const q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
  node.matrixWorld.decompose(p, q, s);
  const rotY = new THREE.Euler().setFromQuaternion(q, 'YXZ').y;
  const info = {
    name, node, baseY: box.min.y, topY: box.max.y, rotY,
    h: (box.max.y - box.min.y) / floors.length, // 兜底值，稍后用顶板高度修正
    floors,
  };
  const fit = fitFloorStack(node, info);
  info.h = fit.period;
  info.topSlabY = fit.topSlab;
  // 关键：配准旋转之后，楼体在场景里未必与坐标轴平行（实测 2号楼 -0.75°、6号楼 -4.5°）。
  // 楼层矩形必须按楼体自身朝向画，否则会相对楼歪一个角度。
  info.frameAngle = footprintAngle(node, rotY);
  floorInfoCache.set(name, info);
  return info;
}

// 楼层堆叠拟合：模型没有楼层语义，但屋面是面积最大的水平板——用它当顶层楼板，
// 层距 = (顶层楼板 - 基底) / (层数 - 1)。这样顶层楼板一定压在模型的大板上，不会悬在机房里。
function fitFloorStack(node, info) {
  const N = info.floors.length;
  const BIN = 0.1;
  const n = Math.ceil((info.topY - info.baseY) / BIN) + 2;
  const area = new Float64Array(n);
  const pA = new THREE.Vector3(), pB = new THREE.Vector3(), pC = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), nrm = new THREE.Vector3();
  node.updateWorldMatrix(true, true);
  node.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const pos = o.geometry.attributes.position;
    const idx = o.geometry.index;
    const cnt = idx ? idx.count : pos.count;
    for (let i = 0; i + 2 < cnt; i += 3) {
      const a = idx ? idx.getX(i) : i, b = idx ? idx.getX(i + 1) : i + 1, c = idx ? idx.getX(i + 2) : i + 2;
      pA.fromBufferAttribute(pos, a).applyMatrix4(o.matrixWorld);
      pB.fromBufferAttribute(pos, b).applyMatrix4(o.matrixWorld);
      pC.fromBufferAttribute(pos, c).applyMatrix4(o.matrixWorld);
      e1.subVectors(pB, pA); e2.subVectors(pC, pA);
      nrm.crossVectors(e1, e2);
      const ar = nrm.length() / 2;
      if (ar < 2) continue;                       // 忽略细碎面
      if (Math.abs(nrm.y / (nrm.length() || 1)) < 0.85) continue; // 只要水平面
      const k = Math.round(((pA.y + pB.y + pC.y) / 3 - info.baseY) / BIN);
      if (k >= 0 && k < n) area[k] += ar;
    }
  });
  let maxA = 0;
  for (let i = 0; i < n; i++) if (area[i] > maxA) maxA = area[i];
  let topSlab = info.topY;
  if (maxA > 20) {
    for (let i = n - 1; i >= 0; i--) {
      if (area[i] >= maxA * 0.6) { topSlab = info.baseY + i * BIN; break; }
    }
  }
  let period = N > 1 ? (topSlab - info.baseY) / (N - 1) : info.h;
  if (!(period > 2) || period > 8) period = info.h;
  return { topSlab, period: +period.toFixed(3) };
}

// 最小面积外接矩形角度：在水平面上扫角度，取包围盒面积最小的朝向
function footprintAngle(node, fallback) {
  const buf = buildingVertices(node);
  const stride = Math.max(3, Math.floor(buf.length / 3 / 4000) * 3);
  const pts = [];
  for (let i = 0; i < buf.length; i += stride) pts.push([buf[i], buf[i + 2]]);
  if (pts.length < 100) return fallback;
  let best = null;
  for (let deg = -45; deg <= 45; deg += 0.25) {
    const th = deg * Math.PI / 180, c = Math.cos(th), s = Math.sin(th);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of pts) {
      const rx = x * c - z * s, rz = x * s + z * c;
      if (rx < minX) minX = rx; if (rx > maxX) maxX = rx;
      if (rz < minZ) minZ = rz; if (rz > maxZ) maxZ = rz;
    }
    const area = (maxX - minX) * (maxZ - minZ);
    if (!best || area < best.area) best = { deg, area };
  }
  return best.deg * Math.PI / 180;
}

// 某高度带的截面 bbox：在「去旋转」空间里取，避免斜置楼栋的 AABB 虚胖
const bandCache = new Map();
function modelBandFrame(name, y) {
  const key = name + ':' + y.toFixed(2);
  const hit = bandCache.get(key);
  if (hit !== undefined) return hit;
  const info = floorInfoFor(name);
  if (!info) return null;
  const buf = buildingVertices(info.node);
  // 取「整层高度」而不是薄片：薄片会随窗台/梁的位置飘，整层才稳定反映该层外轮廓
  const y0 = y + 0.15, y1 = y + info.h * 0.85;
  const c = Math.cos(info.frameAngle), s = Math.sin(info.frameAngle);
  // 先按 1m 栅格统计密度，再用「稠密格里的原始点」取边界：
  // 栅格只是过滤器（去掉檐口/栏杆这类孤立薄片），边界本身不被 1m 量化。
  const CELL = 1;
  const hits = new Map();
  const pts = [];
  for (let i = 0; i < buf.length; i += 3) {
    if (buf[i + 1] < y0 || buf[i + 1] > y1) continue;
    const x = buf[i], z = buf[i + 2];
    const bx = c * x - s * z;   // 楼体自身朝向
    const bz = s * x + c * z;
    const key = Math.floor(bx / CELL) + ',' + Math.floor(bz / CELL);
    hits.set(key, (hits.get(key) || 0) + 1);
    pts.push([bx, bz, key]);
  }
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, used = 0;
  for (const [bx, bz, key] of pts) {
    if (hits.get(key) < 3) continue;
    if (bx < minX) minX = bx; if (bx > maxX) maxX = bx;
    if (bz < minZ) minZ = bz; if (bz > maxZ) maxZ = bz;
    used++;
  }
  if (used < 40 || !(maxX > minX)) { bandCache.set(key, null); return null; }
  const frame = { minX, maxX, minZ, maxZ, cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2, count: used };
  bandCache.set(key, frame);
  return frame;
}

// 稀疏截面（顶层往往只剩屋面构件）向下借用最近一层的轮廓
function stableBand(name, n) {
  const info = floorInfoFor(name);
  if (!info) return null;
  // 楼板封的是「它下面那层的体量」；顶层若按上方取样，会被女儿墙/机房收窄
  const idx = info.floors.indexOf(n);
  const startK = idx > 0 ? idx - 1 : 0;
  for (let k = startK; k >= 0; k--) {
    const b = modelBandFrame(name, info.baseY + k * info.h);
    if (b && b.count >= 400) return b;
  }
  return modelBandFrame(name, info.baseY + startK * info.h);
}

// CAD 墙线清洗：墙体多为 0.4~20m 的双线段；碎线是洁具/家具，超长线是图框与标注引线
function cleanCadSegs(segs) {
  const kept = [];
  for (const s of segs) {
    const len = Math.hypot(s[2] - s[0], s[3] - s[1]);
    if (len < 0.35 || len > 30) continue;
    kept.push(s);
  }
  if (kept.length < 40) return kept;
  const xs = [], ys = [];
  for (const s of kept) { xs.push((s[0] + s[2]) / 2); ys.push((s[1] + s[3]) / 2); }
  const q = (arr, p) => { const a = [...arr].sort((m, n) => m - n); return a[Math.min(a.length - 1, Math.max(0, Math.round(p * (a.length - 1))))]; };
  const x0 = q(xs, 0.02), x1 = q(xs, 0.98), y0 = q(ys, 0.02), y1 = q(ys, 0.98);
  const inBox = kept.filter((s) => {
    const mx = (s[0] + s[2]) / 2, my = (s[1] + s[3]) / 2;
    return mx >= x0 && mx <= x1 && my >= y0 && my <= y1;
  });
  // 孤立线段（2m 邻域内没有第二段）基本是标注引线/箭头，墙体总是成簇出现
  const CELL = 2;
  const cell = (x, y) => Math.floor(x / CELL) + ',' + Math.floor(y / CELL);
  const density = new Map();
  for (const [x1s, y1s, x2s, y2s] of inBox) {
    const k = cell((x1s + x2s) / 2, (y1s + y2s) / 2);
    density.set(k, (density.get(k) || 0) + 1);
  }
  const clustered = inBox.filter(([x1s, y1s, x2s, y2s]) => density.get(cell((x1s + x2s) / 2, (y1s + y2s) / 2)) >= 2);
  return clustered.length > inBox.length * 0.4 ? clustered : inBox;
}

// 6号楼 1F 平面按《六号楼一层平面图.jpg》描图重建：墙线 + 方柱 + 电梯井（CAD 坐标，米）
// 照片相对后台 CAD 坐标系转了 180°：已按楼体中心旋转并与后台墙线对齐（正门在右侧外墙 X≈21.4）
const CAD_PLAN_6F1 = [
  [11.85,-14.97,10.48,-14.97], [21.72,-15.05,15.3,-15.05], [15.08,-14.99,12.1,-14.99], [5.63,-14.91,4.27,-14.91], [4.05,-14.91,0.88,-14.91],
  [0.65,-14.9,-4.3,-14.9], [-4.5,-14.88,-6.6,-14.88], [-6.82,-14.88,-7.55,-14.88], [-7.78,-14.88,-9.72,-14.88], [-9.78,-14.88,-10.75,-14.88],
  [-14.28,-14.88,-17,-14.88], [-17.2,-14.86,-24.1,-14.86], [21.72,-14.66,20.15,-14.66], [20.1,-14.64,19.58,-14.64], [19.52,-14.65,19,-14.65],
  [17.8,-14.62,17.27,-14.62], [17.22,-14.61,15.3,-14.61], [-4.5,-12.5,-6.6,-12.5], [-6.8,-12.49,-7.55,-12.49], [-18.8,-12.53,-19.68,-12.53],
  [-19.75,-12.54,-20.5,-12.54], [4.05,-11.91,0.88,-11.91], [17.2,-11.47,16.4,-11.47], [-9.47,-11.6,-11.68,-11.6], [11.85,-11.7,10.48,-11.7],
  [5.63,-11.66,4.3,-11.66], [-7.75,-11.58,-9.28,-11.58], [-11.9,-11.6,-12.47,-11.6], [-15.18,-11.6,-15.7,-11.62], [21.7,-11.51,20.13,-11.51],
  [16.15,-11.46,15.27,-11.46], [-21.6,-10.69,-24.05,-10.69], [-8,-10.6,-9.25,-10.58], [-9.47,-10.58,-11.68,-10.58], [-4.5,-9.33,-7.53,-9.32],
  [4.08,-9.06,0.9,-9.06], [21.7,-9.1,19.18,-9.1], [16.15,-9.04,15.25,-9.04], [-18.55,-8.76,-20.5,-8.76], [11.95,-8.65,11.2,-8.65],
  [15.02,-8.64,13.63,-8.64], [12.63,-8.64,12.05,-8.64], [8.85,-8.63,8.05,-8.63], [6.68,-8.61,4.3,-8.61], [-9.47,-8.46,-11.65,-8.46],
  [-17.97,-8.12,-18.93,-8.13], [-15.82,-7.16,-17.78,-7.16], [-17.95,-6.18,-22,-6.18], [-15.82,-6.18,-17.72,-6.18], [-22.35,-6.21,-24.03,-6.21],
  [7.83,-6.23,6.9,-6.23], [6.68,-6.23,5.85,-6.23], [4.88,-6.21,4.3,-6.21], [4.08,-6.21,0.9,-6.21], [0.68,-6.21,-0.32,-6.21],
  [-3.35,-6.21,-4.25,-6.21], [-4.48,-6.2,-7.53,-6.2], [-9.45,-6.18,-11.05,-6.18], [-22.75,-5.48,-23.5,-5.49], [-20.5,-4.76,-21.65,-4.76],
  [-23.72,-3.58,-24.35,-3.58], [-22.35,-2.98,-24,-2.98], [6.18,-3,2.52,-3], [0.18,-2.99,-5.45,-2.99], [-5.68,-2.99,-10.5,-2.99],
  [-12.65,-2.98,-16.57,-2.98], [-16.78,-2.98,-18.43,-2.98], [-20.22,-2.98,-20.95,-2.98], [-21.07,-2.98,-21.57,-2.98], [10.75,-2.86,10.17,-2.86],
  [8.8,-2.85,7.9,-2.85], [0.38,-0.47,-2.55,-0.47], [10.75,-0.54,7.9,-0.54], [-12.45,0.6,-14.3,0.6], [-15.88,0.59,-16.55,0.59],
  [-7.78,0.62,-10.47,0.62], [-14.75,0.6,-15.68,0.6], [-12.65,2.22,-14.28,2.22], [-20.5,2.23,-23.05,2.23], [-23.32,1.79,-23.97,1.82],
  [-14.75,2.22,-15.68,2.22], [-15.88,2.22,-18.53,2.22], [-5.68,2.12,-6.43,2.12], [0.18,2.12,-2.55,2.12], [-2.78,2.12,-4.3,2.12],
  [-10.15,3.41,-11.25,3.41], [4.18,3.41,3.45,3.41], [-20.5,4.09,-21.25,4.09], [-21.68,3.74,-23.97,3.74], [-12.57,4.07,-13.43,4.07],
  [-15.05,4.08,-18.53,4.08], [-0.85,4.94,-2.55,4.94], [-3.9,4.94,-5.65,4.94], [-6.95,4.93,-8.62,4.93], [-8.85,4.94,-10.8,4.94],
  [-12.57,4.94,-13.15,4.94], [-17.25,8.69,-21.28,8.69], [-13.38,9.81,-16.43,9.82], [-5.85,9.79,-6.4,9.79], [-0.17,9.8,-2.53,9.8],
  [-2.75,9.79,-5.65,9.79], [-7.28,9.81,-7.93,9.81], [-8.85,9.8,-13.18,9.8], [-16.63,9.82,-23.95,9.82], [-0.17,13.52,-6.3,13.52],
  [-7.28,13.54,-7.93,13.54], [-11.57,17.19,-15.03,17.19], [-22.05,17.19,-23.93,17.19], [14.9,17.24,8.02,17.24], [5.13,17.2,3.83,17.2],
  [3.77,17.17,0.05,17.17], [-0.17,17.17,-7.93,17.17], [-8.15,17.18,-8.73,17.18], [-8.78,17.18,-9.43,17.18], [-9.47,17.18,-10.13,17.18],
  [-10.18,17.19,-10.82,17.19], [-10.88,17.18,-11.53,17.18], [-15.07,17.18,-15.72,17.18], [-15.78,17.19,-22,17.19], [21.7,17.3,18.3,17.3],
  [-12.31,-15.05,-12.31,-13.37], [11.96,-14.8,11.96,-11.82], [10.36,-14.77,10.36,-14.12], [4.17,-14.74,4.17,-12.02], [0.77,-14.72,0.77,-14.02],
  [-4.41,-14.69,-4.41,-14.17], [-6.71,-14.69,-6.7,-12.64], [-7.66,-14.69,-7.65,-12.64], [-17.11,-14.69,-17.11,-13.8], [-24.26,-14.69,-24.26,-10.8],
  [21.9,-14.57,21.9,-13.69], [-14.18,-14.55,-14.18,-14.02], [15.18,-14.49,15.18,-11.57], [10.36,-13.69,10.36,-11.8], [-17.09,-13.6,-17.09,-12.92],
  [-14.13,-12.82,-14.13,-11.35], [0.77,-12.57,0.77,-12.02], [-7.63,-12.39,-7.63,-11.7], [11.96,-11.6,11.96,-10.27], [7.42,-11.55,7.42,-10.92],
  [-20.63,-11.57,-20.63,-11.07], [4.18,-11.55,4.18,-9.17], [-7.64,-11.47,-7.64,-10.7], [-9.36,-11.49,-9.36,-10.7], [-11.81,-11.49,-11.78,-10.7],
  [21.89,-11.39,21.89,-9.2], [16.27,-11.35,16.27,-9.14], [15.16,-11.35,15.16,-9.14], [-14.11,-11.1,-14.11,-9.2], [-24.22,-10.6,-24.22,-6.39],
  [-7.64,-10.47,-7.62,-9.45], [-9.36,-10.47,-9.36,-8.57], [-20.59,-9.95,-20.59,-8.85], [-15.72,-9.8,-15.72,-7.27], [0.79,-9.74,0.79,-9.17],
  [-18.47,-9.52,-18.45,-8.97], [7.44,-9.35,7.44,-8.74], [-7.61,-9.22,-7.61,-6.62], [21.88,-8.97,21.88,-7.35], [0.79,-8.95,0.79,-8.42],
  [-14.11,-8.89,-14.11,-8.14], [7.92,-8.52,7.92,-7.22], [6.79,-8.49,6.79,-6.35], [4.18,-8.49,4.18,-6.32], [-9.34,-8.35,-9.34,-6.3],
  [-14.08,-8.05,-14.08,-6.3], [-17.86,-7.99,-17.85,-7.32], [-1.9,-7.07,-1.89,-6.3], [-15.72,-7.05,-15.72,-6.3], [0.79,-6.99,0.79,-6.32],
  [21.86,-6.2,21.86,0.85], [-22.18,-6.02,-22.18,-5.45], [-22.16,-3.95,-22.16,-3.17], [-11.59,-3.49,-11.59,-2.32], [0.31,-2.89,0.31,-1.7],
  [-5.56,-2.89,-5.56,-0.57], [-12.53,-2.87,-12.53,-0.64], [-24.18,-2.8,-24.18,1.7], [10.88,-2.74,10.88,-0.67], [7.8,-2.74,7.8,-0.64],
  [-16.66,-2.55,-16.66,-1.72], [-16.65,-0.77,-16.65,0.45], [-5.54,-0.52,-5.54,0.1], [7.8,-0.42,7.8,0.63], [-2.66,0.15,-2.66,2.01],
  [-5.54,0.15,-5.54,2.01], [-7.66,0.9,-7.69,1.45], [-7.69,1.45,-7.65,2.03], [-15.77,0.7,-15.77,2.1], [0.29,0.76,0.29,2.01],
  [-24.14,1.9,-24.14,3.63], [-24.13,3.85,-24.13,9.73], [-12.46,4.18,-12.46,4.83], [0.28,4.83,0.28,9.68], [-2.64,5.06,-2.64,9.68],
  [-5.78,5.06,-5.78,9.68], [-8.74,5.06,-8.74,9.68], [-13.27,6.31,-13.27,9.71], [-17.15,6.85,-17.15,7.43], [-17.15,7.85,-17.15,8.53],
  [21.86,10.01,21.88,12.73], [-0.07,9.9,-0.07,13.4], [-8.03,9.9,-8.03,13.43], [-24.11,9.93,-24.11,17], [21.88,13.38,21.88,17.13],
  [-0.07,13.63,-0.07,16.98], [-8.04,13.63,-8.04,16.98], [7.83,13.93,7.83,17.03], [8.1,-12.05,7.58,-12.05], [7.58,-12.05,7.58,-11.55],
  [7.58,-11.55,8.1,-11.55], [8.1,-11.55,8.1,-12.05], [-16.15,-11.95,-17.03,-11.95], [-17.03,-11.95,-17.03,-11.49], [-17.03,-11.49,-16.15,-11.49],
  [-16.15,-11.49,-16.15,-11.95], [18.08,-11.82,17.52,-11.82], [17.52,-11.82,17.52,-11.37], [17.52,-11.37,18.08,-11.37], [18.08,-11.37,18.08,-11.82],
  [18.72,-9.17,17.95,-9.17], [17.95,-9.17,17.95,-8.72], [17.95,-8.72,18.72,-8.72], [18.72,-8.72,18.72,-9.17], [-8.12,9.71,-8.65,9.71],
  [-8.65,9.71,-8.65,10.18], [-8.65,10.18,-8.12,10.18], [-8.12,10.18,-8.12,9.71], [14.9,14.06,14.1,14.06], [14.1,14.06,14.1,14.58],
  [14.1,14.58,14.9,14.58], [14.9,14.58,14.9,14.06], [17.02,14.08,16.43,14.08], [16.43,14.08,16.43,14.53], [16.43,14.53,17.02,14.53],
  [17.02,14.53,17.02,14.08], [1.3,-11.82,0.65,-11.82], [0.65,-11.82,0.65,-11.2], [0.65,-11.2,1.3,-11.2], [1.3,-11.2,1.3,-11.82],
  [2.5,-2.89,2.05,-2.89], [2.05,-2.89,2.05,-2.2], [2.05,-2.2,2.5,-2.2], [2.5,-2.2,2.5,-2.89], [-2.2,-0.37,-2.78,-0.37],
  [-2.78,-0.37,-2.78,0.13], [-2.78,0.13,-2.2,0.13], [-2.2,0.13,-2.2,-0.37], [21.55,-7.3,20.45,-7.3], [20.45,-7.3,20.45,-6.2],
  [20.45,-6.2,21.55,-6.2], [21.55,-6.2,21.55,-7.3], [16.05,-7.27,14.95,-7.27], [14.95,-7.27,14.95,-6.17], [14.95,-6.17,16.05,-6.17],
  [16.05,-6.17,16.05,-7.27], [21.65,0.95,20.75,0.95], [20.75,0.95,20.75,1.85], [20.75,1.85,21.65,1.85], [21.65,1.85,21.65,0.95],
  [16.05,0.88,14.95,0.88], [14.95,0.88,14.95,1.98], [14.95,1.98,16.05,1.98], [16.05,1.98,16.05,0.88], [16.05,8.85,14.95,8.85],
  [14.95,8.85,14.95,9.96], [14.95,9.96,16.05,9.96], [16.05,9.96,16.05,8.85], [21.55,8.9,20.45,8.9], [20.45,8.9,20.45,10.01],
  [20.45,10.01,21.55,10.01], [21.55,10.01,21.55,8.9], [3.58,-13.99,1.22,-13.99], [1.22,-13.99,1.22,-12.6], [1.22,-12.6,3.58,-12.6],
  [3.58,-12.6,3.58,-13.99], [3.58,-11.22,1.22,-11.22], [1.22,-11.22,1.22,-9.82], [1.22,-9.82,3.58,-9.82], [3.58,-9.82,3.58,-11.22],
  [3.5,-8.39,1.22,-8.39], [1.22,-8.39,1.22,-7.02], [1.22,-7.02,3.5,-7.02], [3.5,-7.02,3.5,-8.39], [-4.87,-14.27,-7.23,-14.27],
  [-7.23,-14.27,-7.23,-12.99], [-7.23,-12.99,-4.87,-12.99], [-4.87,-12.99,-4.87,-14.27], [-4.87,-11.7,-7.23,-11.7], [-7.23,-11.7,-7.23,-9.87],
  [-7.23,-9.87,-4.87,-9.87], [-4.87,-9.87,-4.87,-11.7], [-4.87,-8.8,-7.23,-8.8], [-7.23,-8.8,-7.23,-7.02], [-7.23,-7.02,-4.87,-7.02],
  [-4.87,-7.02,-4.87,-8.8], [-10.03,-10.24,-11.47,-10.24], [-11.47,-10.24,-11.47,-8.85], [-11.47,-8.85,-10.03,-8.85], [-10.03,-8.85,-10.03,-10.24],
  [-10.03,-8.05,-11.47,-8.05], [-11.47,-8.05,-11.47,-6.62], [-11.47,-6.62,-10.03,-6.62], [-10.03,-6.62,-10.03,-8.05],
  // 服务台：双线柜台（贴照片，101室/空调机房下方）
  [1.60,5.09,2.52,5.09], [2.52,5.09,2.52,15.57], [2.52,15.57,1.60,15.57], [1.60,15.57,1.60,5.09],
  [1.60,5.38,2.23,5.38], [2.23,5.38,2.23,15.26], [2.23,15.26,1.60,15.26],
  // 体检中心：灰色长条 + 右端红色实心块
  [7.49,0.00,8.29,0.00], [8.29,0.00,8.29,9.39], [8.29,9.39,7.49,9.39], [7.49,9.39,7.49,0.00],
  [7.05,7.86,7.55,7.86], [7.55,7.86,7.55,9.40], [7.55,9.40,7.05,9.40], [7.05,9.40,7.05,7.86],
];

// 读取并缓存某层 CAD 平面（墙线 + 闭环）
function cadPlanFor(name, n) {
  const key = `${name}/${n}`;
  if (cadPlanCache.has(key)) return cadPlanCache.get(key);
  const pr = (async () => {
    const floor = [...liveState.floors.values()].find((f) => f.buildingName === name && f.floorNumber === n);
    const rid = floor?.geometryResource?.resourceId;
    if (!rid) return null;
    let geo = cadResCache.get(rid);
    if (!geo) {
      const res = await fetch('/twin-resource?rid=' + encodeURIComponent(rid));
      if (!res.ok) return null;
      geo = await res.json();
      cadResCache.set(rid, geo);
    }
    const segs = cleanCadSegs((geo.lines || []).map(([a, b]) => [a[0], a[1], b[0], b[1]]));
    // 基准框取线段中点的 2%~98% 分位：图框线/标注引线不会把整层拉偏
    let bounds = geo.bounds || floor.bounds;
    if (segs.length >= 40) {
      const xs = [], ys = [];
      for (const s of segs) { xs.push((s[0] + s[2]) / 2); ys.push((s[1] + s[3]) / 2); }
      const q = (arr, p2) => { const a = [...arr].sort((m, n) => m - n); return a[Math.min(a.length - 1, Math.max(0, Math.round(p2 * (a.length - 1))))]; };
      bounds = { minX: q(xs, 0.02), maxX: q(xs, 0.98), minY: q(ys, 0.02), maxY: q(ys, 0.98) };
    }
    let px = 0, py = 0;
    for (const s2 of segs) { px += s2[0] + s2[2]; py += s2[1] + s2[3]; }
    const n2 = Math.max(1, segs.length * 2);
    const center = { x: px / n2, y: py / n2 };
    // 标注引线/图框：任一端点跑出基准框 4m 就不要
    if (segs.length >= 40) {
      const pad = 4;
      const inBox = (x, y) => x >= bounds.minX - pad && x <= bounds.maxX + pad && y >= bounds.minY - pad && y <= bounds.maxY + pad;
      const filtered = segs.filter(([x1, y1, x2, y2]) => inBox(x1, y1) && inBox(x2, y2));
      if (filtered.length > segs.length * 0.5) segs.length = 0, segs.push(...filtered);
    }
    // 6号楼 1F 后台 CAD 与照片不符：基准框/中心仍按后台线算（机器人坐标映射不变），只换显示用的线
    let labels = [];
    if (key === '6号楼/1') segs.length = 0, segs.push(...CAD_PLAN_6F1);
    const result = { bounds, segs, center, labels, __bounds: geo.bounds || floor.bounds };
    cadPlanSync.set(key, result);
    return result;
  })()
    // 网络抖一下不该把「这层永远拿不到」缓存下来：失败就删缓存，下次进入重试
    .then((r) => { if (!r) cadPlanCache.delete(key); return r; })
    .catch(() => { cadPlanCache.delete(key); return null; });
  cadPlanCache.set(key, pr);
  return pr;
}

// 配准：CAD 平面单位就是米（unit=m），尺度固定 1，只判断轴向是否要换（6号楼图纸与模型差 90°）。
// 判据：变换后墙线必须装进该层楼体截面，取「溢出量最小、贴合余量最小」的轴向。
async function calibrateBuilding(name) {
  const info = floorInfoFor(name);
  const fit = FLOOR_FIT[name];
  if (!info || !fit) return null;
  if (fit.calibrated) return fit;
  const samples = [];
  for (const n of info.floors) {
    const plan = await cadPlanFor(name, n);
    if (!plan) continue;
    const band = stableBand(name, n);
    if (!band) continue;
    const b = plan.__bounds || plan.bounds;
    if (!b) continue;
    samples.push({
      cadW: b.maxX - b.minX, cadH: b.maxY - b.minY,
      bandW: band.maxX - band.minX, bandH: band.maxZ - band.minZ,
    });
  }
  if (!samples.length) return fit;
  const rate = (swap) => {
    let overflow = 0, slack = 0;
    for (const s2 of samples) {
      const w = swap ? s2.cadH : s2.cadW;
      const h = swap ? s2.cadW : s2.cadH;
      overflow += Math.max(0, w - s2.bandW) + Math.max(0, h - s2.bandH);
      slack += Math.abs(s2.bandW - w) + Math.abs(s2.bandH - h);
    }
    return { overflow, slack };
  };
  const direct = rate(false);
  const swapped = rate(true);
  fit.swap = swapped.overflow < direct.overflow - 0.5;
  fit.sx = fit.sz = 1;
  fit.ox = fit.oz = 0;
  fit.calibrated = true;
  liveFrameCache.clear();   // 轴向可能变了，已经算好的帧作废，否则总览和透视会各用一套
  const picked = fit.swap ? swapped : direct;
  console.log('[配准]', name, 'swap', fit.swap, 'scale 1(m)', '轴向溢出', picked.overflow.toFixed(1) + 'm', '贴合余量', picked.slack.toFixed(1) + 'm', '样本层', samples.length);
  return fit;
}

// 单层映射：CAD 平面 (x,y) → 场景 world (x,z)；scale/平移按该层模型截面标定
function floorFrame(name, n, plan) {
  const info = floorInfoFor(name);
  const fit = FLOOR_FIT[name];
  if (!info || !fit || !plan?.center) return null;
  const y = info.baseY + (n - 1) * info.h;
  const band = stableBand(name, n);
  if (!band) return null;
  const c = Math.cos(info.frameAngle), s = Math.sin(info.frameAngle);
  // 用线段分位框（plan.bounds）的中心，而不是线段重心：重心会被楼梯/节点大样这类密集线段拉偏，
  // 偏个七八米机器人就跑到楼外面去了
  const bb = plan.bounds || plan.center;
  const cu = (bb.minX + bb.maxX) / 2, cv = (bb.minY + bb.maxY) / 2;
  const uC = fit.swap ? cv : cu;
  const vC = fit.swap ? cu : cv;
  const toBack = (x, cadY) => [
    band.cx + (fit.ox || 0) + fit.flipU * ((fit.swap ? cadY : x) - uC) * fit.sx,
    band.cz + (fit.oz || 0) + fit.flipV * ((fit.swap ? x : cadY) - vC) * fit.sz,
  ];
  const toWorld = (x, cadY) => {
    const [bx, bz] = toBack(x, cadY);
    return [c * bx + s * bz, -s * bx + c * bz];
  };
  // 真机朝向（实测口径）：CAD 朝向 (cos yaw, sin yaw) 只过翻转、不过 swap，
  // 否则位置镜像了朝向不镜像，车会朝着反方向
  const headingRot = (yaw) => {
    const ux = fit.flipU * fit.sx * Math.cos(yaw), vz = fit.flipV * fit.sz * Math.sin(yaw);
    return Math.atan2(c * ux + s * vz, -s * ux + c * vz);
  };
  return { y, band, toBack, toWorld, headingRot, c, s };
}

// 建整栋楼板：先按模型截面立刻出板，再按 CAD 闭环逐层精修
async function buildFloorStack(state, name) {
  const info = floorInfoFor(name);
  if (!info) return;
  await calibrateBuilding(name);
  for (const n of info.floors) {
    const y = info.baseY + (n - 1) * info.h;
    const band = stableBand(name, n); // 内部已按稀疏程度向下回退
    if (!band) continue;
    // 楼板取模型该高度的截面矩形（外轮廓一定和楼体一致），CAD 只负责室内墙线
    const c = Math.cos(info.frameAngle), sn = Math.sin(info.frameAngle);
    const rect = [[band.minX, band.minZ], [band.maxX, band.minZ], [band.maxX, band.maxZ], [band.minX, band.maxZ]]
      .map(([bx, bz]) => new THREE.Vector3(c * bx + sn * bz, y, -sn * bx + c * bz));
    const bbox = {
      minX: Math.min(...rect.map((p) => p.x)), maxX: Math.max(...rect.map((p) => p.x)),
      minZ: Math.min(...rect.map((p) => p.z)), maxZ: Math.max(...rect.map((p) => p.z)),
    };
    addFloorPlate(n, y, rect, bbox, true, state);
  }
  selectFloor(state.selectedFloor, state);
  await buildFloorWalls(state, name);
}

// 取景：整栋态看全楼；选层后掀顶，机位按 55° 斜俯视压下来正对那层
const FOCUS_ELEV = 55 * Math.PI / 180;
function flyToBuilding(state, name) {
  const box = state?.bbox;
  if (!box) return;
  const ctr = box.getCenter(new THREE.Vector3());
  const h = box.max.y - box.min.y;
  const look = new THREE.Vector3(ctr.x, box.min.y + h * 0.48, ctr.z);
  const dir = new THREE.Vector3(0, Math.sin(FOCUS_ELEV * 0.62), Math.cos(FOCUS_ELEV * 0.62));
  const dist = fitFocusDistance(box, camera, (d) => look.clone().addScaledVector(dir, d), look, 1.18);
  flyToPos(look.clone().addScaledVector(dir, dist), look);
}
function flyToFloor(state, name, n) {
  const info = floorInfoFor(name);
  if (!info) return;
  const box = (state?.plates?.get(n) && new THREE.Box3().setFromObject(state.plates.get(n).mesh)) || state?.bbox;
  if (!box) return;
  // 取景要把该层的墙片算进去：墙片立在楼板上 2.6m 高，只按楼板裁会把近侧墙顶切出画面
  box.max.y += Math.max(2.6, info.h - 1.0);
  const y = info.baseY + (n - 1) * info.h;
  const ctr = box.getCenter(new THREE.Vector3());
  // 视线压到层内偏下一点，俯视时能同时看到近侧楼板与远侧墙线
  const look = new THREE.Vector3(ctr.x, y + info.h * 0.28, ctr.z);
  const dir = new THREE.Vector3(0, Math.sin(FOCUS_ELEV), Math.cos(FOCUS_ELEV));
  const dist = fitFocusDistance(box, camera, (d) => look.clone().addScaledVector(dir, d), look, 1.2);
  flyToPos(look.clone().addScaledVector(dir, dist), look);
}

// UI 入口：整栋 ⇄ 单层（选层 = 掀顶到该层顶板）
function focusWhole(state = demo2State) {
  selectFloor(null, state);
  cutTo(state?.bbox ? state.bbox.max.y + 1 : 1e6);
  flyToBuilding(state, state === demo6State ? '6号楼' : '2号楼');
  if (fpState.floors.length) {
    fpState.cur = -1;
    buildFloorChips();
    fpDraw(true);
  }
}
function focusFloor(state, n) {
  const name = state === demo6State ? '6号楼' : '2号楼';
  selectFloor(n, state);
  const info = floorInfoFor(name);
  if (info) cutTo(info.baseY + n * info.h);
  flyToFloor(state, name, n);
  const i = fpState.floors.findIndex((f) => f.n === n);
  if (i >= 0) {
    fpState.cur = i;
    fpState.userPicked = true;
    buildFloorChips();
    fpDraw(true);
  }
}

// 每层墙体：全楼层铺极淡的地面墙线；当前层把墙线拉成「玻璃墙片」+ 顶部亮线，读起来是房间而不是涂鸦
async function buildFloorWalls(state, name) {
  const info = floorInfoFor(name);
  if (!info) return;
  state.walls = new Map();
  state.cages = new Map();
  const wallH = Math.max(2.6, info.h - 1.0);
  const worldBox = new THREE.Box3().setFromObject(info.node);
  // 先把所有楼层的 CAD 平面并发取回（多数已在预热缓存里），再逐层建几何
  const plans = await Promise.all(info.floors.map((n) => cadPlanFor(name, n)));
  const planByFloor = new Map(info.floors.map((n, i) => [n, plans[i]]));
  for (const n of info.floors) {
    const plan = planByFloor.get(n);
    if (!plan || !state.active) return;
    const frame = floorFrame(name, n, plan);
    if (!frame) continue;
    const y0 = frame.y + 0.08, y1 = frame.y + wallH;
    const pad = 0.25;
    const band = frame.band;
    const inBand = (x, y) => {
      const [bx, bz] = frame.toBack(x, y);
      return bx >= band.minX - pad && bx <= band.maxX + pad && bz >= band.minZ - pad && bz <= band.maxZ + pad;
    };
    const flat = new Float32Array(plan.segs.length * 6);
    let kf = 0;
    const quad = [], rail = [];
    const wb = worldBox;
    const inWorld = (wx, wz) => wx >= wb.min.x - 0.3 && wx <= wb.max.x + 0.3 && wz >= wb.min.z - 0.3 && wz <= wb.max.z + 0.3;
    for (const [x1, c1, x2, c2] of plan.segs) {
      // 跑出楼体截面的线是标注/图框残留，淡线也不画
      if (!inBand(x1, c1) || !inBand(x2, c2)) continue;
      const [ax, az] = frame.toWorld(x1, c1);
      const [bx, bz] = frame.toWorld(x2, c2);
      if (!inWorld(ax, az) || !inWorld(bx, bz)) continue;
      flat[kf++] = ax; flat[kf++] = y0; flat[kf++] = az;
      flat[kf++] = bx; flat[kf++] = y0; flat[kf++] = bz;
      // 太短的线段是家具/洁具，拉成墙片只会糊成一团
      if (Math.hypot(bx - ax, bz - az) < 0.9) continue;
      quad.push(ax, y0, az, bx, y0, bz, bx, y1, bz);
      quad.push(ax, y0, az, bx, y1, bz, ax, y1, az);
      rail.push(ax, y1, az, bx, y1, bz);
    }
    const flatGeo = new THREE.BufferGeometry();
    flatGeo.setAttribute('position', new THREE.BufferAttribute(flat, 3));
    const flatLine = new THREE.LineSegments(flatGeo, new THREE.LineBasicMaterial({
      color: 0x86d8f2, transparent: true, opacity: 0.06, depthWrite: false,
    }));
    flatLine.renderOrder = 4;
    flatLine.visible = false;
    state.group.add(flatLine);
    state.walls.set(n, flatLine);

    const panelGeo = new THREE.BufferGeometry();
    panelGeo.setAttribute('position', new THREE.Float32BufferAttribute(quad, 3));
    panelGeo.computeVertexNormals();
    const panel = new THREE.Mesh(panelGeo, new THREE.MeshBasicMaterial({
      color: 0x5cc8ee, transparent: true, opacity: 0.15, side: THREE.DoubleSide,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    panel.renderOrder = 6;
    panel.visible = false;
    state.group.add(panel);

    const railGeo = new THREE.BufferGeometry();
    railGeo.setAttribute('position', new THREE.Float32BufferAttribute(rail, 3));
    const railLine = new THREE.LineSegments(railGeo, new THREE.LineBasicMaterial({
      color: 0xa8f0ff, transparent: true, opacity: 0.5, depthWrite: false,
    }));
    railLine.renderOrder = 7;
    railLine.visible = false;
    state.group.add(railLine);
    state.cages.set(n, { panel, rail: railLine, labels: buildFloorLabels(state, plan.labels || [], frame, y1) });
    (state.frames || (state.frames = new Map())).set(n, frame);
    if (n === state.selectedFloor) applyFloorFocus(state, n);
  }
  selectFloor(state.selectedFloor, state);
}

// 房间名标牌：始终朝向相机，隔墙可读；世界高度固定 2.2m
function makeRoomLabel(text, x, y, z) {
  const fs = 64;
  const probe = document.createElement('canvas').getContext('2d');
  probe.font = `600 ${fs}px "Microsoft YaHei", sans-serif`;
  const c = document.createElement('canvas');
  c.width = Math.ceil(probe.measureText(text).width) + 56;
  c.height = 112;
  const g = c.getContext('2d');
  g.beginPath();
  g.roundRect(4, 12, c.width - 8, 88, 22);
  g.fillStyle = 'rgba(6,22,40,0.82)';
  g.fill();
  g.strokeStyle = 'rgba(134,216,242,0.85)';
  g.lineWidth = 4;
  g.stroke();
  g.font = `600 ${fs}px "Microsoft YaHei", sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#e6f8ff';
  g.fillText(text, c.width / 2, 56);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true, fog: false }));
  sp.renderOrder = 10;
  sp.position.set(x, y, z);
  sp.scale.set((c.width / c.height) * 2.2, 2.2, 1);
  return sp;
}

// 某层的文字标注组，悬在墙顶之上，随该层墙片一起显示/隐藏
function buildFloorLabels(state, labels, frame, y1) {
  const group = new THREE.Group();
  for (const l of labels) {
    const [ax, az] = frame.toWorld(l.x, l.y);
    group.add(makeRoomLabel(l.t, ax, y1 + 1.6, az));
  }
  group.visible = false;
  state.group.add(group);
  return group;
}

// 楼层焦点：整栋态（n=null）不聚焦，只留壳体；选中某层时该层墙片/顶线全开，上下各一层留淡轮廓
function applyFloorFocus(state, n) {
  if (!state.walls) return;
  const whole = n == null;
  for (const [num, line] of state.walls) {
    const d = whole ? 99 : Math.abs(num - n);
    // 整栋态每层的 CAD 墙线都留一点，看得出平面轮廓；选层后收敛到该层和上下各一层
    line.visible = whole || d <= 1;
    line.material.opacity = whole ? 0.1 : d === 0 ? 0.45 : 0.09;
  }
  for (const [num, cage] of state.cages) {
    const on = !whole && num === n;
    cage.panel.visible = on;
    cage.rail.visible = on;
    if (cage.labels) cage.labels.visible = on;
  }
  // 真机只显示「当前楼栋（+ 当前层）」，别栋的真机不出现
  const bname = state === demo6State ? '6号楼' : '2号楼';
  for (const mk of liveMarkers.values()) {
    mk.obj.visible = mk.building === bname && (whole || mk.floor === n);
  }
}

// ---------- 透视壳体缓存 ----------
// 每次进入都重新 clone + EdgesGeometry 会卡 ~200ms（2号楼 13 万条边）。
// 壳体按楼栋缓存，进出只做 add/remove，边线不再重建。
const shellCache = new Map();
function prepareShell(name) {
  const hit = shellCache.get(name);
  if (hit) return hit;
  const src = realBuildings.get(name);
  if (!src) return null;
  src.updateWorldMatrix(true, false);
  const bld = src.clone(true);
  src.matrixWorld.decompose(bld.position, bld.quaternion, bld.scale);
  // 结构线压到 0.4：全息壳退成背景，CAD 墙片和楼板才是画面主体
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x8fd8f0, transparent: true, opacity: 0.4, depthWrite: false });
  bld.traverse((o) => {
    if (!o.isMesh) return;
    o.material = holoMat;
    o.castShadow = false;
    o.geometry.computeBoundingBox();
    const gs = o.geometry.boundingBox.getSize(new THREE.Vector3());
    if (gs.y < 0.8) { o.visible = false; return; } // 场地/雨棚薄片在暗场里是大块薄板
    const edgeGeo = new THREE.EdgesGeometry(o.geometry, 38);
    if (edgeGeo.attributes.position.count) {
      const edge = new THREE.LineSegments(edgeGeo, edgeMat);
      edge.renderOrder = 6;
      edge.frustumCulled = false;
      o.add(edge);
    }
  });
  const shell = { name, bld, edgeMat, box: new THREE.Box3().setFromObject(bld) };
  bld.visible = false;
  shellCache.set(name, shell);
  return shell;
}
function dropShellCache() {
  for (const shell of shellCache.values()) {
    scene.remove(shell.bld);
    shell.bld.traverse((o) => {
      if (o.isLineSegments && o.material === shell.edgeMat) o.geometry.dispose();
    });
    shell.edgeMat.dispose();
  }
  shellCache.clear();
}

// ---------- 6号楼 透视白膜（整体不拆分） ----------
const demo6State = { active: false, group: null, bbox: null, plates: new Map(), selectedFloor: null };

// ---------- 透视电梯（6号楼，停靠点来自中控 elevators 数据，动画模拟上下行/开关门） ----------
const ELEV_CAD_DEFAULT = { x: 2.31, y: -13.36 }; // 6号楼电梯 CAD 位置（中控 landings 实测值，与楼层底图红圈一致）
async function spawnFocusElevator(state, name) {
  if (name !== '6号楼') return;
  const info = floorInfoFor(name);
  if (!info) return;
  const t0 = Date.now();
  while (!(state.frames && state.frames.size) && state.active && Date.now() - t0 < 20000) {
    await new Promise((r) => setTimeout(r, 400));
  }
  if (!state.active) return;
  const frame = state.frames.get(1) || state.frames.values().next().value;
  if (!frame) { console.warn('[电梯] 楼层帧不可用'); return; }
  // 电梯 CAD 位置与停靠楼层：优先中控 landings，缺省用标注值
  let cadX = ELEV_CAD_DEFAULT.x, cadY = ELEV_CAD_DEFAULT.y;
  let servedFloors = [1, 8, 9];
  const elev = liveState.elevators.get('6');
  if (elev && Array.isArray(elev.landings) && elev.landings.length) {
    const ready = elev.landings.find((l) => l.projectionStatus === 'ready' && l.position);
    if (ready) { cadX = ready.position.x; cadY = ready.position.y; }
    const nums = [...new Set(elev.landings
      .map((l) => liveState.floors.get(l.sceneId + '/' + l.floorKey))
      .filter(Boolean)
      .map((f) => f.floorNumber)
      .filter((n) => n >= 1))].sort((a, b) => a - b);
    if (nums.length >= 2) servedFloors = nums;
  }
  const [wx, wz] = frame.toWorld(cadX, cadY);
  const bbox = state.bbox;
  const H = bbox.max.y - bbox.min.y;
  const grp = new THREE.Group();
  grp.position.set(wx, bbox.min.y, wz);
  // 与掀顶联动：选中某层时，该层以上的电梯部分一并裁掉
  const clipMat = (m) => { m.clippingPlanes = [CUT.plane]; m.clipping = true; return m; };
  // 井道：发光体 + 亮描边 + 停靠层圈，整体更醒目
  const shaftGeo = new THREE.BoxGeometry(3.2, H + 1, 3.2);
  const shaft = new THREE.Mesh(shaftGeo, clipMat(new THREE.MeshBasicMaterial({
    color: 0x2fb8e8, transparent: true, opacity: 0.1, depthWrite: false,
    side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  })));
  shaft.position.y = H / 2;
  shaft.renderOrder = 18;
  grp.add(shaft);
  const shaftEdges = new THREE.LineSegments(
    new THREE.EdgesGeometry(shaftGeo),
    clipMat(new THREE.LineBasicMaterial({ color: 0x7fe8ff, transparent: true, opacity: 0.9, depthWrite: false })),
  );
  shaftEdges.position.y = H / 2;
  shaftEdges.renderOrder = 19;
  grp.add(shaftEdges);
  // 每个停靠层一圈托盘边线
  const ringMat = clipMat(new THREE.LineBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0.75, depthWrite: false }));
  for (const n of servedFloors) {
    const fy = info.baseY + (n - 1) * info.h - bbox.min.y;
    const ringGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(3.8, 0.12, 3.8));
    const ring = new THREE.LineSegments(ringGeo, ringMat);
    ring.position.y = fy + 0.06;
    ring.renderOrder = 19;
    grp.add(ring);
  }
  // 轿厢
  const car = new THREE.Group();
  const carGeo = new THREE.BoxGeometry(2.2, 2.6, 2.2);
  const carMesh = new THREE.Mesh(carGeo, clipMat(new THREE.MeshLambertMaterial({
    color: 0xffffff, transparent: true, opacity: 0.45, depthWrite: false,
  })));
  car.add(carMesh);
  const carEdges = new THREE.LineSegments(
    new THREE.EdgesGeometry(carGeo),
    clipMat(new THREE.LineBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0.9, depthWrite: false })),
  );
  car.add(carEdges);
  // 双扇门（前面 +Z，向两侧滑开）
  const doorGeo = new THREE.BoxGeometry(1.02, 2.5, 0.08);
  const doorMat = clipMat(new THREE.MeshLambertMaterial({ color: 0xcfeeff, transparent: true, opacity: 0.85, depthWrite: false }));
  const doorL = new THREE.Mesh(doorGeo, doorMat);
  const doorR = new THREE.Mesh(doorGeo, doorMat);
  doorL.position.set(-0.53, -0.03, 1.14);
  doorR.position.set(0.53, -0.03, 1.14);
  car.add(doorL, doorR);
  grp.add(car);
  state.group.add(grp);
  const firstY = info.baseY + (servedFloors[0] - 1) * info.h + 1.35;
  car.position.y = firstY - bbox.min.y;
  state.elevator = {
    car, doorL, doorR,
    floors: servedFloors,
    idx: servedFloors.length > 1 ? 1 : 0,
    doorOpen: 0,
    phase: 'doors-open',
    timer: 1.0,
    speed: 1.2,
  };
  console.log('[电梯] 已就位 CAD', cadX.toFixed(1), cadY.toFixed(1), '停靠楼层', servedFloors.join(','));
}
function updateFocusElevator(state, dt) {
  const el = state.elevator;
  if (!el || !state.active) return;
  const info = floorInfoFor('6号楼');
  if (!info) return;
  const baseY = state.bbox.min.y;
  const yOf = (n) => info.baseY + (n - 1) * info.h + 1.35 - baseY;
  if (el.phase === 'move') {
    const ty = yOf(el.floors[el.idx]);
    const cy = el.car.position.y;
    const step = el.speed * dt;
    if (Math.abs(ty - cy) <= step) {
      el.car.position.y = ty;
      el.phase = 'doors-open';
      el.timer = 0.7;
    } else {
      el.car.position.y = cy + Math.sign(ty - cy) * step;
    }
  } else if (el.phase === 'doors-open') {
    el.doorOpen = Math.min(1, el.doorOpen + dt / 0.7);
    el.timer -= dt;
    if (el.doorOpen >= 1 && el.timer <= 0) { el.phase = 'hold'; el.timer = 2.2; }
  } else if (el.phase === 'hold') {
    el.timer -= dt;
    if (el.timer <= 0) el.phase = 'doors-close';
  } else if (el.phase === 'doors-close') {
    el.doorOpen = Math.max(0, el.doorOpen - dt / 0.7);
    if (el.doorOpen <= 0 && el.floors.length > 1) {
      el.idx = (el.idx + 1) % el.floors.length;
      el.phase = 'move';
    }
  }
  const slide = el.doorOpen * 0.52;
  el.doorL.position.x = -0.53 - slide;
  el.doorR.position.x = 0.53 + slide;
}

// ---------- 2号楼 透视（整栋壳体 + CAD 楼层板 + 机器人轨迹） ----------
const demo2State = {
  active: false, group: null, bbox: null, source: null, signGroup: null,
  plates: new Map(), selectedFloor: null,
};

// ---------- 透视会话（2 号楼 / 6 号楼共用一套流程） ----------
// 两栋楼只差「楼名 + 状态对象」；2 号楼额外要把原楼体和门头文字藏起来（用壳体重画）。
const FOCUS_BTN = { '2号楼': 'demo2-btn', '6号楼': 'demo6-btn' };

// 等中控楼层目录就绪后，把该楼每层 CAD 平面灌进侧栏平面图
async function loadDemoCad(name) {
  const tag = `[${name}透视]`;
  const t0 = Date.now();
  while (Date.now() - t0 < 2500) {
    if (Array.from(liveState.floors.values()).some((f) => f.buildingName === name)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const floors = [...liveState.floors.values()]
    .filter((f) => f.buildingName === name && f.floorNumber >= 1)
    .sort((a, b) => a.floorNumber - b.floorNumber);
  if (!floors.length) {
    console.warn(tag, '无楼层 CAD 数据（中控目录未就绪）');
    const cur = $('fp-current');
    if (cur) cur.textContent = '中控目录未就绪，恢复后自动加载';
    return;
  }
  await calibrateBuilding(name);
  let drawn = 0;
  for (const f of floors) {
    const plan = await cadPlanFor(name, f.floorNumber);
    if (!plan) continue;
    const frame = floorFrame(name, f.floorNumber, plan);
    if (!frame) continue;
    const segs = plan.segs.map(([x1, y1, x2, y2]) => {
      const [ax, az] = frame.toWorld(x1, y1);
      const [bx, bz] = frame.toWorld(x2, y2);
      return [ax, az, bx, bz];
    });
    const labels = (plan.labels || []).map((l) => { const [ax, az] = frame.toWorld(l.x, l.y); return { x: ax, z: az, t: l.t }; });
    fpAddCadFloor(name, f.floorNumber, segs, null, labels);
    drawn++;
  }
  console.log(tag, 'CAD 平面已就绪', drawn, '层');
}

async function startFocusDemo(name, state) {
  const tag = `[${name}透视]`;
  if (state.active) { stopFocusDemo(state); return; }
  const other = name === '2号楼' ? demo6State : demo2State;
  if (other.active) stopFocusDemo(other);
  stopCruise();
  if (!realBuildings.get(name)) { console.warn(tag, `精模中未找到 ${name}`); return; }
  const btn = $(FOCUS_BTN[name]);
  if (btn) { btn.classList.add('on'); btn.textContent = `退出 ${name} 透视`; }
  state.active = true;
  setDemoBack(true);
  openFloorPlan(name);
  state.group = new THREE.Group();
  scene.add(state.group);
  let bbox = null;
  // 先盖住画面：壳体/楼层这类同步重活不会以掉帧的形式被看到
  await focusVeil(true, `正在切入 ${name} 透视…`);
  try {
    const shell = prepareShell(name);
    if (!shell) throw new Error('壳体不可用');
    shell.bld.visible = true;
    scene.add(shell.bld);
    state.shellRef = shell;
    bbox = shell.box.clone();
  } catch (e) {
    console.warn(tag, '壳体构建失败', e);
  }
  if (!bbox) { console.warn(tag, `无法定位 ${name}，退出`); stopFocusDemo(state); return; }
  state.bbox = bbox;
  state.plates.clear();
  state.selectedFloor = null; // 进来先看整栋，选层才掀顶
  buildFloorStack(state, name);
  enterDemo2Focus(bbox, state);
  if (name === '2号楼') {
    // 2 号楼整栋隐藏（含 <3m 的雨棚/门头薄板）；门头文字是独立节点，单独隐藏
    const source = realBuildings.get('2号楼');
    if (source) { state.source = source; source.visible = false; }
    const signGroup = scene.getObjectByName('4d_model_20231191236540838');
    if (signGroup) { state.signGroup = signGroup; signGroup.visible = false; }
  }
  pendingDemoLoads++;
  syncCruiseButtons();
  try {
    await loadDemoCad(name);
    await spawnFocusElevator(state, name);
    if (simState.on && realBuildings.get(name) && state.bbox) {
      state.sims = state.sims || [];
      simSpawn(state.sims, state.group, name, state.bbox, state.bbox.min.y);
      applySimFloorFilter(state);
    }
  } finally {
    pendingDemoLoads--;
    syncCruiseButtons();
  }
  liveGroup.visible = true;
  upgradeLiveMarkers(name);
  // 相机：先给整栋，选层后由 focusFloor 切顶并压到 55° 俯视
  focusWhole(state);
  focusVeil(false);
  console.log(tag, '透视白膜 + 楼层板已应用');
}

// 点击头部元杰 logo：退出透视/巡航，返回初始总览视角
$('logo-home-btn').onclick = () => {
  if (demo2State.active) stopFocusDemo(demo2State);
  if (demo6State.active) stopFocusDemo(demo6State);
  if (overviewCam) flyToPos(overviewCam.pos, overviewCam.look);
};

function stopFocusDemo(state) {
  if (!state.active) return;
  const name = state === demo6State ? '6号楼' : '2号楼';
  state.active = false;
  exitDemo2Focus();
  setDemoBack(false);
  state.bbox = null;
  if (state.source) { state.source.visible = true; state.source = null; }
  if (state.signGroup) { state.signGroup.visible = true; state.signGroup = null; }
  if (state.shellRef) {
    scene.remove(state.shellRef.bld);
    state.shellRef.bld.visible = false;
    state.shellRef = null;
  }
  if (state.group) {
    if (state.sims?.length) simUnregister(state.sims); // 信标先摘，网格随 group 一并销毁
    state.sims = null;
    disposeDemoSubtree(state.group, name);
    scene.remove(state.group);
    state.group = null;
  }
  state.plates.clear();
  state.walls?.clear();
  state.cages?.clear();
  state.frames?.clear();
  state.selectedFloor = null;
  state.elevator = null;
  liveGroup.visible = robotXray.on; // 总览 X 光模式下真机组保持可见
  refreshLiveMarkers();   // 退出后解除按层过滤
  closeFloorPlan();
  const btn = $(FOCUS_BTN[name]);
  if (btn) { btn.classList.remove('on'); btn.textContent = `透视 ${name}`; }
  if (overviewCam) flyToPos(overviewCam.pos, overviewCam.look);
}

// 舞台底图：中心亮、边缘渐隐的网格 + 环，一次画进贴图；方形边界用 destination-in 抹掉，
// 否则暗场里能看到一块明显的方形底板
function focusStageTexture(size = 1024) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const half = size / 2;
  const rg = g.createRadialGradient(half, half, size * 0.02, half, half, half);
  rg.addColorStop(0, 'rgba(28,66,82,0.44)');
  rg.addColorStop(0.42, 'rgba(11,29,40,0.26)');
  rg.addColorStop(0.74, 'rgba(5,14,21,0.10)');
  rg.addColorStop(1, 'rgba(3,8,14,0)');
  g.fillStyle = rg;
  g.fillRect(0, 0, size, size);
  const step = size / 32;
  for (let i = 0; i <= 32; i++) {
    const v = i * step;
    const major = i % 4 === 0;
    g.strokeStyle = major ? 'rgba(110,205,235,0.12)' : 'rgba(96,180,214,0.06)';
    g.lineWidth = major ? 1.4 : 1;
    g.beginPath(); g.moveTo(v, 0); g.lineTo(v, size); g.stroke();
    g.beginPath(); g.moveTo(0, v); g.lineTo(size, v); g.stroke();
  }
  for (const r of [0.19, 0.30, 0.41]) {
    g.strokeStyle = r === 0.30 ? 'rgba(84,215,240,0.18)' : 'rgba(70,185,215,0.09)';
    g.lineWidth = r === 0.30 ? 1.8 : 1.1;
    g.beginPath(); g.arc(half, half, half * r, 0, Math.PI * 2); g.stroke();
  }
  // 径向渐隐遮罩：把方形边界溶进背景
  g.globalCompositeOperation = 'destination-in';
  const mask = g.createRadialGradient(half, half, 0, half, half, half);
  mask.addColorStop(0, 'rgba(0,0,0,1)');
  mask.addColorStop(0.5, 'rgba(0,0,0,0.9)');
  mask.addColorStop(0.78, 'rgba(0,0,0,0.28)');
  mask.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = mask;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

// 暗场背景穹顶：上深下更深的竖向渐变 + 地平线一圈极淡的冷光，建筑不再贴在纯黑上
function makeFocusBackdrop(center) {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
    uniforms: {
      uTop: { value: new THREE.Color(0x0a1724) },
      uMid: { value: new THREE.Color(0x0d2230) },
      uBot: { value: new THREE.Color(0x03070d) },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uBot;
      varying vec3 vDir;
      void main() {
        float h = vDir.y;
        vec3 col = h > 0.0 ? mix(uMid, uTop, smoothstep(0.0, 0.75, h)) : mix(uMid, uBot, smoothstep(0.0, 0.35, -h));
        // 地平线薄光
        col += vec3(0.03, 0.10, 0.14) * exp(-abs(h) * 26.0);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1600, 32, 20), mat);
  mesh.position.copy(center);
  mesh.renderOrder = -20;
  mesh.frustumCulled = false;
  return mesh;
}

function makeFocusStage(bbox) {
  const cx = (bbox.min.x + bbox.max.x) / 2;
  const cz = (bbox.min.z + bbox.max.z) / 2;
  const y = bbox.min.y - 0.34;
  const size = Math.max(240, Math.max(bbox.max.x - bbox.min.x, bbox.max.z - bbox.min.z) * 2.8);
  const group = new THREE.Group();
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    new THREE.MeshBasicMaterial({
      map: focusStageTexture(), transparent: true, depthWrite: false,
      side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false,
    })
  );
  plane.rotation.x = -Math.PI / 2;
  plane.position.set(cx, y, cz);
  plane.renderOrder = -2;
  group.add(plane);
  group.add(makeFocusBackdrop(new THREE.Vector3(cx, y + 60, cz)));
  return group;
}

function enterDemo2Focus(bbox, state = demo2State) {
  if (focusState.active) return;
  if (UNITY.on) { document.getElementById('unity-layer').style.display = 'none'; unityHover(null); }
  const groups = [
    mapGroup, surroundGroup, contextRoot, realGroup, groundGroup, vignettePlane,
    devicesGroup, liveGroup, skyDome, cloudGroup, sunDisc, sunHalo, rain, snow,
  ];
  const saved = {
    groups: groups.map((g) => [g, g.visible]),
    bg: scene.background ? scene.background.clone() : null, // Unity 模式下背景置空，交给底层渲染器
    fog: { color: scene.fog.color.clone(), near: scene.fog.near, far: scene.fog.far },
    exposure: renderer.toneMappingExposure,
    dpr: renderer.getPixelRatio(),
    fov: camera.fov,
    shadow: renderer.shadowMap.enabled,
    sunShadow: sunLight.castShadow,
    sun: sunLight.intensity, hemi: hemi.intensity, fill: fillLight.intensity,
  };
  focusState.saved = saved;
  focusState.active = true;
  syncRobotXray(); // 透视模式内恢复普通深度渲染，总览 X 光关闭
  focusState.center = bbox.getCenter(new THREE.Vector3());
  for (const [g] of saved.groups) g.visible = false;
  if (scene.background) scene.background.set(0x050b14);
  else scene.background = new THREE.Color(0x050b14);
  // Unity 模式进透视前 clearAlpha=0（画布透明衬 Unity 层）：透视里 Unity 层已隐藏，
  // 必须恢复不透明清屏，否则任何一帧画空（相机 NaN/异常）都会透出页面白底 = 白屏
  renderer.setClearAlpha(1);
  scene.fog.color.set(0x050b14);
  renderer.toneMappingExposure = 0.95;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  applyRendererSize();
  renderer.shadowMap.enabled = false;
  sunLight.castShadow = false;
  camera.fov = 38;
  camera.updateProjectionMatrix();
  const stage = makeFocusStage(bbox);
  state.group.add(stage);
  focusState.stage = stage;
  // 掀顶用的裁剪面：只作用于壳体的边线（网格靠 uCutY discard），进楼先不裁
  renderer.localClippingEnabled = true;
  CUT.anim = null;
  setCutY(1e6);
  if (state.shellRef) state.shellRef.edgeMat.clippingPlanes = [CUT.plane];
  for (const h of calibHuds) h.style.display = 'none';
  updateSun();
  updateSkyFog();
}

function exitDemo2Focus() {
  if (!focusState.active) return;
  const s = focusState.saved;
  focusState.active = false;
  for (const [g, visible] of s.groups) g.visible = visible;
  if (s.bg) scene.background.copy(s.bg);
  else scene.background = null;
  if (s.fog) {
    scene.fog.color.copy(s.fog.color);
    scene.fog.near = s.fog.near;
    scene.fog.far = s.fog.far;
  }
  renderer.toneMappingExposure = s.exposure;
  renderer.setPixelRatio(s.dpr);
  applyRendererSize();
  renderer.setClearAlpha(UNITY.on ? 0 : 1); // 回 Unity 总览恢复透明清屏，精模模式保持不透明
  camera.fov = s.fov;
  camera.updateProjectionMatrix();
  renderer.shadowMap.enabled = s.shadow;
  renderer.shadowMap.needsUpdate = true;
  sunLight.castShadow = s.sunShadow;
  sunLight.intensity = s.sun;
  hemi.intensity = s.hemi;
  fillLight.intensity = s.fill;
  if (focusState.stage) {
    disposeDemoSubtree(focusState.stage);
    focusState.stage.parent?.remove(focusState.stage);
    focusState.stage = null;
  }
  if (UNITY.on) { document.getElementById('unity-layer').style.display = 'block'; unityHover(null); }
  focusState.saved = null;
  focusState.center = null;
  CUT.anim = null;
  setCutY(1e6); // 退出透视恢复整栋壳体，避免下次进来还是剖开的
  for (const h of calibHuds) h.style.display = '';
  updateSun();
  updateSkyFog();
  syncRobotXray(); // 回到总览：透明度 < 80% 时重新打开 X 光显示楼内真机
}

function addFloorPlate(n, y, loop, bbox, replace = false, state = demo2State) {
  if (state.plates.has(n)) {
    if (!replace) return;
    const old = state.plates.get(n);
    state.group.remove(old.mesh, old.edge, old.label, old.lead);
    old.mesh.geometry.dispose(); old.mesh.material.dispose();
    old.edge.geometry.dispose(); old.edge.material.dispose();
    if (old.label.material.map) old.label.material.map.dispose();
    old.label.material.dispose();
    if (old.lead) { old.lead.geometry.dispose(); old.lead.material.dispose(); }
    state.plates.delete(n);
  }
  const boxMinX = bbox.min?.x ?? bbox.minX;
  const boxMaxX = bbox.max?.x ?? bbox.maxX;
  const boxMinZ = bbox.min?.z ?? bbox.minZ;
  const boxMaxZ = bbox.max?.z ?? bbox.maxZ;
  // 截面矩形含檐口/阳台外挑，楼板每边内收 0.45m，避免高亮板从立面探出去
  const INWARD = 0.45;
  const halfW = Math.max(1, (boxMaxX - boxMinX) / 2), halfD = Math.max(1, (boxMaxZ - boxMinZ) / 2);
  const inset = Math.max(0.9, 1 - INWARD / Math.min(halfW, halfD));
  const cx0 = (boxMinX + boxMaxX) / 2;
  const cz0 = (boxMinZ + boxMaxZ) / 2;
  let shape;
  if (loop && loop.length >= 4) {
    shape = new THREE.Shape(loop.map((p) => new THREE.Vector2(
      cx0 + (p.x - cx0) * inset,
      -(cz0 + (p.z - cz0) * inset),
    )));
  } else {
    shape = new THREE.Shape([
      new THREE.Vector2(cx0 + (boxMinX - cx0) * inset, -(cz0 + (boxMinZ - cz0) * inset)),
      new THREE.Vector2(cx0 + (boxMaxX - cx0) * inset, -(cz0 + (boxMinZ - cz0) * inset)),
      new THREE.Vector2(cx0 + (boxMaxX - cx0) * inset, -(cz0 + (boxMaxZ - cz0) * inset)),
      new THREE.Vector2(cx0 + (boxMinX - cx0) * inset, -(cz0 + (boxMaxZ - cz0) * inset)),
    ]);
  }
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.14, bevelEnabled: false, steps: 1 });
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshStandardMaterial({
    color: 0x7fddff, emissive: 0x0d3a52, emissiveIntensity: 0.5,
    transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide,
    roughness: 0.3, metalness: 0.0,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = y - 0.16;
  mesh.renderOrder = 20;
  state.group.add(mesh);

  const edge = new THREE.LineSegments(
    new THREE.EdgesGeometry(geo, 25),
    new THREE.LineBasicMaterial({ color: 0x9fe9ff, transparent: true, opacity: 0.48, depthWrite: false })
  );
  edge.position.copy(mesh.position);
  edge.renderOrder = 21;
  state.group.add(edge);

  let minX = boxMinX, maxX = boxMaxX, minZ = boxMinZ, maxZ = boxMaxZ;
  if (loop) {
    minX = Math.min(...loop.map((p) => p.x)); maxX = Math.max(...loop.map((p) => p.x));
    minZ = Math.min(...loop.map((p) => p.z)); maxZ = Math.max(...loop.map((p) => p.z));
  }
  const cz = (minZ + maxZ) / 2;
  const label = makeLabel(`${n}F`, 'rgba(6,24,36,0.9)', '#a8f0ff', 0.46);
  label.position.set(minX - 3.4, y + 1.1, cz);
  label.material.depthTest = false;
  label.renderOrder = 300;
  label.visible = false;
  state.group.add(label);
  const leadGeo = new THREE.BufferGeometry();
  leadGeo.setAttribute('position', new THREE.Float32BufferAttribute([minX + 0.2, y + 0.1, cz, minX - 3.4, y + 0.95, cz], 3));
  const lead = new THREE.LineSegments(leadGeo, new THREE.LineBasicMaterial({
    color: 0x9fe8ff, transparent: true, opacity: 0.55, depthWrite: false,
  }));
  lead.renderOrder = 299;
  lead.visible = false;
  state.group.add(lead);
  state.plates.set(n, { mesh, edge, label, lead, y });
  selectFloor(state.selectedFloor, state);
}

// 只改变视觉状态（楼板/墙线/机器人/标签），取景与掀顶由 focusWhole / focusFloor 负责
function selectFloor(n, state = demo2State) {
  if (!state.plates.size) return;
  const whole = n == null;
  state.selectedFloor = whole ? null : n;
  applyFloorFocus(state, state.selectedFloor);
  applySimFloorFilter(state);
  for (const [num, p] of state.plates) {
    const on = !whole && num === n;
    // 掀顶时选中层以上的楼板不画，否则从上往下看到的是一层层天花板
    const above = !whole && num > n;
    p.mesh.visible = !above;
    p.mesh.material.opacity = whole ? 0.03 : on ? 0.16 : 0.02;
    p.mesh.material.emissiveIntensity = whole ? 0.24 : on ? 0.55 : 0.2;
    p.edge.visible = !above && (whole || on);
    p.edge.material.opacity = whole ? 0.2 : on ? 0.92 : 0.14;
    p.label.visible = on;
    if (p.lead) p.lead.visible = on;
  }
  const cur = document.getElementById('fp-current');
  if (cur) cur.textContent = whole ? '整栋' : '当前 ' + n + 'F';
}

// ---------- 透视：选中楼层的楼板脉冲 ----------
function pulseSelectedPlate(state) {
  if (!state || !state.active) return;
  const sel = state.plates.get(state.selectedFloor);
  if (!sel) return;
  const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.0022);
  sel.mesh.material.opacity = 0.15 + pulse * 0.03;
  sel.edge.material.opacity = 0.82 + pulse * 0.16;
}

// 真机信息窗：跟随标记本体，按楼栋/楼层过滤与真机可见性完全一致（不伪造数据，电量可空显示 --）
const _proj = new THREE.Vector3();
const liveInfoEls = new Map();
function makeLiveInfoWindow(mk, rid) {
  const el = document.createElement('div');
  el.className = 'sim-info';
  const head = document.createElement('div'); head.className = 'si-head';
  const nm = document.createElement('span'); nm.className = 'si-name';
  const bd = document.createElement('span'); bd.className = 'si-badge run';
  head.append(nm, bd);
  const row = document.createElement('div'); row.className = 'si-row';
  const loc = document.createElement('span'); loc.className = 'si-loc';
  const bt = document.createElement('span'); bt.className = 'si-batt';
  row.append(loc, bt);
  el.append(head, row);
  document.body.appendChild(el);
  const rec = { el, mk, nm, bd, loc, bt, rid };
  liveInfoEls.set(rid, rec);
  return rec;
}
function refreshLiveInfoWindow(rec) {
  const r = liveState.robots.get(rec.rid);
  if (!r) return;
  rec.nm.textContent = r.name || ('机器人 ' + rec.rid);
  const online = (r.state || {}).onlineStatus === 'online';
  rec.bd.textContent = robotStatusText(r);
  rec.bd.className = 'si-badge ' + (online ? ((r.state || {}).operationStatus === 'busy' ? 'run' : 'ok') : 'off');
  rec.loc.textContent = robotLocText(r) || '未定位';
  const batt = robotBattery(r);
  rec.bt.textContent = batt == null ? '电量--' : '电量' + batt + '%';
}
// 信息窗防重叠：先把所有锚点投影出来，再按固定顺序给每个窗试候选位（正上带尾巴 → 下/左/右 → 四个斜角 → 外圈），
// 取第一个不压已放置窗体、不盖住别的锚点、不出屏幕的位置；离开正上位时隐藏尾巴改画引线。
// 上一帧用过的候选位优先复用，车轻微移动时窗体不会在候选位之间来回跳。
const INFO_GAP = 12, INFO_PAD = 3, INFO_MARGIN = 6, INFO_HOT_SCALE = 1.15, INFO_HOT_R = 26;
const infoLeaderSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
infoLeaderSvg.setAttribute('class', 'info-leaders');
document.body.appendChild(infoLeaderSvg);
const infoLeaderPool = [];
let infoPointer = null;
window.addEventListener('pointermove', (e) => { infoPointer = { x: e.clientX, y: e.clientY }; }, { passive: true });
function infoCandidates(w, h, gap, up) {
  return [
    [-w / 2, -up - h], [ -w / 2, gap ], [gap, -h / 2], [-gap - w, -h / 2],
    [gap, -h - gap / 2], [-gap - w, -h - gap / 2], [gap, gap / 2], [-gap - w, gap / 2],
  ];
}
function updateRobotInfoWindows() {
  const items = [];
  for (const [rid, rec] of liveInfoEls) {
    if (projectInfoAnchor(rec.mk.obj, rec, items)) refreshLiveInfoWindow(rec);
  }
  for (const rec of simInfoEls) projectInfoAnchor(rec.g, rec, items);
  // 悬停高亮：指针落在某台车的锚点附近或它的窗体范围内 → 该窗放大（巡航时不响应，保持固定大小）
  // 拖拽相机（activePointers 非空）时也不放大：尺寸突变会让本窗和邻近窗换位跳动
  let hot = null, best = Infinity;
  if (infoPointer && !cruiseState.on && activePointers.size === 0) {
    for (const it of items) {
      const r = it.rect;
      const inside = r && infoPointer.x >= r.l && infoPointer.x <= r.r && infoPointer.y >= r.t && infoPointer.y <= r.b;
      const d = Math.hypot(infoPointer.x - it.ax, infoPointer.y - it.ay);
      if (inside || d <= INFO_HOT_R) { const score = inside ? 0 : d; if (score < best) { best = score; hot = it; } }
    }
  }
  // 先全部显示再量尺寸，避免逐个读写交错强制重排
  for (const it of items) { it.el.style.display = 'block'; it.el.classList.toggle('si-hot', it === hot); it.el.classList.toggle('si-cruise', cruiseState.on); }
  for (const it of items) { it.w = it.el.offsetWidth || 128; it.h = it.el.offsetHeight || 40; }
  const vw = window.innerWidth, vh = window.innerHeight;
  const placed = [];
  for (const it of items) {
    // 巡航：固定贴锚点正上方，不夹回屏幕边缘——机器人移出视野时窗体跟着出去，不挤在边框上
    if (cruiseState.on) {
      it.el.style.left = (it.ax - it.w / 2) + 'px';
      it.el.style.top = (it.ay - 11 - it.h) + 'px';
      it.el.classList.remove('si-offset');
      it.leader = null;
      it.cand = 0;
      continue;
    }
    const s = it === hot ? INFO_HOT_SCALE : 1;
    const w = it.w * s, h = it.h * s;
    const cands = [
      ...infoCandidates(it.w, it.h, INFO_GAP, 11),
      ...infoCandidates(it.w, it.h, INFO_GAP * 2.5, 11 + INFO_GAP * 1.5),
      ...infoCandidates(it.w, it.h, INFO_GAP * 4.5, 11 + INFO_GAP * 3),
      ...infoCandidates(it.w, it.h, INFO_GAP * 6.5, 11 + INFO_GAP * 5),
      ...infoCandidates(it.w, it.h, INFO_GAP * 9, 11 + INFO_GAP * 7),
    ];
    // 代价：压到已放置窗体的面积 ×10 + 盖住别的锚点 3000 + 被屏幕边缘推移 40 + 外圈距离（40 起每圈翻倍）；取最小者，0 即无冲突
    const cost = (rect, idx, clamped) => {
      let c = (idx >= 8 ? 40 * (1 << (Math.floor(idx / 8) - 1)) : 0) + (clamped ? 40 : 0);
      for (const p of placed) {
        const ox = Math.min(rect.r, p.r) - Math.max(rect.l, p.l), oy = Math.min(rect.b, p.b) - Math.max(rect.t, p.t);
        if (ox > INFO_PAD && oy > INFO_PAD) c += (ox - INFO_PAD) * (oy - INFO_PAD) * 10;
      }
      for (const o of items) {
        if (o !== it && o.ax > rect.l - 8 && o.ax < rect.r + 8 && o.ay > rect.t - 8 && o.ay < rect.b + 8) c += 3000;
      }
      return c;
    };
    const tryCand = (idx) => {
      const [dx, dy] = cands[idx];
      const raw = it.ax + dx, rawY = it.ay + dy;
      const left = Math.min(Math.max(raw, INFO_MARGIN), Math.max(INFO_MARGIN, vw - it.w - INFO_MARGIN));
      const top = Math.min(Math.max(rawY, INFO_MARGIN), Math.max(INFO_MARGIN, vh - it.h - INFO_MARGIN));
      const rect = { l: left - (w - it.w) / 2, t: top - (h - it.h) / 2, r: 0, b: 0 };
      rect.r = rect.l + w; rect.b = rect.t + h;
      return { rect, left, top, cost: cost(rect, idx, raw !== left || rawY !== top) };
    };
    let pick = null, pickIdx = -1;
    const prev = it.cand ?? -1;
    // 旧候选位在小额代价内就保持（容忍轻微压窗/贴边）：相机移动时逐帧代价抖动不再触发换位，
    // 候选位之间来回跳是「跳动」的主要来源
    const KEEP_COST = 60;
    if (prev >= 0 && prev < cands.length) { const c = tryCand(prev); if (c.cost <= KEEP_COST) { pick = c; pickIdx = prev; } }
    if (!pick) {
      for (let i = 0; i < cands.length; i++) {
        const c = tryCand(i);
        if (!pick || c.cost < pick.cost) { pick = c; pickIdx = i; }
        if (pick.cost === 0) break;
      }
    }
    it.cand = pickIdx;
    it.rec.cand = pickIdx;
    it.rect = it.rec.rect = pick.rect;
    it.el.style.left = pick.left + 'px';
    it.el.style.top = pick.top + 'px';
    // 只有未被屏幕边缘推过的「正上位」才保留尾巴，其余画引线
    const tail = pickIdx === 0 && pick.left === it.ax - it.w / 2 && pick.top === it.ay - 11 - it.h;
    it.el.classList.toggle('si-offset', !tail);
    placed.push(pick.rect);
    it.leader = tail ? null : { x1: it.ax, y1: it.ay, x2: Math.min(Math.max(it.ax, pick.rect.l), pick.rect.r), y2: Math.min(Math.max(it.ay, pick.rect.t), pick.rect.b) };
  }
  // 引线：从锚点连到窗体最近边
  let used = 0;
  for (const it of items) {
    if (!it.leader) continue;
    let ln = infoLeaderPool[used], dot = infoLeaderPool[used + 1];
    if (!ln) {
      ln = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      ln.setAttribute('stroke', 'rgba(143,228,255,.55)'); ln.setAttribute('stroke-width', '1');
      dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('r', '2.2'); dot.setAttribute('fill', '#8fe4ff');
      infoLeaderPool[used] = ln; infoLeaderPool[used + 1] = dot;
      infoLeaderSvg.append(ln, dot);
    }
    ln.setAttribute('x1', it.leader.x1); ln.setAttribute('y1', it.leader.y1);
    ln.setAttribute('x2', it.leader.x2); ln.setAttribute('y2', it.leader.y2);
    dot.setAttribute('cx', it.leader.x1); dot.setAttribute('cy', it.leader.y1);
    used += 2;
  }
  for (let i = 0; i < infoLeaderPool.length; i++) {
    if (i < used) infoLeaderPool[i].removeAttribute('display');
    else infoLeaderPool[i].setAttribute('display', 'none');
  }
}
function projectInfoAnchor(g, rec, items) {
  if (!g.visible) { rec.el.style.display = 'none'; return false; }
  _proj.copy(g.position); _proj.y += 2.6;
  _proj.project(camera);
  if (_proj.z > 1) { rec.el.style.display = 'none'; return false; }
  items.push({ el: rec.el, rec, ax: (_proj.x * 0.5 + 0.5) * window.innerWidth, ay: (0.5 - _proj.y * 0.5) * window.innerHeight, cand: rec.cand, rect: rec.rect });
  return true;
}

// ---------- 3D 拾取：点 2/6 号楼直接进入透视/分层 ----------
// 只对可见精模做射线检测：透视进行中、精模开关关闭、或模型未就绪时一律不响应，
// 避免命中已被隐藏的节点（隐藏对象仍在场景里，必须显式排除）。
// Unity 全楼透视（xrayAll）下也允许点楼进单楼透视：进楼后 Unity 层整个隐藏，退出时恢复。
const pickRay = new THREE.Raycaster();
const pickNdc = new THREE.Vector2();
function pickBuildingAt(clientX, clientY) {
  if (!realLoaded || focusState.active) return null;
  const targets = ['2号楼', '6号楼'].map((n) => realBuildings.get(n)).filter((g) => g && g.visible);
  if (!targets.length) return null;
  pickNdc.set((clientX / window.innerWidth) * 2 - 1, -(clientY / window.innerHeight) * 2 + 1);
  pickRay.setFromCamera(pickNdc, camera);
  for (const g of targets) if (pickRay.intersectObject(g, true).length) return g.name;
  return null;
}
const pickCanvas = renderer.domElement;
// 透视态里点中哪一层：楼板和立面都算，取离相机更近的那个。
// 只认楼板的话，整栋态下俯视时最上层楼板永远挡在最前面，点哪儿都是顶楼；
// 认立面则"点楼体哪一段高度就是哪一层"，两种情况都对得上。
function pickFloorAt(state, clientX, clientY) {
  if (!state?.plates?.size) return null;
  const name = state === demo6State ? '6号楼' : '2号楼';
  const info = floorInfoFor(name);
  if (!info) return null;
  pickNdc.set((clientX / window.innerWidth) * 2 - 1, -(clientY / window.innerHeight) * 2 + 1);
  pickRay.setFromCamera(pickNdc, camera);
  const plates = [];
  for (const [, p] of state.plates) if (p.mesh.visible) plates.push(p.mesh);
  const plateHit = plates.length ? pickRay.intersectObjects(plates, false)[0] || null : null;
  const shell = state.shellRef?.bld;
  // 掀顶后上部壳体只是被着色器丢弃，几何还在，必须按 uCutY 过滤，否则会点中看不见的楼层
  const cutY = holoMat.uniforms.uCutY.value;
  const shellHit = shell
    ? pickRay.intersectObject(shell, true).find((h) => h.object.isMesh && h.point.y <= cutY) || null
    : null;
  if (shellHit && (!plateHit || shellHit.distance <= plateHit.distance)) {
    const n = Math.floor((shellHit.point.y - info.baseY) / info.h) + 1;
    return n >= 1 && n <= Math.max(...info.floors) ? n : null;
  }
  if (plateHit) {
    for (const [n, p] of state.plates) if (p.mesh === plateHit.object) return n;
  }
  return null;
}
// 画布点击：总览态点 2/6 号楼进透视；透视态点楼板选层（再点一次 / 点空白回整栋）
function handleCanvasClick(x, y) {
  const state = demo2State.active ? demo2State : demo6State.active ? demo6State : null;
  if (state) {
    const n = pickFloorAt(state, x, y);
    if (n == null) focusWhole(state);
    else if (state.selectedFloor === n) focusWhole(state);
    else focusFloor(state, n);
    return;
  }
  if (focusState.active) return;
  const name = pickBuildingAt(x, y);
  if (name === '2号楼') startFocusDemo('2号楼', demo2State);
  else if (name === '6号楼') startFocusDemo('6号楼', demo6State);
}
// 左键同时是平移，必须把"点一下"和"拖视角"分开：位移 < 6px 且 < 500ms 才算点击
let clickMark = null;
pickCanvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || activePointers.size > 1) { clickMark = null; return; }
  clickMark = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
});
pickCanvas.addEventListener('pointerup', (e) => {
  const m = clickMark;
  clickMark = null;
  if (!m || m.id !== e.pointerId) return;
  if (Math.hypot(e.clientX - m.x, e.clientY - m.y) > 6) return;
  if (performance.now() - m.t > 1000) return; // 帧率低时 pointerup 会晚到，别把点击吞掉
  handleCanvasClick(e.clientX, e.clientY);
});
pickCanvas.addEventListener('pointercancel', () => { clickMark = null; });
let pickHoverAt = 0;
pickCanvas.addEventListener('pointermove', (e) => {
  if (e.buttons) { pickCanvas.style.cursor = ''; return; }
  const now = performance.now();
  if (now - pickHoverAt < 90) return; // 悬停检测限频，鼠标移动时不必每次都打射线
  pickHoverAt = now;
  const state = demo2State.active ? demo2State : demo6State.active ? demo6State : null;
  if (state) pickCanvas.style.cursor = pickFloorAt(state, e.clientX, e.clientY) != null ? 'pointer' : '';
  else if (focusState.active) pickCanvas.style.cursor = '';
  else {
    const hit = pickBuildingAt(e.clientX, e.clientY);
    pickCanvas.style.cursor = hit ? 'pointer' : '';
    if (UNITY.on && !xrayAll) unityHover(hit);
  }
});
// 指针移到面板/图表等覆盖层上时 canvas 收不到 pointermove，必须在这里清掉手型光标
pickCanvas.addEventListener('pointerleave', () => { pickCanvas.style.cursor = ''; unityHover(null); infoPointer = null; });

// ---------- 楼层平面图侧栏（2D 平面 + 机器人点位，点击定位到 3D） ----------
const fpState = {
  building: null,
  center: { x: 0, z: 0 },
  bounds: null,
  floors: [], // [{ n, lines:[[x1,z1,x2,z2],...], shafts:[{x,z}] }]
  cur: 0,
  userPicked: false,
  hidden: false,
  lastDraw: 0,
  zoom: 1,
  panX: 0,
  panY: 0,
};
let fpChartsPrev = null;
function fpHideCharts() {
  const panel = $('charts-panel');
  fpChartsPrev = panel.classList.contains('show');
  if (fpChartsPrev) {
    panel.classList.remove('show');
    $('charts-left').classList.remove('show');
    $('hide-left-btn').classList.add('collapsed');
    $('hide-right-btn').classList.add('collapsed');
  }
}
function fpRestoreCharts() {
  if (fpChartsPrev) {
    $('charts-panel').classList.add('show');
    $('charts-left').classList.add('show');
    $('hide-left-btn').classList.remove('collapsed');
    $('hide-right-btn').classList.remove('collapsed');
    fpChartsPrev = null;
  }
}
function fpOpen(building) {
  fpState.building = building;
  fpState.floors = [];
  fpState.bounds = null;
  fpState.cur = -1; // 进透视先看整栋，平面图等用户选层再画
  fpState.userPicked = false;
  fpState.hidden = false;
  fpState.lastDraw = 0;
  fpState.zoom = 1;
  fpState.panX = 0;
  fpState.panY = 0;
  $('fp-title').textContent = building;
  $('fp-current').textContent = '整栋';
  $('floor-plan').classList.add('show');
  fpHideCharts();
  fpDraw(true);
}
function fpClose() {
  $('floor-plan').classList.remove('show');
  fpState.building = null;
  fpState.floors = [];
  fpState.bounds = null;
  fpState.cur = -1;
  fpState.userPicked = false;
  fpRestoreCharts();
}
function openFloorPlan(building) { fpOpen(building); }
function closeFloorPlan() { fpClose(); }
function fpPickFloor(n) {
  const state = demo2State.active ? demo2State : demo6State.active ? demo6State : null;
  if (!state) return;
  if (state.selectedFloor === n) focusWhole(state);
  else focusFloor(state, n);
}
function fpAddCadFloor(building, n, segs, b, labels) {
  if (fpState.building !== building) return;
  // 没给包围盒就按线段自己算：否则面板永远停在"等待楼层数据…"，画不出平面
  if (!b && segs && segs.length) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x1, z1, x2, z2] of segs) {
      if (x1 < minX) minX = x1; if (x1 > maxX) maxX = x1;
      if (x2 < minX) minX = x2; if (x2 > maxX) maxX = x2;
      if (z1 < minZ) minZ = z1; if (z1 > maxZ) maxZ = z1;
      if (z2 < minZ) minZ = z2; if (z2 > maxZ) maxZ = z2;
    }
    b = { minX, maxX, minZ, maxZ };
  }
  if (b) {
    if (!fpState.bounds) {
      fpState.bounds = { ...b };
      fpState.center = { x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 };
    } else {
      fpState.bounds.minX = Math.min(fpState.bounds.minX, b.minX);
      fpState.bounds.maxX = Math.max(fpState.bounds.maxX, b.maxX);
      fpState.bounds.minZ = Math.min(fpState.bounds.minZ, b.minZ);
      fpState.bounds.maxZ = Math.max(fpState.bounds.maxZ, b.maxZ);
    }
  }
  if (!fpState.floors.some((f) => f.n === n)) {
    fpState.floors.push({ n, lines: segs, shafts: [], shaftRects: [], labels });
    fpState.floors.sort((a, b2) => a.n - b2.n);
    // 不再自动选中楼层：透视进来先看整栋，选层由用户点
  } else {
    const f = fpState.floors.find((x) => x.n === n);
    f.lines = segs;
    f.labels = labels;
  }
  buildFloorChips();
}
function fpEnsureFloor(n) {
  if (fpState.floors.some((f) => f.n === n)) return;
  fpState.floors.push({ n, lines: [], shafts: [], shaftRects: [] });
  fpState.floors.sort((a, b) => a.n - b.n);
  buildFloorChips();
}
function buildFloorChips() {
  const wrap = $('fp-floors');
  wrap.innerHTML = '';
  fpState.floors.forEach((f, i) => {
    const el = document.createElement('button');
    el.className = 'fp-flr' + (i === fpState.cur ? ' on' : '');
    el.dataset.n = f.n;
    el.innerHTML = f.n + 'F<span class="rd"></span>';
    el.onclick = () => {
      const state = demo2State.active ? demo2State : demo6State.active ? demo6State : null;
      if (!state) return;
      fpState.zoom = 1; fpState.panX = 0; fpState.panY = 0;
      // 再点一次当前层 = 收回整栋
      if (state.selectedFloor === f.n) focusWhole(state);
      else focusFloor(state, f.n);
    };
    wrap.appendChild(el);
  });
}
function fpCollectRobots() {
  const out = [];
  const bname = fpState.building;
  for (const [rid, mk] of liveMarkers) {
    if (!mk.obj.visible) continue;
    const r = liveState.robots.get(rid);
    const loc = r && readyPose(r);
    if (!loc) continue;
    const floor = liveState.floors.get(loc.sceneId + '/' + loc.floorKey);
    if (!floor || floor.buildingName !== bname) continue;
    out.push({
      x: mk.obj.position.x, z: mk.obj.position.z, y: mk.obj.position.y,
      floor: floor.floorNumber || 0,
      label: ((r.name || r.robotId || rid) + '').slice(0, 12),
      kind: 'live',
    });
  }
  // 模拟机器人（设置里打开才存在）：和真机同口径，按楼栋 + 当前可见性进清单
  const simSets = [simState.xray.robots, demo2State.sims, demo6State.sims];
  for (const set of simSets) {
    for (const r of set || []) {
      const o = r.mk && r.mk.obj;
      if (!o || !o.visible || r.building !== bname) continue;
      out.push({ x: o.position.x, z: o.position.z, y: o.position.y, floor: r.floor || 0, label: (r.name || '模拟机器人').slice(0, 12), kind: 'sim' });
    }
  }
  return out;
}
function fpXform() {
  const b = fpState.bounds;
  const cv = $('fp-canvas');
  const W = cv.width, H = cv.height;
  if (!b) return null;
  const z = fpState.zoom || 1;
  const s = Math.min(W / (b.maxX - b.minX), H / (b.maxZ - b.minZ)) * 0.92 * z;
  const ox = (W - (b.maxX - b.minX) * s) / 2 + (fpState.panX || 0);
  const oy = (H - (b.maxZ - b.minZ) * s) / 2 + (fpState.panY || 0);
  return {
    s, ox, oy,
    X: (x) => (x - b.minX) * s + ox,
    Y: (z) => (z - b.minZ) * s + oy,
    invX: (px) => (px - ox) / s + b.minX,
    invZ: (py) => (py - oy) / s + b.minZ,
  };
}
function fpDraw(force) {
  const now = performance.now();
  if (!force && now - fpState.lastDraw < 120) return;
  fpState.lastDraw = now;
  const cv = $('fp-canvas'), ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(8,16,30,0.88)';
  ctx.fillRect(0, 0, W, H);
  const all = fpCollectRobots();
  for (const r of all) fpEnsureFloor(r.floor);
  const hasSet = new Set(all.map((r) => r.floor));
  document.querySelectorAll('.fp-flr').forEach((el) => el.classList.toggle('has', hasSet.has(+el.dataset.n || null)));
  if (!fpState.bounds || !fpState.floors.length) {
    ctx.fillStyle = '#5b7a95';
    ctx.font = '13px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('等待楼层数据…', W / 2, H / 2);
    return;
  }
  const xf = fpXform();
  ctx.strokeStyle = 'rgba(127,212,255,.07)';
  ctx.lineWidth = 1;
  for (let gx = 20; gx < W; gx += 20) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, H); ctx.stroke(); }
  for (let gy = 20; gy < H; gy += 20) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke(); }
  const fl = fpState.floors[fpState.cur];
  if (!fl) {
    ctx.fillStyle = '#5b7a95';
    ctx.font = '13px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('选择楼层查看平面', W / 2, H / 2);
    // 整栋模式也要列机器人，否则站在整栋视角看不到楼里有哪些车
    fpRenderRobotList(all, true);
    return;
  }
  ctx.strokeStyle = 'rgba(140,220,255,.6)';
  ctx.lineWidth = 1.6;
  for (const [x1, z1, x2, z2] of fl.lines) {
    ctx.beginPath();
    ctx.moveTo(xf.X(x1), xf.Y(z1));
    ctx.lineTo(xf.X(x2), xf.Y(z2));
    ctx.stroke();
  }
  for (const r of fl.shaftRects || []) {
    ctx.strokeStyle = 'rgba(127,178,217,.5)';
    ctx.beginPath();
    ctx.moveTo(xf.X(r[0]), xf.Y(r[1]));
    ctx.lineTo(xf.X(r[2]), xf.Y(r[3]));
    ctx.stroke();
    ctx.strokeStyle = 'rgba(140,220,255,.6)';
  }
  ctx.font = '20px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const l of fl.labels || []) {
    const px = xf.X(l.x), py = xf.Y(l.z);
    const w = ctx.measureText(l.t).width + 12;
    ctx.fillStyle = 'rgba(8,16,30,0.8)';
    ctx.fillRect(px - w / 2, py - 11, w, 22);
    ctx.fillStyle = '#cfeeff';
    ctx.fillText(l.t, px, py);
  }
  const cur = all.filter((r) => r.floor === fl.n);
  for (const r of cur) {
    const px = xf.X(r.x), py = xf.Y(r.z);
    const col = r.kind === 'sim' ? '77,195,255' : '76,217,138';
    const grd = ctx.createRadialGradient(px, py, 0, px, py, 9);
    grd.addColorStop(0, `rgba(${col},0.9)`);
    grd.addColorStop(0.5, `rgba(${col},0.3)`);
    grd.addColorStop(1, `rgba(${col},0)`);
    ctx.fillStyle = grd;
    ctx.beginPath();
    ctx.arc(px, py, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(px, py, 2.6, 0, Math.PI * 2);
    ctx.fill();
  }
  fpRenderRobotList(cur, false);
}
// 平面图右侧的机器人清单：整栋模式下列出全部，选层后只列该层
function fpRenderRobotList(list, whole) {
  const listEl = $('fp-robots');
  listEl.innerHTML = '';
  if (!list.length) {
    const d = document.createElement('div');
    d.className = 'empty';
    d.textContent = whole ? '整栋暂无机器人' : '当前楼层暂无机器人';
    listEl.appendChild(d);
    return;
  }
  for (const r of list) {
    const row = document.createElement('div');
    row.className = 'fr';
    const dot = document.createElement('i');
    dot.className = 'dot ' + r.kind;
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = r.label;
    const flEl = document.createElement('span');
    flEl.textContent = r.floor + 'F';
    row.appendChild(dot);
    row.appendChild(nm);
    row.appendChild(flEl);
    row.onclick = () => fpFly(r);
    listEl.appendChild(row);
  }
}
function fpFly(r) {
  const c = fpState.center || { x: 0, z: 0 };
  let dx = r.x - c.x, dz = r.z - c.z;
  const d = Math.hypot(dx, dz);
  if (d < 2) { dx = 0.7; dz = 0.7; } else { dx /= d; dz /= d; }
  flyToPos(
    new THREE.Vector3(r.x + dx * 24, Math.max(r.y + 15, 24), r.z + dz * 24),
    new THREE.Vector3(r.x, r.y, r.z)
  );
}
$('fp-close').onclick = () => { fpState.hidden = true; $('floor-plan').classList.remove('show'); };
// 调试钩子：隐藏标签页 rAF 节流时可用 window.__dt.fpDraw(true) 手动刷新平面图
window.__dt = {
  fpDraw, fpCollectRobots, fpState,
  get BEACONS() { return BEACONS; },
  get holoMat() { return holoMat; },
  get camera() { return camera; },
  get controls() { return controls; },
  get cruise() { return cruiseState; },
  stopCruise,
  get UNITY() { return UNITY; },
  get flyTarget() { return flyTarget; },
  get renderer() { return renderer; },
  get scene() { return scene; },
  get THREE() { return THREE; },
  get liveState() { return liveState; },
  get liveMarkers() { return liveMarkers; },
  get demo2State() { return demo2State; },
  get demo6State() { return demo6State; },
  startFocusDemo, stopFocusDemo, focusFloor, focusWhole,
  get simState() { return simState; },
  cadPlanFor, floorInfoFor, modelBandFrame, floorFrame, calibrateBuilding, FLOOR_FIT,
  liveFloorFrame, cadPlanSync, stableBand, prepareShell, focusVeil,
  refreshLiveMarkers, buildingTransformFor,
  setHour(h) {
    timeState.hour = h;
    timeState.playing = false;
    syncTimeUI();
    updateSun();
    updateSkyFog();
    updateCloudLook();
    const night = THREE.MathUtils.clamp(-sunElvAt(timeState.hour) * 2.2, 0, 1);
    for (const m of cityMats) m.emissiveIntensity = (m.userData.emissiveBase || 0) + night * (m.userData.nightGain || 1);
    if (aviationMat) aviationMat.opacity = night * 0.8;
    if (lampMat) lampMat.emissiveIntensity = 0.06 + night * 3.2;
    if (lampGlowMat) lampGlowMat.opacity = night * 0.78;
  },
  updateRobotInfoWindows,
};
// 平面图交互：滚轮缩放（围绕中心）、拖动平移、点击定位机器人
let fpDrag = null, fpDragMoved = false;
$('fp-canvas').addEventListener('wheel', (e) => {
  e.preventDefault();
  if (!fpState.bounds) return;
  const f = e.deltaY < 0 ? 1.15 : 1 / 1.15;
  fpState.zoom = Math.min(4, Math.max(0.6, (fpState.zoom || 1) * f));
  fpDraw(true);
}, { passive: false });
$('fp-canvas').addEventListener('pointerdown', (e) => {
  if (!fpState.bounds) return;
  fpDrag = { x: e.offsetX, y: e.offsetY };
  fpDragMoved = false;
  $('fp-canvas').setPointerCapture(e.pointerId);
});
$('fp-canvas').addEventListener('pointermove', (e) => {
  if (!fpDrag) return;
  const dx = e.offsetX - fpDrag.x, dy = e.offsetY - fpDrag.y;
  if (Math.hypot(dx, dy) > 3) fpDragMoved = true;
  if (fpDragMoved) {
    fpState.panX += dx;
    fpState.panY += dy;
    fpDrag.x = e.offsetX;
    fpDrag.y = e.offsetY;
    fpDraw(true);
  }
});
$('fp-canvas').addEventListener('pointerup', () => { fpDrag = null; });
$('fp-canvas').onclick = (e) => {
  if (fpDragMoved) { fpDragMoved = false; return; }
  if (!fpState.bounds || !fpState.floors.length) return;
  const xf = fpXform();
  const cv = e.target;
  const rect = cv.getBoundingClientRect();
  const mx = (e.clientX - rect.left) * (cv.width / rect.width);
  const my = (e.clientY - rect.top) * (cv.height / rect.height);
  const fl = fpState.floors[fpState.cur];
  if (!fl) return;
  const cur = fpCollectRobots().filter((r) => r.floor === fl.n);
  let best = null, bestD = 16;
  for (const r of cur) {
    const d2 = Math.hypot(xf.X(r.x) - mx, xf.Y(r.z) - my);
    if (d2 < bestD) { bestD = d2; best = r; }
  }
  if (best) {
    // 点击机器人只定位飞行，不切换楼层：fpPickFloor 的「再点当前层回整栋」会清掉平面图圆点
    fpFly(best);
  }
};

// 记住左侧视图开关：刷新后保持上次的选择（整体/周边/底图）
const VIEW_KEYS = ['tg-real', 'tg-tex', 'tg-water', 'tg-road', 'tg-viaduct', 'tg-green', 'tg-bridge', 'tg-landmark', 'tg-poi', 'tg-surround', 'tg-map'];
const VIEW_ORDER = ['tg-tex', 'tg-water', 'tg-road', 'tg-viaduct', 'tg-green', 'tg-bridge', 'tg-landmark', 'tg-poi', 'tg-surround', 'tg-map', 'tg-real'];
document.querySelector('.toggles')?.addEventListener('change', (e) => {
  if (!e.target.id || !VIEW_KEYS.includes(e.target.id)) return;
  const state = {};
  for (const id of VIEW_KEYS) state[id] = $(id).checked;
  try { localStorage.setItem('dt.view.v3', JSON.stringify(state)); } catch { /* 隐私模式忽略 */ }
});
try {
  const savedView = JSON.parse(localStorage.getItem('dt.view.v3') || 'null');
  if (savedView) {
    setTimeout(() => {
      for (const id of VIEW_ORDER) {
        if (!(id in savedView)) continue;
        const el = $(id);
        if (!el || el.checked === savedView[id]) continue;
        el.checked = savedView[id];
        el.dispatchEvent(new Event('change'));
      }
    }, 0);
  }
} catch { /* 忽略损坏的本地状态 */ }

// ---------- 渲染循环 ----------
const labelWorld = new THREE.Vector3();
function updateLabelLOD() {
  const check = (group, limits) => {
    if (!group.visible) return;
    for (const sp of group.children) {
      labelWorld.set(sp.position.x, sp.position.y, sp.position.z).applyMatrix4(contextRoot.matrixWorld);
      const d = labelWorld.distanceTo(camera.position);
      sp.visible = d < (limits[sp.userData.kind] ?? limits.default);
    }
  };
  check(contextLabelGroup, { default: 1200, water: 1400, viaduct: 1000, park: 1000 });
  check(poiLabelGroup, { default: 950, road: 700, poi: 950 });
}
const timer = new THREE.Timer();

// ---------- Unity WebGL 高保真总览（底层画面）+ three.js 叠加层 ----------
// 分工：Unity 只负责建筑/环境的画面；机器人、标签、拾取、透视仍在 three.js。
// 相机以我们为准——Unity 没有读机位的接口，只能每帧把绝对值 SetCameraPose 下发。
// 渲染方式由访问路径决定（同一份页面，两个入口）：
//   /digital-twin/unity → Unity 高保真底图（建筑/环境由 Unity 渲染，机器人/标签/透视在 three.js 叠加层）
//   /digital-twin/glb   → three.js 精模（不下载 Unity 包）
//   /digital-twin/      → 默认走 Unity；?gl 也能临时回退精模
const ROUTE_MODE = (location.pathname.match(/\/digital-twin\/(unity|glb)\b/) || [])[1] || null;
const UNITY_AUTO = ROUTE_MODE ? ROUTE_MODE === 'unity' : !new URLSearchParams(location.search).has('gl');
const UNITY_FOV = 60; // Unity 主相机垂直视野
const UNITY_BUILD = '/digital-twin/webgl/SmartHospital/Build/';
const UNITY_ROOT = '/digital-twin/webgl/SmartHospital/';
const UNITY = {
  on: false, ready: false, loading: false, instance: null, pending: null,
  lastPush: 0, occluder: [], hiddenChildren: null, saved: null,
  // 我们的世界 → Unity 世界：先绕 Y 旋转 + 缩放，再平移；两侧 Z 轴相反（是镜像，不是纯旋转），
  // 所以变换写成 ux = tx + s(cos·x + sin·z)、uz = tz + s(sin·x − cos·z)。
  // 数值由新文档里 12 栋楼的 Unity 世界坐标和我们模型里同名楼栋的包围盒中心最小二乘解出：
  // 10 栋楼残差 ≤1.15 m，比例 0.99893（1:1），高度差 +0.11 m。
  // 用文档初始机位验证：反解回我们世界 (-18.0, 106.5, 168.0)，朝向 yaw 158.7°，
  // 正向变换回去正好等于文档的 {x:76.3, z:194.7, h:106.5, yaw:-172.678}，闭合。
  calib: { s: 0.99893, rotDeg: -166.0052, x: 99.4372, z: 28.4734, y: 0.41 },
  lastTimePush: 0, lastHour: -1, lastWeather: null, occluderDepthOff: false,
};
try {
  const c = JSON.parse(localStorage.getItem('dt.unity.calib.v2') || 'null');
  if (c) Object.assign(UNITY.calib, c);
} catch { /* 忽略损坏值 */ }

function worldToUnity(x, z) {
  const a = (UNITY.calib.rotDeg * Math.PI) / 180, s = UNITY.calib.s;
  const ca = Math.cos(a), sa = Math.sin(a);
  return [UNITY.calib.x + s * (ca * x + sa * z), UNITY.calib.z + s * (sa * x - ca * z)];
}

// 我们的相机 → Unity 的 {x,z,height,yaw,pitch}
function unityPose() {
  const cam = camera, t = controls.target;
  const dx = t.x - cam.position.x, dy = t.y - cam.position.y, dz = t.z - cam.position.z;
  const horiz = Math.hypot(dx, dz) || 1e-6;
  const [ux, uz] = worldToUnity(cam.position.x, cam.position.z);
  // 朝向同样要过镜像+旋转，不能只加旋转角（Z 轴是反的，只加角会左右颠倒）
  const a = (UNITY.calib.rotDeg * Math.PI) / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  const fx = ca * dx + sa * dz, fz = sa * dx - ca * dz;
  let yaw = (Math.atan2(fx, fz) * 180) / Math.PI;
  yaw = ((yaw + 180) % 360 + 360) % 360 - 180; // 归一化到 (-180,180]
  return {
    x: +ux.toFixed(2),
    z: +uz.toFixed(2),
    height: +(cam.position.y * UNITY.calib.s + UNITY.calib.y).toFixed(2),
    yaw: +yaw.toFixed(3),
    pitch: +((Math.atan2(-dy, horiz) * 180) / Math.PI).toFixed(3),
  };
}

// 剩余时间估算：用最近几秒的进度增速做指数平滑，避免进度跳变导致数字乱跳
const unityEta = { lastP: 0, lastT: 0, rate: 0 };
function setUnityProgress(p, final) {
  const bar = document.getElementById('unity-bar');
  const pct = document.getElementById('unity-pct');
  const eta = document.getElementById('unity-eta');
  const v = final ? 1 : Math.min(p, 0.97);   // 加载阶段封顶 97%，真正揭幕时再打满
  if (bar) bar.style.width = (v * 100).toFixed(0) + '%';
  if (pct) pct.textContent = (v * 100).toFixed(0) + '%';

  const now = performance.now();
  if (p > 0.02 && unityEta.lastT && now - unityEta.lastT > 250) {
    const dt = (now - unityEta.lastT) / 1000;
    const inst = (p - unityEta.lastP) / dt;
    if (inst > 0) unityEta.rate = unityEta.rate ? unityEta.rate * 0.75 + inst * 0.25 : inst;
  }
  unityEta.lastP = p;
  unityEta.lastT = now;
  if (!eta) return;
  if (final) { eta.textContent = ''; return; }
  if (p < 0.03) { eta.textContent = ' · 正在准备…'; return; }
  if (p >= 0.9) { eta.textContent = ' · 正在初始化引擎…'; return; }
  if (unityEta.rate > 0.002 && p < 0.95) {
    const secs = Math.min(600, Math.max(1, Math.round((0.97 - p) / unityEta.rate)));
    eta.textContent = secs > 60
      ? ` · 预计剩余 ${Math.floor(secs / 60)} 分 ${secs % 60} 秒`
      : ` · 预计剩余 ${secs} 秒`;
  } else {
    eta.textContent = '';
  }
}

function ensureUnity() {
  if (UNITY.instance) return Promise.resolve(UNITY.instance);
  if (UNITY.pending) return UNITY.pending;
  UNITY.pending = (async () => {
    // 构建版本号（build.json 由 precompress.js 生成）：URL 带上 ?v=<hash> 后，
    // 服务端对这些文件返回 immutable 长缓存 —— 浏览器会真正落盘，换包时版本变、URL 变，自动失效。
    let ver = '';
    try {
      const r = await fetch(UNITY_BUILD + 'build.json', { cache: 'no-cache' });
      if (r.ok) ver = (await r.json()).version || '';
    } catch (_) { /* 没有清单就退回原来的协商缓存 */ }
    const q = ver ? '?v=' + ver : '';
    // 必须是绝对 URL：Unity 自带的 IndexedDB 缓存只在 url.match("^https?://") 时才启用，
    // 传相对路径的话 123MB 的 .data 每次刷新都会重新下载（浏览器 HTTP 缓存也不收这么大的条目）。
    const ABS = new URL(UNITY_BUILD, location.href).href;
    return new Promise((resolve, reject) => {
    const canvas = document.getElementById('unity-canvas');
    const s = document.createElement('script');
    s.src = ABS + 'SmartHospital.loader.js' + q;
    s.onload = async () => {
      try {
        const inst = await window.createUnityInstance(canvas, {
          dataUrl: ABS + 'SmartHospital.data' + q,
          frameworkUrl: ABS + 'SmartHospital.framework.js' + q,
          codeUrl: ABS + 'SmartHospital.wasm' + q,
          streamingAssetsUrl: new URL(UNITY_ROOT + 'StreamingAssets', location.href).href,
          companyName: 'DefaultCompany',
          productName: 'SmartHospital',
          productVersion: '0.1',
          // Retina 上必须按物理像素画，否则 1x 缓冲被浏览器放大 = 整屏发糊（"失真"的来源）。
          // 性能不够时用「画质」档位降：中 0.85 / 低 0.7，走的是 CSS 盒子缩放，不改这里。
          devicePixelRatio: Math.min(window.devicePixelRatio || 1, 2),
        }, (p) => setUnityProgress(p));
        UNITY.instance = inst;
        UNITY.ready = true;
        resolve(inst);
      } catch (e) { reject(e); }
    };
    s.onerror = () => reject(new Error('Unity loader 加载失败'));
    document.body.appendChild(s);
    });
  })();
  return UNITY.pending;
}

// 进入/退出 Unity 模式时的场景切换：隐藏自有世界层，只留建筑做深度遮挡 + 机器人层
const UNITY_HIDE_GROUPS = () => [mapGroup, surroundGroup, contextRoot, groundGroup, vignettePlane,
  devicesGroup, skyDome, cloudGroup, sunDisc, sunHalo, rain, snow].filter(Boolean);

// 总览里鼠标悬停楼栋 → 让 Unity 把那栋楼变半透明（选中的一定是当前楼栋，切走会还原）
let unityHoverName = null;
function unityHover(name) {
  if (!UNITY.on || !UNITY.ready || !UNITY.instance) return;
  if (name === unityHoverName) return;
  unityHoverName = name;
  try {
    if (name) {
      const id = (String(name).match(/^(\d+)号楼/) || [])[1];
      if (!id) return;
      UNITY.instance.SendMessage('Main Camera', 'SetBuildingOpacity', 0.35);
      UNITY.instance.SendMessage('Main Camera', 'SelectBuilding', id);
    } else {
      UNITY.instance.SendMessage('Main Camera', 'ClearBuilding');
    }
  } catch (e) { /* 实例销毁中 */ }
}

// 后期曝光：Unity 场景默认 0.5 EV，实测偏灰，这里默认 +0.75 EV，可在设置里微调
const UNITY_EV_DEFAULT = 0.25;
// 曝光值缓存：之前每帧都读 localStorage（同步调用，几十微秒到毫秒级），改成只在改动时读一次
const UNITY_EV = {
  value: (() => { try { const v = localStorage.getItem('dt.unity.ev.v2'); return v == null ? UNITY_EV_DEFAULT : +v; } catch { return UNITY_EV_DEFAULT; } })(),
};
function pushUnityExposure(force) {
  if (!UNITY.on || !UNITY.ready || !UNITY.instance) return;
  const ev = UNITY_EV.value;
  if (!force && UNITY.lastEv === ev) return;
  UNITY.lastEv = ev;
  try { UNITY.instance.SendMessage('Main Camera', 'SetPostExposure', ev); } catch (e) { /* 实例销毁中 */ }
}

const evSlider = $('unity-ev'), evVal = $('unity-ev-val');
function syncEvUI() {
  if (!evSlider) return;
  const ev = UNITY_EV.value;
  evSlider.value = String(Math.round(ev * 100));
  evVal.textContent = (ev >= 0 ? '+' : '') + ev.toFixed(2);
}
if (evSlider) {
  evSlider.oninput = () => {
    const ev = +evSlider.value / 100;
    evVal.textContent = (ev >= 0 ? '+' : '') + ev.toFixed(2);
    UNITY_EV.value = ev;
    try { localStorage.setItem('dt.unity.ev.v2', String(ev)); } catch (_) {}
    pushUnityExposure(true);
  };
  syncEvUI();
}
// 楼栋在 Unity 模式下只写深度：机器人/标签会被楼体挡住，但楼本身交给 Unity 画。
// 景观/树是异步补进来的，进模式之后才挂到 realGroup，所以每帧兜底扫一遍，
// 否则后加载的 glb 会直接盖在 Unity 画面上（看起来就像"没换成 Unity"）。
let occluderScanAt = 0, occluderScans = 0;
function refreshUnityOccluders() {
  if (!UNITY_ACTIVE) return;
  const seen = new Set();
  for (const [m] of UNITY.occluder) seen.add(m.uuid);
  realGroup.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (seen.has(m.uuid)) continue;
      seen.add(m.uuid);
      UNITY.occluder.push([m, m.colorWrite, m.depthWrite]);
      m.colorWrite = false;
      m.depthWrite = !UNITY.occluderDepthOff; // 透视时不写深度，机器人才能透出来
    }
  });
}

function unitySceneTake(on) {
  UNITY_ACTIVE = on;
  if (on) {
    if (UNITY.saved) return;
    UNITY.saved = {
      groups: UNITY_HIDE_GROUPS().map((g) => [g, g.visible]),
      bg: scene.background,
      shadow: renderer.shadowMap.enabled,
      exposure: renderer.toneMappingExposure,
      fov: camera.fov,
      pr: renderer.getPixelRatio(),
    };
    if (UNITY.saved.pr !== 1) { renderer.setPixelRatio(1); }
    // Unity 主相机是 60° 垂直视野（场景默认），我们这边是 50°。
    // 视野不一致时同一栋楼在两层画面里大小不同，叠加永远对不上，必须对齐。
    camera.fov = UNITY_FOV;
    camera.updateProjectionMatrix();
    for (const [g] of UNITY.saved.groups) g.visible = false;
    // 树木/地面/公园景观在 Unity 画面里已经有了，关掉省性能；楼栋保留当遮挡代理
    UNITY.hiddenChildren = [];
    for (const n of ['树木', '地面景观', '公园景观']) {
      const o = scene.getObjectByName(n);
      if (o) { UNITY.hiddenChildren.push([o, o.visible]); o.visible = false; }
    }
    realGroup.visible = true;
    refreshUnityOccluders();
    liveGroup.visible = true;
    scene.background = null;
    renderer.setClearAlpha(0);
    renderer.shadowMap.enabled = false;
  } else {
    if (!UNITY.saved) return;
    for (const [m, cw, dw] of UNITY.occluder) { m.colorWrite = cw; m.depthWrite = dw; }
    UNITY.occluder.length = 0;
    for (const [o, v] of UNITY.hiddenChildren || []) o.visible = v;
    UNITY.hiddenChildren = null;
    for (const [g, v] of UNITY.saved.groups) g.visible = v;
    realGroup.visible = true;      // 按需渲染可能把它关掉过，退出时还原
    if (camera.fov !== UNITY.saved.fov) { camera.fov = UNITY.saved.fov; camera.updateProjectionMatrix(); }
    if (UNITY.saved.pr && renderer.getPixelRatio() !== UNITY.saved.pr) renderer.setPixelRatio(UNITY.saved.pr);
    scene.background = UNITY.saved.bg;
    renderer.setClearAlpha(1);
    renderer.shadowMap.enabled = UNITY.saved.shadow;
    UNITY.saved = null;
  }
}

// 高保真渲染分辨率：Unity 的 WebGL 渲染跑在主线程，降分辨率是唯一有效的手柄。
// 做法是把 canvas 的 CSS 盒子缩到 k，再 transform 拉回全屏——Unity 按 clientWidth 建后备缓冲。
function setUnityRenderScale(k) {
  const c = document.getElementById('unity-canvas');
  if (!c) return;
  if (!(k > 0) || k >= 0.999) {
    for (const p of ['width', 'height', 'position', 'left', 'top', 'transform']) c.style.removeProperty(p);
  } else {
    c.style.setProperty('width', (k * 100) + '%', 'important');
    c.style.setProperty('height', (k * 100) + '%', 'important');
    c.style.setProperty('position', 'absolute', 'important');
    c.style.setProperty('left', '50%', 'important');
    c.style.setProperty('top', '50%', 'important');
    c.style.setProperty('transform', `translate(-50%, -50%) scale(${(1 / k).toFixed(4)})`, 'important');
  }
  window.dispatchEvent(new Event('resize'));
}

async function enterUnity() {
  if (UNITY.on) return;
  const layer = document.getElementById('unity-layer');
  const prog = document.getElementById('unity-progress');
  unitySceneTake(true);
  layer.style.display = 'block';
  document.getElementById('unity-vignette').style.display = 'block';
  UNITY.on = true;
  // 退出再进入时遮挡代理是空的：不重新扫一遍的话自有楼栋会直接盖在 Unity 画面上
  occluderScans = 0;
  refreshUnityOccluders();
  if (!UNITY.ready) {
    UNITY_LOADING = true;
    stopCruise();
    unityEta.rate = 0; unityEta.lastT = 0;   // 新一轮加载，重新估算
    prog.classList.add('show');
    setUnityProgress(0, false);
  }
  try {
    await ensureUnity();
    UNITY_LOADING = false;
    // Unity 起来后先别急着揭幕：等它真正出画（首帧着色器编译 + 我们的遮挡层应用完），
    // 再让 Unity 层淡入、遮罩同步淡出，避免看到 Unity 自己的启动 logo/黑屏
    refreshUnityOccluders();
    setTimeout(() => {
      if (!UNITY.on) return;
      setUnityProgress(1, true);
      layer.classList.add('show');
      // 揭幕这一刻再补一次 resize：Unity 的绘制缓冲是按 canvas 的 clientWidth 建的，
      // 万一它初始化时窗口尺寸还没稳定，这一步能保证画布铺满而不是缩在中间
      window.dispatchEvent(new Event('resize'));
      prog.classList.add('fade');
      setTimeout(() => { prog.classList.remove('show', 'fade'); }, 900);
    }, 2500);
    initUnityCameraLimits();
    pushHangzhouOpacity();
    setUnityRenderScale(UNITY_SCALE[QUALITY.value] ?? 1);
    pushUnityPose(true);
    pushUnityTime(true);
    pushUnityWeather(true);
    pushUnityExposure(true);
    syncUnityButton();
    syncTuneLock();
  } catch (e) {
    console.warn('[Unity] 加载失败，回退到 three.js 实时渲染', e);
    prog.classList.remove('show');
    exitUnity();
    const t = document.createElement('div');
    t.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:35;background:rgba(80,20,20,.9);color:#ffd9d9;font-size:12px;padding:6px 16px;border-radius:14px;pointer-events:none';
    t.textContent = '高保真场景加载失败，已回退实时渲染';
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 4500);
  }
}

function exitUnity() {
  if (!UNITY.on) return;
  if (xrayAll) {
    xrayAll = false;
    sendUnity('Main Camera', 'ClearBuilding');
    setOccluderDepth(true);
    $('bld-opacity').value = 100;
    syncOpacity();
  }
  UNITY.on = false;
  document.getElementById('unity-layer').classList.remove('show');
  document.getElementById('unity-layer').style.display = 'none';
  document.getElementById('unity-vignette').style.display = 'none';
  document.getElementById('unity-progress').classList.remove('show');
  unitySceneTake(false);
  syncUnityButton();
}

function pushUnityPose(force) {
  if (!UNITY.on || !UNITY.ready || !UNITY.instance) return;
  const now = performance.now();
  if (!force && now - UNITY.lastPush < 33) return;
  const pose = unityPose();
  // 机位没变就不发：相机静止时原来每秒 30 条 SendMessage 全打在 Unity 主线程上
  const key = pose.x + '|' + pose.z + '|' + pose.height + '|' + pose.yaw + '|' + pose.pitch;
  if (!force && key === UNITY.lastPoseKey) return;
  UNITY.lastPoseKey = key;
  UNITY.lastPush = now;
  try {
    UNITY.instance.SendMessage('Main Camera', 'SetCameraPose', JSON.stringify(pose));
  } catch (e) { /* 实例销毁中，忽略 */ }
}

// Unity 的机位被 RangePoint01~04 围成的四边形和 maxHeight 钳制。
// 默认范围只有院区大小（约 390x290），我们拉远到 1km 总览时 Unity 会被卡在边上、画面开始错位。
// 所以进模式后按我们的可视半径重设范围，并放开高度上限——否则两张画面越拉远差得越多。
function initUnityCameraLimits() {
  if (!UNITY.ready || !UNITY.instance) return;
  const R = 600;                        // 与前端 520m 机位半径对齐，留一点余量
  const cx = 60, cz = 10;               // 院区中心（我们的世界）
  const corners = [[cx - R, cz - R], [cx + R, cz - R], [cx + R, cz + R], [cx - R, cz + R]]
    .map(([x, z]) => { const [ux, uz] = worldToUnity(x, z); return [Math.round(ux), 0, Math.round(uz)]; });
  const [ccx, ccz] = worldToUnity(cx, cz);
  try {
    UNITY.instance.SendMessage('Main Camera', 'ConfigureRange', JSON.stringify({
      point01: corners[0], point02: corners[1], point03: corners[2], point04: corners[3],
      center: [Math.round(ccx), 0, Math.round(ccz)],
    }));
    UNITY.instance.SendMessage('Main Camera', 'ConfigureCamera', JSON.stringify({
      maxHeight: 900, minHeight: 10, minPitch: 1, maxPitch: 89,
    }));
  } catch (e) { /* 实例销毁中 */ }
}

// 昼 / 夜：uSkyPro 的 SetTimeOfDay 收十进制小时（0~24）或 'day'/'night'/'system'
const UNITY_WEATHER = { sunny: 'clear', cloudy: 'cloudy', rain: 'rain', storm: 'rain', snow: 'snow', fog: 'cloud' };
function pushUnityTime(force) {
  if (!UNITY.on || !UNITY.ready || !UNITY.instance) return;
  const now = performance.now();
  if (!force && now - UNITY.lastTimePush < 400) return;
  if (!force && Math.abs(timeState.hour - UNITY.lastHour) < 0.02) return;
  UNITY.lastTimePush = now;
  UNITY.lastHour = timeState.hour;
  try { UNITY.instance.SendMessage('uSkyPro', 'SetTimeOfDay', timeState.hour.toFixed(3)); } catch (e) { /* 实例销毁中 */ }
}

function pushUnityWeather(force) {
  if (!UNITY.on || !UNITY.ready || !UNITY.instance) return;
  if (!force && UNITY.lastWeather === weatherState.mode) return;
  UNITY.lastWeather = weatherState.mode;
  try { UNITY.instance.SendMessage('WeatherController', 'SetWeather', UNITY_WEATHER[weatherState.mode] || 'clear'); } catch (e) { /* 实例销毁中 */ }
}

// 遮挡层按需渲染：Unity 模式下楼栋只写深度，用来挡住机器人/标签。
// 如果当前画面里根本没有机器人（或机器人都在视锥外），这一层完全没必要画——
// 院区 850 万三角形 / 每帧约 1.5ms，省下来给 Unity 用。
const occFrustum = new THREE.Frustum();
const occProj = new THREE.Matrix4();
let occWanted = true, occCheckAt = 0;
function updateOccluderNeed() {
  if (!UNITY_ACTIVE || !realLoaded) return;
  camera.updateMatrixWorld();
  occProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  occFrustum.setFromProjectionMatrix(occProj);
  let need = false;
  for (const mk of liveMarkers.values()) {
    if (mk.obj && occFrustum.containsPoint(mk.obj.position)) { need = true; break; }
  }
  if (need !== occWanted) { occWanted = need; realGroup.visible = need; }
}

// 每帧调用：把当前机位推给 Unity（33ms 节流）
function pumpUnity() {
  if (!UNITY.on) return;
  // 每秒兜底扫一次，接住异步补进来的景观/树
  const now = performance.now();
  // 前 90 秒盯着异步补进来的景观/树；之后场景稳定就不再每秒全树遍历
  if (now - occCheckAt > 300) { occCheckAt = now; updateOccluderNeed(); }
  if (occluderScans < 90 && now - occluderScanAt > 1000) {
    occluderScanAt = now; occluderScans++; refreshUnityOccluders();
  }
  if (!UNITY.ready) return;
  pushUnityPose(false);
  pushUnityTime(false);   // 时间滑杆/播放时 Unity 跟着走
  pushUnityWeather(false);
  pushUnityExposure(false);
}

// 首屏加载完就直接进 Unity，避免先闪一帧 three.js 场景。
// Unity 包 153 MB 不进 git，别人 clone 下来没有包时直接跳过，不弹错误。
function maybeAutoUnity() {
  if (!UNITY_AUTO || UNITY.on) return;
  // 先盖上"正在加载高保真"的遮罩，再去做探活；否则探活这段时间会露出 three.js 精模和天地图，
  // 看起来像"Unity 只在中间一小块"（其实是两个画面短暂并存）
  const prog0 = document.getElementById('unity-progress');
  if (prog0 && !prog0.classList.contains('show')) { prog0.classList.add('show'); setUnityProgress(0); }
  // 用 loader.js（16KB）探活：HEAD 大文件在部分环境会被浏览器 abort，探测本身反而误判
  fetch(UNITY_BUILD + 'SmartHospital.loader.js', { method: 'GET', cache: 'force-cache' })
    .then((r) => {
      if (!r.ok || UNITY.on) { if (!r.ok) console.warn('[Unity] 高保真包缺失，使用 three.js 实时渲染'); return; }
      enterUnity();
      syncUnityButton();
    })
    .catch(() => {});
}

function syncUnityButton() {
  const btn = document.getElementById('unity-btn');
  if (!btn) return;
  btn.textContent = UNITY.on ? '退出高保真' : '进入高保真';
  btn.classList.toggle('on', UNITY.on);
  syncTuneLock();
}

// 高保真模式下「外立面调光」作用于底层场景之外的精模，等于失效：变灰并给出说明
function syncTuneLock() {
  const more = document.getElementById('tune-more');
  const hint = document.getElementById('tune-hint');
  if (more) more.classList.toggle('locked', UNITY.on);
  if (hint) hint.style.display = UNITY.on ? 'block' : 'none';
}

document.getElementById('unity-btn')?.addEventListener('click', () => {
  if (UNITY.on) exitUnity(); else enterUnity();
  closePanel?.();
});
// 标定面板（?ucalib）：把我们的世界映射到 Unity 世界，拖动即时生效并存 localStorage
if (new URLSearchParams(location.search).has('ucalib')) {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:50%;bottom:64px;transform:translateX(-50%);z-index:130;background:rgba(8,16,26,.94);border:1px solid rgba(0,229,255,.3);border-radius:10px;padding:10px 14px;color:#cfe0f2;font:12px/1.8 Menlo,monospace;display:flex;gap:14px;align-items:center;flex-wrap:wrap';
  const fields = [['s', '比例', 0.2, 2, 0.005], ['rotDeg', '旋转°', -180, 180, 0.1], ['x', 'X 偏移', -600, 600, 1], ['z', 'Z 偏移', -600, 600, 1], ['y', '高度偏移', -100, 100, 0.5]];
  const inputs = {};
  for (const [k, label, min, max, step] of fields) {
    const wrap = document.createElement('label');
    wrap.style.cssText = 'display:flex;gap:6px;align-items:center';
    wrap.textContent = label + ' ';
    const r = document.createElement('input');
    r.type = 'range'; r.min = min; r.max = max; r.step = step; r.value = UNITY.calib[k];
    r.style.width = '110px';
    const v = document.createElement('span');
    v.textContent = UNITY.calib[k];
    r.oninput = () => {
      UNITY.calib[k] = +r.value; v.textContent = r.value;
      localStorage.setItem('dt.unity.calib.v2', JSON.stringify(UNITY.calib));
      pushUnityPose(true);
    };
    wrap.appendChild(r); wrap.appendChild(v);
    box.appendChild(wrap);
    inputs[k] = r;
  }
  const tip = document.createElement('span');
  tip.style.cssText = 'color:#7f9bb5';
  tip.textContent = '拖动后 Unity 立即跟随；数值存 localStorage';
  box.appendChild(tip);
  document.body.appendChild(box);
}

function animate() {
  requestAnimationFrame(animate);
  lastFrameAt = performance.now();
  // 相机/目标坐标 NaN 会导致整帧画空（白屏）：兜底复位视角
  const cp = camera.position, ct = controls.target;
  if (![cp.x, cp.y, cp.z, ct.x, ct.y, ct.z].every(Number.isFinite)) {
    console.warn('[自愈] 相机坐标异常，复位视角');
    if (overviewCam) { camera.position.copy(overviewCam.pos); controls.target.copy(overviewCam.look); }
    else location.reload();
  }
  timer.update();
  const dt = Math.min(timer.getDelta(), 0.1);
  const elapsed = timer.getElapsed();
  // 自动画质：默认就是 high（演示机都是独显），只有测到「真的跑不动」才降档。
  // 1) 先等 6s，让贴图上传 / 着色器编译 / 首张阴影图过去，否则帧率必然难看；
  //    并且必须等树木/景观实例化完成（sceneDecorDone），否则它们的突发帧会拉低采样；
  // 2) 采样期间窗口必须在前台可见且有焦点——后台或被遮挡的标签页会被浏览器压帧率，
  //    拿那种数据判档，会把 4090 也判成 medium；
  // 3) 用帧间隔中位数判档，样本不足 45 帧就不下结论，保持 high。
  if (QUALITY.mode === 'auto' && !QUALITY.done && realLoaded && sceneDecorDone) {
    const now = performance.now();
    const measurable = document.visibilityState === 'visible' && document.hasFocus();
    if (!QUALITY.settleAt) QUALITY.settleAt = now + 6000;
    if (now >= QUALITY.settleAt && measurable) {
      if (!QUALITY.samples) { QUALITY.samples = []; QUALITY.sampleT0 = now; }
      QUALITY.samples.push(dt);
      if (QUALITY.samples.length >= 90 || now - QUALITY.sampleT0 > 8000) {
        const arr = QUALITY.samples.slice().sort((a, b) => a - b);
        QUALITY.done = true;
        if (arr.length >= 45) {
          const fps = 1 / arr[arr.length >> 1];
          // 自动档最差只降到“中”：树只在手动“低”档关闭，自动采样永远不会把树关掉
          const q = fps >= 20 ? 'high' : 'medium';
          applyQuality(q);
          console.log('[画质] 自动', fps.toFixed(1), 'fps ->', q);
        } else {
          console.log('[画质] 自动采样不足（', arr.length, '帧），保持 high');
        }
      }
    }
  }
  if (timeState.playing) {
    timeState.hour = (timeState.hour + timeState.speed * dt) % 24;
    syncTimeUI();
  }
  updateSun();
  {
    const night = THREE.MathUtils.clamp(-sunElvAt(timeState.hour) * 2.2, 0, 1);
    for (const m of cityMats) m.emissiveIntensity = (m.userData.emissiveBase || 0) + night * (m.userData.nightGain || 1);
    if (aviationMat) aviationMat.opacity = night * (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(elapsed * 3.1)));
    if (lampMat) lampMat.emissiveIntensity = 0.06 + night * 3.2;
    if (lampGlowMat) lampGlowMat.opacity = night * 0.78;
  }
  updateCloudLook();
  // 雷雨闪电
  if (weatherState.mode === 'storm') {
    weatherState.flashTimer -= dt;
    if (weatherState.flashTimer <= 0) {
      weatherState.flash = 1;
      weatherState.flashTimer = 3 + Math.random() * 6;
    }
  }
  weatherState.flash = Math.max(0, weatherState.flash - dt * 7);
  if (weatherState.flash > 0.05) {
    sunLight.intensity += weatherState.flash * 2.2;
    hemi.intensity += weatherState.flash * 0.6;
  }
  updateSkyFog();
  updateBasemap(performance.now());
  updateClouds(dt, elapsed);
  updateRain(dt, camera.position);
  updateSnow(dt, camera.position, elapsed);
  if (waterTex) {
    waterTex.offset.x = (waterTex.offset.x + dt * 0.012) % 1;
    waterTex.offset.y = (waterTex.offset.y + dt * 0.007) % 1;
  }
  if (waterNormal) {
    waterNormal.offset.x = (waterNormal.offset.x - dt * 0.006) % 1;
    waterNormal.offset.y = (waterNormal.offset.y + dt * 0.004) % 1;
  }
  pulseSelectedPlate(demo6State);
  pulseSelectedPlate(demo2State);
  updateRobotInfoWindows();
  updateFocusElevator(demo6State, dt);
  holoMat.uniforms.uTime.value = elapsed;
  for (const b of BEACONS) {
    const k = 0.5 + 0.5 * Math.sin(elapsed * 2.4 + b.phase);
    b.beam.material.opacity = 0.2 + 0.16 * k;
    b.ring.scale.setScalar(1 + 0.12 * k);
    b.glow.material.opacity = 0.55 + 0.3 * k;
  }
  if (fpState.building && !fpState.hidden) fpDraw(false);
  if (flyTarget) {
    // 固定每帧 0.06 的插值会把飞行速度绑在帧率上（后台/低帧率时几乎飞不动），按 dt 换算成等效步长
    const k = 1 - Math.pow(0.94, Math.max(dt, 1 / 240) * 60);
    camera.position.lerp(flyTarget.pos, k);
    controls.target.lerp(flyTarget.look, k);
    if (camera.position.distanceTo(flyTarget.pos) < 2) flyTarget = null;
  }
  if (cruiseState.on) {
    cruiseState.ease = Math.min(1, cruiseState.ease + dt / 1.6);
    const k = cruiseState.ease < 1 ? cruiseState.ease * cruiseState.ease * (3 - 2 * cruiseState.ease) : 1;
    cruiseState.angle += CRUISE_SPEEDS[cruiseSpeedLv - 1] * dt;
    const c = cruiseState.center;
    cruiseTV.set(
      c.x + cruiseState.r * Math.cos(cruiseState.angle),
      c.y + cruiseState.h,
      c.z - cruiseState.r * Math.sin(cruiseState.angle)
    );
    if (k < 1) camera.position.lerpVectors(cruiseState.startPos, cruiseTV, k);
    else camera.position.copy(cruiseTV);
    controls.target.copy(c);
    camera.lookAt(c);
  } else {
    controls.update();
  }
  // 视角平面不得低于水平面
  const MIN_VIEW_Y = 0.6;
  if (controls.target.y < MIN_VIEW_Y) controls.target.y = MIN_VIEW_Y;
  if (camera.position.y < MIN_VIEW_Y) camera.position.y = MIN_VIEW_Y;
  clampView();
  pumpUnity();
  stepCut();
  updateLabelLOD();
  stepSimRobots(dt);
  try {
    renderer.render(scene, camera);
    renderFails = 0;
  } catch (e) {
    console.error('[渲染] 帧渲染失败', e);
    if (++renderFails >= 3) {
      console.error('[渲染] 连续 3 帧失败，重载页面');
      location.reload();
    }
  }
}
animate();

// 注意：不要提前创建 Unity 实例。实测在 1700 万面模型加载高峰期初始化 Unity，
// 之后帧率会从 41fps 永久掉到 10fps（4 倍），所以实例必须等模型加载完再建。
// 下载层面靠 server.js 的预压缩（.data 123MB→91MB）提速。

// 帧率指示：独立 rAF 计数（主线程被 Unity 占满时这个数会同步掉下来，正好反映真实体感）
(function fpsMeter() {
  const el = document.getElementById('fps-chip');
  if (!el) return;
  let n = 0, t0 = performance.now();
  const tick = () => {
    n++;
    const now = performance.now();
    if (now - t0 >= 1000) {
      const fps = Math.round((n * 1000) / (now - t0));
      el.textContent = fps + ' fps';
      el.classList.toggle('warn', fps < 45 && fps >= 25);
      el.classList.toggle('bad', fps < 25);
      n = 0; t0 = now;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();

// 顶部横幅按 1920px 设计稿等比缩放：宽屏放大铺满全宽（logo 居左、按钮组与日期时间贴右），小屏等比缩小
function syncTopbarScale() {
  const inner = document.querySelector('.tb-inner');
  if (!inner) return;
  const s = window.innerWidth / 1920;
  inner.style.transform = `translateX(-50%) scale(${s})`;
}
syncTopbarScale();
window.addEventListener('resize', () => {
  syncTopbarScale();
  applyRendererSize();
});
