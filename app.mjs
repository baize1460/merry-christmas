import { loadKeepsake, saveKeepsake, preparePhoto } from './storage.mjs';
const scene = window.christmasScene;
const panel = document.querySelector('#panel'), content = document.querySelector('#panel-content');
const greeting = document.querySelector('#greeting-text'), saveButton = document.querySelector('#save');
const soundButton = document.querySelector('#sound');
const sceneControls = document.querySelector('#scene-controls');
const sceneControlHome = sceneControls.parentElement;
const DEFAULT_COPY = '雪落檐角梅初绽，星灯映窗岁安澜，\n遥祝此夕，圣诞愉欢。';
const DEFAULT_SETTINGS = { quality:'auto', brightness:65, rotation:25, meteors:true, volume:40, gestureSensitivity:50 };
const defaults = scene.getPhotos();
const state = { copy: DEFAULT_COPY, photos: defaults.map(photo => ({...photo, blob:null})), settings:{...DEFAULT_SETTINGS}, muted:false };
window.christmasPreferences = state.settings;
const objectUrls = new Map();
const music = new Audio('every-summertime.mp3?v=20261207-volume2'); music.loop = true; music.preload = 'auto';
let revision = 0, dirty = false, saving = false, uploading = false, restoring = true, selectedSlot = 0, toastTimer;
let musicUnlocked = false, lastPanel = '';
function toast(message) {
  const el = document.querySelector('#toast'); el.textContent = message; el.classList.add('visible');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('visible'), 4200);
}
function markChanged() {
  revision++; dirty = true; saveButton.classList.add('is-dirty');
  saveButton.title = '有未保存的修改'; saveButton.setAttribute('aria-label','保存修改');
}
function updateGreeting() { greeting.textContent = state.copy; }
function syncSound() {
  music.volume = state.settings.volume / 100;
  soundButton.classList.toggle('is-muted', state.muted);
  soundButton.setAttribute('aria-pressed', String(state.muted));
  soundButton.setAttribute('aria-label', state.muted ? '开启背景音乐' : '静音背景音乐');
  soundButton.title = state.muted ? '背景音乐已静音' : musicUnlocked ? '点击静音背景音乐' : '首次点击页面后播放背景音乐';
  if (state.muted) music.pause();
  else if (musicUnlocked) music.play().catch(() => { soundButton.title='点击声音按钮播放背景音乐'; });
}
function applySettings() {
  scene.setSettings(state.settings); syncSound();
  dispatchEvent(new CustomEvent('christmas-settings', {detail:{...state.settings}}));
}
function cleanSettings(value) {
  const result = {...DEFAULT_SETTINGS};
  if (!value || typeof value !== 'object') return result;
  if (['auto','smooth','fine'].includes(value.quality)) result.quality=value.quality;
  for (const [key,min,max] of [['brightness',20,100],['rotation',0,75],['volume',0,100],['gestureSensitivity',0,100]]) {
    if (Number.isFinite(value[key])) result[key]=Math.max(min,Math.min(max,value[key]));
  }
  if (typeof value.meteors==='boolean') result.meteors=value.meteors;
  return result;
}
async function applyPhoto(index, value, changed = true) {
  const oldUrl = objectUrls.get(index);
  const src = value.blob instanceof Blob ? URL.createObjectURL(value.blob) : defaults[index].src;
  const photo = { src, blob:value.blob instanceof Blob ? value.blob : null,
    title:typeof value.title==='string' ? value.title.trim().slice(0,24)||`照片 ${index+1}` : defaults[index].title,
    description:typeof value.description==='string' ? value.description.slice(0,120) : defaults[index].description };
  try { await scene.updatePhoto(index, photo); } catch(error) { if(photo.blob)URL.revokeObjectURL(src);throw error; }
  state.photos[index]=photo;
  if (photo.blob) objectUrls.set(index,src); else objectUrls.delete(index);
  if (oldUrl) URL.revokeObjectURL(oldUrl);
  if(changed)markChanged();
}
const ready = (async()=>{
  saveButton.disabled=true;
  try {
    const saved=await loadKeepsake();
    if(saved?.version===1){
      if(typeof saved.copy==='string'&&saved.copy.trim())state.copy=saved.copy.slice(0,120);
      Object.assign(state.settings,cleanSettings(saved.settings));
      if(saved.defaultVolumeVersion!==3)state.settings.volume=40;
      state.muted=saved.muted===true;
      if(Array.isArray(saved.photos)){
        const results=await Promise.allSettled(saved.photos.slice(0,10).map((photo,index)=>applyPhoto(index,photo,false)));
        if(results.some(result=>result.status==='rejected'))toast('部分照片未能恢复，其余内容已载入');
      }
    }
  }catch(error){toast('暂时无法读取本地保存；仍可编辑，保存时可重试');}
  finally{restoring=false;saveButton.disabled=false;updateGreeting();applySettings();document.body.dataset.restored='true';}
})();
function unlockMusic() {
  if(musicUnlocked)return;
  musicUnlocked=true;ready.then(syncSound);
}
document.addEventListener('pointerdown',unlockMusic,{once:true});
document.addEventListener('keydown',unlockMusic,{once:true});
soundButton.addEventListener('click',async()=>{await ready;state.muted=!state.muted;musicUnlocked=true;syncSound();markChanged();toast(state.muted?'背景音乐已静音':'背景音乐已开启');});
music.addEventListener('error',()=>{toast('背景音乐暂时无法播放，请刷新后重试');});
music.addEventListener('playing',()=>{soundButton.dataset.playback='playing';});
music.addEventListener('pause',()=>{soundButton.dataset.playback='paused';});
music.addEventListener('timeupdate',()=>{soundButton.dataset.audioTime=music.currentTime.toFixed(1);});
async function save() {
  await ready;
  if(uploading){toast('照片正在处理，请完成后再保存');return;}
  if(saving)return;
  saving=true;saveButton.disabled=true;const currentRevision=revision;
  saveButton.querySelector('span').textContent='保存中';
  try{
    await saveKeepsake({copy:state.copy,settings:{...state.settings},muted:state.muted,defaultVolumeVersion:3,
      photos:state.photos.map(({blob,title,description})=>({blob,title,description}))});
    if(revision===currentRevision){dirty=false;saveButton.classList.remove('is-dirty');saveButton.title='已保存到当前浏览器';saveButton.setAttribute('aria-label','保存');}
    toast(revision===currentRevision?'已保存 · 下次打开将恢复你的照片、文案与设置':'已保存当前版本 · 新修改可再次保存');
  }catch(error){toast(error.name==='QuotaExceededError'?'浏览器存储空间不足，未覆盖上次保存':'保存未完成，请重试；上次保存仍然保留');}
  finally{saving=false;saveButton.disabled=false;saveButton.querySelector('span').textContent='保存';}
}
saveButton.addEventListener('click',save);
function showPanel(kind) {
  lastPanel=kind;panel.dataset.kind=kind;content.replaceChildren();panel.classList.toggle('wide-panel',kind==='upload');
  if(kind==='copy')renderCopy();else if(kind==='upload')renderUpload();else renderSettings();
  if(!panel.open)panel.showModal();
}
document.querySelectorAll('[data-panel]').forEach(button=>button.addEventListener('click',async()=>{await ready;showPanel(button.dataset.panel);}));
panel.addEventListener('close',()=>{if(panel.open)return;sceneControls.classList.remove('in-settings');sceneControlHome.append(sceneControls);});
sceneControls.addEventListener('click',event=>{if(event.target.closest('button')&&panel.open)panel.close();},{capture:true});
panel.querySelector('.close').addEventListener('click',()=>panel.close());
panel.addEventListener('click',event=>{if(event.target!==panel)return;const r=panel.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)panel.close();});
function renderCopy(){
  content.innerHTML=`<h2>写下此刻的祝福</h2><p class="subtitle">把想说的话，留在这片星光里。</p><label class="panel-label" for="copy-input">你的圣诞寄语</label><textarea id="copy-input" maxlength="120"></textarea><div class="form-meta"><button type="button" id="default-copy" class="text-action">使用默认寄语</button><span id="copy-count"></span></div><button class="primary" id="apply-copy">应用文案</button><p class="note">应用后，点击右下角「保存」，下次打开仍会保留。</p>`;
  const input=content.querySelector('#copy-input'),count=content.querySelector('#copy-count');input.value=state.copy;
  const updateCount=()=>count.textContent=`${input.value.length} / 120`;updateCount();input.addEventListener('input',updateCount);
  content.querySelector('#default-copy').onclick=()=>{input.value=DEFAULT_COPY;updateCount();};
  content.querySelector('#apply-copy').onclick=()=>{state.copy=input.value.trim()||DEFAULT_COPY;updateGreeting();markChanged();panel.close();toast('寄语已更新 · 点击保存可保留修改');};
}
function renderUpload(){
  content.innerHTML=`<h2>珍藏的瞬间</h2><p class="subtitle">十个位置，收藏你的十份回忆。</p><div class="photo-grid" role="group" aria-label="选择照片位置"></div><div class="upload-editor"><div class="slot-heading"><span id="slot-label"></span><button type="button" class="text-action" id="reset-photo">恢复此张示例照片</button></div><div class="upload-picker"><label class="choose-photos" for="photo-files"><span>选择照片</span><small>JPG · PNG · WEBP，单张最多 20 MB</small></label><input id="photo-files" type="file" accept="image/jpeg,image/png,image/webp" multiple></div><p class="note">单张替换选中位置；选择多张时，从第一张起依次替换，最多十张。</p><p id="upload-progress" class="upload-progress" role="status"></p><label class="panel-label" for="photo-name">照片标题</label><input class="text-input" id="photo-name" maxlength="24"><label class="panel-label" for="photo-caption">照片说明</label><textarea id="photo-caption" maxlength="120"></textarea></div><button class="primary" id="finish-photos">完成</button><p class="note">修改后点击右下角「保存」，照片与说明会一起保留在当前浏览器。</p>`;
  drawThumbnails();selectSlot(selectedSlot);
  const input=content.querySelector('#photo-files');
  input.addEventListener('change',()=>uploadFiles([...input.files]));
  content.querySelector('#photo-name').addEventListener('input',event=>updatePhotoText('title',event.target.value));
  content.querySelector('#photo-caption').addEventListener('input',event=>updatePhotoText('description',event.target.value));
  content.querySelector('#finish-photos').onclick=()=>panel.close();
  content.querySelector('#reset-photo').onclick=async()=>{
    if(uploading)return;
    await applyPhoto(selectedSlot,{...defaults[selectedSlot],blob:null});drawThumbnails();selectSlot(selectedSlot);toast('已恢复此张示例照片 · 保存后保留');
  };
}
function drawThumbnails(){
  const grid=content.querySelector('.photo-grid');if(!grid)return;grid.replaceChildren();
  state.photos.forEach((photo,index)=>{
    const button=document.createElement('button');button.type='button';button.className='slot';button.dataset.index=index;
    button.setAttribute('aria-label',`选择第 ${index+1} 张照片`);button.setAttribute('aria-pressed',String(index===selectedSlot));
    const image=document.createElement('img');image.src=photo.src;image.alt=photo.title;
    const number=document.createElement('span');number.className='slot-number';number.textContent=String(index+1).padStart(2,'0');
    const title=document.createElement('span');title.className='slot-name';title.textContent=photo.title;
    button.append(image,number,title);button.onclick=()=>{if(!uploading)selectSlot(index)};grid.append(button);
  });
}
function selectSlot(index){
  selectedSlot=index;const photo=state.photos[index];
  content.querySelectorAll('.slot').forEach(button=>button.setAttribute('aria-pressed',String(+button.dataset.index===index)));
  content.querySelector('#slot-label').textContent=`正在编辑 · 第 ${index+1} 张`;
  content.querySelector('#photo-name').value=photo.title;content.querySelector('#photo-caption').value=photo.description;
}
function updatePhotoText(key,value){
  const photo=state.photos[selectedSlot];photo[key]=key==='title'?value.trim().slice(0,24)||`照片 ${selectedSlot+1}`:value.slice(0,120);
  scene.updatePhoto(selectedSlot,{title:photo.title,description:photo.description});markChanged();
  const slot=content.querySelector(`.slot[data-index="${selectedSlot}"]`);slot.querySelector('.slot-name').textContent=photo.title;slot.querySelector('img').alt=photo.title;
}
async function uploadFiles(files){
  if(!files.length||uploading)return;
  uploading=true;const progress=content.querySelector('#upload-progress');const input=content.querySelector('#photo-files');
  input.disabled=true;content.querySelector('#reset-photo').disabled=true;
  let succeeded=0;const errors=[];const batch=files.slice(0,10),start=files.length===1?selectedSlot:0;
  try{
    for(let i=0;i<batch.length;i++){
      progress.textContent=`正在整理照片 ${i+1} / ${batch.length}…`;
      try{
        const blob=await preparePhoto(batch[i]);const index=start+i;
        await applyPhoto(index,{blob,title:state.photos[index].title,description:state.photos[index].description});succeeded++;
      }catch(error){errors.push(`${batch[i].name}：${error.message}`);}
      await new Promise(resolve=>setTimeout(resolve,0));
    }
    if(panel.dataset.kind==='upload'){drawThumbnails();selectSlot(start);}
    progress.textContent=errors.length?`已替换 ${succeeded} 张。${errors.join('；')}`:`已替换 ${succeeded} 张照片，点击保存可保留。`;
    toast(errors.length?`已替换 ${succeeded} 张，部分照片未能读取`:`已替换 ${succeeded} 张照片 · 记得保存${files.length>10?'（本次使用前十张）':''}`);
  }finally{
    uploading=false;input.disabled=false;input.value='';
    const reset=content.querySelector('#reset-photo');if(reset)reset.disabled=false;
  }
}
function renderSettings(){
  content.innerHTML=`<h2>让星光恰到好处</h2><p class="subtitle">按你的喜好，调整这个冬夜。</p><div class="setting-row"><label for="quality">画面质量</label><select id="quality"><option value="auto">自动</option><option value="smooth">流畅</option><option value="fine">精细</option></select></div><div class="setting-row"><label for="brightness">粒子亮度</label><div class="range-control"><input type="range" id="brightness" min="20" max="100"><output for="brightness"></output></div></div><div class="setting-row"><label for="rotation">旋转速度</label><div class="range-control"><input type="range" id="rotation" min="0" max="75"><output for="rotation"></output></div></div><div class="setting-row"><label for="meteors">流星效果</label><input class="toggle-input" type="checkbox" id="meteors" role="switch"></div><div class="setting-row"><label for="gesture-enabled">手势控制</label><input class="toggle-input" type="checkbox" id="gesture-enabled" role="switch"></div><div class="setting-row"><label for="gestureSensitivity">手势灵敏度</label><div class="range-control"><input type="range" id="gestureSensitivity" min="0" max="100"><output for="gestureSensitivity"></output></div></div><div class="calibration-row"><button type="button" id="calibrate" class="text-action">重新校准手指中心</button><span>食指保持在镜头中央</span></div><div class="setting-row"><label for="volume">音乐音量</label><div class="range-control"><input type="range" id="volume" min="0" max="100"><output for="volume"></output></div></div><button class="primary" id="finish-settings">完成</button><p class="note">设置即时生效，点击右下角「保存」后，下次打开会恢复。进入页面自动启用手势，首次使用需允许摄像头。</p>`;
  for(const key of ['quality','brightness','rotation','meteors','gestureSensitivity','volume']){
    const input=content.querySelector('#'+key);
    if(input.type==='checkbox')input.checked=state.settings[key];else input.value=state.settings[key];
    const output=content.querySelector(`output[for="${key}"]`);if(output)output.textContent=input.value;
    input.addEventListener(input.type==='range'?'input':'change',()=>{
      state.settings[key]=input.type==='checkbox'?input.checked:input.type==='range'?Number(input.value):input.value;
      if(output)output.textContent=input.value;applySettings();markChanged();
    });
  }
  content.querySelector('#finish-settings').before(sceneControls);sceneControls.classList.add('in-settings');
  const toggle=content.querySelector('#gesture-enabled');
  const sync=()=>{if(panel.dataset.kind==='settings'){const s=window.christmasGestures?.getState();toggle.checked=!!(s?.active||s?.starting)}};sync();
  toggle.onchange=()=>{if(toggle.checked)window.christmasGestures?.start();else window.christmasGestures?.stop();};
  content.querySelector('#calibrate').onclick=()=>{
    const ok=window.christmasGestures?.calibrate();
    toast(ok?'请将食指放在镜头中央，保持片刻完成校准':'请先开启手势，再校准手指中心');if(ok)panel.close();
  };
  content.querySelector('#finish-settings').onclick=()=>panel.close();
  addEventListener('christmas-gesture-state',sync,{signal:panelListenerSignal()});
}
let settingsListeners;
function panelListenerSignal(){settingsListeners?.abort();settingsListeners=new AbortController();return settingsListeners.signal;}
panel.addEventListener('close',()=>{if(!panel.open)settingsListeners?.abort();});
// Expose a read-only summary for local validation, without exposing picture bytes.
window.christmasApp=Object.freeze({ready,getState:()=>({restoring,dirty,saving,uploading,copy:state.copy,muted:state.muted,settings:{...state.settings},customPhotos:state.photos.filter(p=>p.blob).length})});





