/**
 * storage.js — 本地持久化（IndexedDB，EXT-A-02 / EXT-A-09 / EXT-G-04）
 *
 * 所有数据仅保存在当前浏览器本地 IndexedDB（数据库 microx-db）：不联网、不上传。
 * object stores:
 *   profiles : { id, name, createdAt, calibration }        多用户档案（独立校准基线）
 *   sessions : { id, profileId, name, savedAt, summary, events, curve, markers, replayFrames, config }
 * 所有 API 返回 Promise；在无 IndexedDB 环境（如 Node 自检）下安全降级为内存空实现。
 */
import { migrateBackup, validateBackup } from './schema.js';

const DB_NAME = 'microx-db';
const DB_VERSION = 1;

function hasIDB() {
  return typeof indexedDB !== 'undefined';
}

function openDB() {
  return new Promise((resolve, reject) => {
    if (!hasIDB()) { reject(new Error('IndexedDB 不可用')); return; }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('profiles')) db.createObjectStore('profiles', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('sessions')) {
        const s = db.createObjectStore('sessions', { keyPath: 'id' });
        s.createIndex('profileId', 'profileId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB 打开失败'));
  });
}

async function tx(storeName, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    const store = t.objectStore(storeName);
    let result;
    try { result = fn(store); } catch (e) { reject(e); return; }
    t.oncomplete = () => { try { db.close(); } catch {} resolve(result && result.__req ? result.__req.result : result); };
    t.onerror = () => { try { db.close(); } catch {} reject(t.error); };
    t.onabort = () => { try { db.close(); } catch {} reject(t.error || new Error('事务中止')); };
  });
}

function reqResult(store, req) {
  const box = { __req: req };
  // 事务完成后再读取 result，因此这里只保留请求引用
  void store;
  return box;
}

export async function listProfiles() {
  if (!hasIDB()) return [];
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction('profiles', 'readonly');
    const req = t.objectStore('profiles').getAll();
    req.onsuccess = () => { try { db.close(); } catch {} resolve(req.result || []); };
    req.onerror = () => { try { db.close(); } catch {} reject(req.error); };
  });
}

export async function saveProfile(profile) {
  if (!hasIDB()) return profile;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction('profiles', 'readwrite');
    t.objectStore('profiles').put(profile);
    t.oncomplete = () => { try { db.close(); } catch {} resolve(profile); };
    t.onerror = () => { try { db.close(); } catch {} reject(t.error); };
  });
}

export async function getProfile(id) {
  if (!hasIDB()) return null;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction('profiles', 'readonly');
    const req = t.objectStore('profiles').get(id);
    req.onsuccess = () => { try { db.close(); } catch {} resolve(req.result || null); };
    req.onerror = () => { try { db.close(); } catch {} reject(req.error); };
  });
}

export async function deleteProfile(id) {
  if (!hasIDB()) return;
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const t = db.transaction(['profiles', 'sessions'], 'readwrite');
    t.objectStore('profiles').delete(id);
    const idx = t.objectStore('sessions').index('profileId');
    const req = idx.openCursor(IDBKeyRange.only(id));
    req.onsuccess = () => {
      const cur = req.result;
      if (cur) { cur.delete(); cur.continue(); }
    };
    t.oncomplete = () => { try { db.close(); } catch {} resolve(); };
    t.onerror = () => { try { db.close(); } catch {} reject(t.error); };
  });
}

export async function listSessions(profileId = null) {
  if (!hasIDB()) return [];
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction('sessions', 'readonly');
    const req = t.objectStore('sessions').getAll();
    req.onsuccess = () => {
      try { db.close(); } catch {}
      const all = req.result || [];
      resolve((profileId ? all.filter((s) => s.profileId === profileId) : all).sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || '')));
    };
    req.onerror = () => { try { db.close(); } catch {} reject(req.error); };
  });
}

export async function saveSession(session) {
  if (!hasIDB()) return session;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction('sessions', 'readwrite');
    t.objectStore('sessions').put(session);
    t.oncomplete = () => { try { db.close(); } catch {} resolve(session); };
    t.onerror = () => { try { db.close(); } catch {} reject(t.error); };
  });
}

export async function deleteSession(id) {
  if (!hasIDB()) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction('sessions', 'readwrite');
    t.objectStore('sessions').delete(id);
    t.oncomplete = () => { try { db.close(); } catch {} resolve(); };
    t.onerror = () => { try { db.close(); } catch {} reject(t.error); };
  });
}

/** 一键删除全部本地数据（档案、会话、缩略图等），不可恢复 */
export async function clearAllData() {
  if (!hasIDB()) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(['profiles', 'sessions'], 'readwrite');
    t.objectStore('profiles').clear();
    t.objectStore('sessions').clear();
    t.oncomplete = () => { try { db.close(); } catch {} resolve(); };
    t.onerror = () => { try { db.close(); } catch {} reject(t.error); };
  });
}

/** 导出全部数据（用于备份/迁移，不含视频流，仅含用户主动保存的会话与档案） */
export async function exportAllData() {
  const [profiles, sessions] = await Promise.all([listProfiles(), listSessions()]);
  return { app: 'MICRO-X', exportVersion: 1, exportedAt: new Date().toISOString(), profiles, sessions };
}

/** 导入备份：整包覆盖写入（同 id 覆盖） */
export async function importAllData(pack) {
  let data;
  try {
    data = migrateBackup(pack);
  } catch (e) {
    throw new Error('备份文件格式不正确');
  }
  const check = validateBackup(data);
  if (!check.ok) throw new Error('备份文件校验失败：' + check.errors.join('；'));
  pack = data;
  if (!hasIDB()) throw new Error('IndexedDB 不可用');
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const t = db.transaction(['profiles', 'sessions'], 'readwrite');
    for (const p of pack.profiles) t.objectStore('profiles').put(p);
    for (const s of pack.sessions) t.objectStore('sessions').put(s);
    t.oncomplete = () => { try { db.close(); } catch {} resolve(); };
    t.onerror = () => { try { db.close(); } catch {} reject(t.error); };
  });
  return { profiles: pack.profiles.length, sessions: pack.sessions.length };
}

export { hasIDB };
