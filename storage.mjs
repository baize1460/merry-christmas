const DATABASE = 'starlight-christmas';
let connection;
function openDatabase() {
  if (!connection) connection = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('keepsakes');
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = null; };
      resolve(db);
    };
    request.onerror = () => { connection = null; reject(request.error); };
    request.onblocked = () => { connection = null; reject(new Error('请关闭其他旧版页面后重试')); };
  });
  return connection;
}
export async function loadKeepsake() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction('keepsakes', 'readonly').objectStore('keepsakes').get('current');
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}
export async function saveKeepsake(value) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('keepsakes', 'readwrite');
    tx.objectStore('keepsakes').put({ ...value, version: 1, savedAt: Date.now() }, 'current');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('保存未完成'));
  });
}
export async function preparePhoto(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('请选择 JPG、PNG 或 WEBP 照片');
  if (file.size > 20 * 1024 * 1024) throw new Error('单张照片请小于 20 MB');
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error('这张照片无法读取，请换一张试试'); }
  try {
    const ratio = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .9));
    if (!blob) throw new Error('照片处理失败，请重试');
    return blob;
  } finally { bitmap.close(); }
}
