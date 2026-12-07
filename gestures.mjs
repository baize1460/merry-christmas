import { readHand, GestureGate } from './gesture-core.mjs';
const button = document.querySelector('#gesture-toggle');
const status = document.querySelector('#gesture-status');
const cursor = document.querySelector('#gesture-cursor');
const guide = document.querySelector('.guide');
const gate = new GestureGate();
const video = document.createElement('video');
video.muted = true; video.playsInline = true; video.autoplay = true;
let worker, stream, active = false, starting = false, ready = false, inFlight = false;
let run = 0, timer = 0, watchdog = 0, lastVideoTime = -1, lastHandTime = 0, previousHand;
let position, intended, cursorFrame = 0;
let calibration = { x: 0, y: 0 }, pendingCalibration = false;
let wanted = false, suspended = false, focusTimer = 0;
const ownerId = crypto.randomUUID();
const ownership = typeof BroadcastChannel==='function' ? new BroadcastChannel('merry-christmas-camera') : null;
const isForeground = () => !document.hidden && document.hasFocus();
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));
function announceState() { dispatchEvent(new CustomEvent('christmas-gesture-state')); }
const scene = () => window.christmasScene;
function setStatus(text, state) { status.textContent = text; status.dataset.state = state; }
function clearHand() {
  previousHand = null; intended = null; position = null;
  cursor.style.opacity = '0'; cursor.classList.remove('is-target', 'is-pinching');
  guide.querySelectorAll('[data-gesture]').forEach(el => el.dataset.active = 'false');
  scene()?.clearPoint();
}
function stop(message = '手势已关闭 · 点击可重新开启', state = 'off', preserveIntent = false) {
  if(!preserveIntent)wanted=false;
  suspended=preserveIntent && wanted;
  run++; active = false; starting = false; ready = false; inFlight = false;
  clearTimeout(timer); clearTimeout(watchdog); clearTimeout(focusTimer); cancelAnimationFrame(cursorFrame);
  worker?.terminate(); worker = null;
  stream?.getTracks().forEach(track => track.stop()); stream = null;
  video.pause(); video.srcObject = null; gate.reset(); clearHand();
  button.disabled = false; button.textContent = suspended ? '恢复手势' : '开启手势'; button.setAttribute('aria-pressed', 'false');
  setStatus(message, state);
  announceState();
}
function friendlyError(error) {
  if (error.name === 'NotAllowedError') return '摄像头未获允许 · 可重试或使用鼠标';
  if (error.name === 'NotFoundError') return '未找到摄像头 · 可继续使用鼠标';
  if (error.name === 'NotReadableError') return '摄像头被其他窗口占用 · 关闭占用程序后点击重试';
  if (error.name === 'SecurityError') return '请通过 localhost 或 HTTPS 打开页面';
  return '手势启动失败 · 点击可重试，鼠标仍可用';
}
function updateCursor() {
  if (!active) return;
  if (intended && !document.hidden) {
    if (!position) position = { ...intended };
    position.x += (intended.x - position.x) * .3;
    position.y += (intended.y - position.y) * .3;
    cursor.style.transform = `translate(${position.x - 11.5}px,${position.y - 11.5}px)`;
    cursor.style.opacity = scene()?.getState().viewerOpen ? '0' : '1';
    scene()?.setHandCursor(position.x, position.y);
  }
  cursorFrame = requestAnimationFrame(updateCursor);
}
function processPoints(points, inferenceMs) {
  const now = performance.now();
  const hand = readHand(points, previousHand?.pinching);
  if (!hand) {
    gate.update(null, now);
    if (now - lastHandTime > 240) {
      clearHand(); setStatus('把手放入镜头前 · 无需看到摄像头画面', 'searching');
    }
    return;
  }
  lastHandTime = now; previousHand = hand;
  const state = scene().getState();
  if (pendingCalibration) {
    calibration = { x: .5 - hand.x, y: .5 - hand.y }; pendingCalibration = false;
    position = null; gate.reset();
  }
  intended = { x: Math.max(0, Math.min(1, hand.x + calibration.x)) * innerWidth, y: Math.max(0, Math.min(1, hand.y + calibration.y)) * innerHeight };
  // During a pinch, keep the last target briefly; closing the fingers should not change selection.
  const target = scene().pointAt(intended.x, intended.y, hand.pinching);
  cursor.classList.toggle('is-target', target >= 0);
  cursor.classList.toggle('is-pinching', hand.pinching);
  guide.querySelectorAll('[data-gesture]').forEach(el => el.dataset.active = el.dataset.gesture === hand.pose ? 'true' : 'false');
  const panelOpen = document.querySelector('#panel').open;
  const action = gate.update(hand, now, state.transitioning || panelOpen);
  if (action === 'open') {
    if (!state.viewerOpen && state.mode === 'tree') scene().scatter();
  } else if (action === 'fist') {
    scene().gather();
  } else if (action === 'pinch' && (state.mode === 'cloud' || state.viewerOpen)) {
    scene().toggleGesturePhoto();
    cursor.classList.remove('is-fired'); requestAnimationFrame(() => cursor.classList.add('is-fired'));
  }
  setStatus(state.viewerOpen ? '松开后再捏合收回 · 握拳收回并聚树' : target >= 0 ? '已指向照片 · 捏合放大' : '手势已就绪 · 食指移动可选择照片', 'tracking');
  status.dataset.inferenceMs = Math.round(inferenceMs);
}
async function pump(token) {
  if (!active || token !== run) return;
  if (document.hidden) { clearHand(); timer = setTimeout(() => pump(token), 180); return; }
  if (ready && !inFlight && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    inFlight = true; lastVideoTime = video.currentTime;
    try {
      const bitmap = await createImageBitmap(video, { resizeWidth: 640, resizeHeight: 480, resizeQuality: 'low' });
      if (!active || token !== run) { bitmap.close(); return; }
      worker.postMessage({ type: 'frame', bitmap, time: performance.now() }, [bitmap]);
    } catch (error) { inFlight = false; stop(friendlyError(error), 'error'); return; }
  }
  timer = setTimeout(() => pump(token), 50);
}
async function start() {
  if (active || starting) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.Worker || !window.createImageBitmap) {
    setStatus('此浏览器暂不支持手势 · 请使用新版 Chrome 或 Edge', 'error'); return;
  }
  wanted = true; suspended = false;
  starting = true; button.disabled = false; button.textContent = '取消开启';
  announceState();
  setStatus('请允许摄像头 · 仅用于本机手势识别', 'loading');
  const token = ++run;
  try {
    ownership?.postMessage({type:'claim',owner:ownerId});
    // Allow another instance to stop its tracks before claiming the same hardware.
    await delay(220);
    let camera;
    for(let attempt=0;attempt<3;attempt++){
      if(token!==run)return;
      try{
        camera=await navigator.mediaDevices.getUserMedia({audio:false,video:{
          facingMode:'user',width:{ideal:640},height:{ideal:480},frameRate:{ideal:24,max:30}
        }});break;
      }catch(error){
        if(error.name!=='NotReadableError'||attempt===2)throw error;
        setStatus('正在等待摄像头释放…','loading');await delay(350+attempt*250);
      }
    }
    if (token !== run) { camera.getTracks().forEach(track => track.stop()); return; }
    if(!isForeground()){
      camera.getTracks().forEach(track=>track.stop());
      stop('已在后台释放摄像头 · 返回页面自动恢复','paused',true);return;
    }
    stream = camera; video.srcObject = stream; await video.play();
    if (token !== run) return;
    stream.getVideoTracks()[0].addEventListener('ended', () => { if (token===run && active) stop('摄像头已断开 · 点击可重新开启', 'error',true); });
    setStatus('正在加载本地手势模型…', 'loading');
    worker = new Worker('./gesture-worker.mjs', { type: 'module' });
    watchdog = setTimeout(() => { if (token === run && !ready) stop('模型加载超时 · 点击可重试', 'error'); }, 45000);
    worker.onerror = () => { if(token===run)stop('手势模型未能加载 · 点击可重试', 'error'); };
    worker.onmessage = ({ data }) => {
      if (token !== run) return;
      if (data.type === 'ready') {
        clearTimeout(watchdog); starting = false; active = true; ready = true;
        button.disabled = false; button.textContent = '关闭手势'; button.setAttribute('aria-pressed', 'true');
        setStatus('把手放入镜头前 · 张掌散入星海，握拳重聚星光', 'searching');
        lastVideoTime = -1; lastHandTime = performance.now(); gate.reset();
        calibration = { x: 0, y: 0 }; announceState();
        updateCursor(); pump(token);
      } else if (data.type === 'result') {
        inFlight = false; processPoints(data.points, data.inferenceMs);
      } else if (data.type === 'error') {
        console.error('Local hand recognition:', data.error);
        stop('手势识别暂时中断 · 点击可重新开启', 'error');
      }
    };
    worker.postMessage({ type: 'init' });
  } catch (error) { if (token === run) stop(friendlyError(error), 'error',error.name==='NotReadableError'); }
}
button.addEventListener('click', () => { if (active || starting) stop(); else start(); });
addEventListener('pagehide', () => stop());
function pauseInBackground(){
  if(wanted && (active || starting || stream))stop('已在后台释放摄像头 · 返回页面自动恢复','paused',true);
}
function resumeInForeground(){
  clearTimeout(focusTimer);
  if(wanted && isForeground() && !active && !starting)start();
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)pauseInBackground();else resumeInForeground();});
addEventListener('blur',()=>{
  clearTimeout(focusTimer);focusTimer=setTimeout(()=>{
    // A permission prompt may blur the page before a stream exists; don't cancel that prompt.
    if(!isForeground() && (active || stream))pauseInBackground();
  },220);
});
addEventListener('focus',resumeInForeground);
if(ownership)ownership.onmessage=({data})=>{
  if(data?.type==='claim' && data.owner!==ownerId && (active||starting||stream))
    stop('摄像头已让给另一个网页 · 返回此页可恢复','paused',true);
};
window.christmasGestures = Object.freeze({
  start, stop, getState: () => ({ active, starting, suspended, wanted }),
  setSensitivity(value) { gate.sensitivity = Math.max(0, Math.min(100, Number(value) || 0)); },
  calibrate() {
    if (!active) return false;
    pendingCalibration = true; clearHand(); gate.reset();
    setStatus('请将食指放在镜头中央，正在重新校准…', 'tracking'); return true;
  }
});
addEventListener('christmas-settings', event => window.christmasGestures.setSensitivity(event.detail.gestureSensitivity));
window.christmasGestures.setSensitivity(window.christmasPreferences?.gestureSensitivity ?? 50);
let autoAttempted = false;
function autoStart() {
  if(autoAttempted || !isForeground() || new URLSearchParams(location.search).get('camera')==='manual')return;
  autoAttempted=true;start();
}
addEventListener('pageshow',event=>{if(event.persisted)autoAttempted=false;autoStart();});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)autoStart();});
addEventListener('focus',autoStart);
requestAnimationFrame(autoStart);
