/**
 * raw-store.js — 逐帧原始数据的列式存储（EXP-09 / PERF-07）
 *
 * 固定容量（默认 30000 行）的 Float64Array/Float32Array 列式缓冲：
 *  - 每帧写入不再创建 16 个 AU 的子对象，显著降低 GC 压力与内存占用（约 3–4MB vs 对象数组 10–30MB）；
 *  - 对外保留数组式读取接口（length / at / iterator / filter / every / forEach），
 *    报告与导出按需逐行生成对象，只有导出/报告时才产生临时对象。
 *  - 行对象 valid 字段：'face' | 'no-face' | 'calibration'。
 */
import { AU_KEYS } from './au.js';

const VALID_CODES = ['face', 'no-face', 'calibration'];
const META_KEYS = ['quality', 'stability', 'yaw', 'pitch', 'roll', 'gazeX', 'gazeY', 'blink'];

export class RawFrameStore {
  constructor(capacity = 30000) {
    this.capacity = Math.max(1, capacity | 0);
    this.length = 0;
    this.decimations = 0;
    this.t = new Float64Array(this.capacity);
    this.validCodes = new Uint8Array(this.capacity);
    this.au = Object.create(null);
    for (const k of AU_KEYS) this.au[k] = new Float32Array(this.capacity);
    this.meta = Object.create(null);
    for (const k of META_KEYS) this.meta[k] = new Float32Array(this.capacity);
  }

  clear() {
    this.length = 0;
    this.decimations = 0;
  }

  /**
   * REV-30：容量写满时的自适应抽稀。原地按 keepEvery 间隔保留旧行（并保留最后一行），
   * 时间戳保持单调递增，新帧继续追加；越早的数据越稀疏，但完整会话时间轴不丢失。
   * @returns {number} 抽稀后的行数
   */
  decimate(keepEvery = 2) {
    const k = Math.max(2, keepEvery | 0);
    const oldLen = this.length;
    if (oldLen <= 2) return oldLen;
    const idxs = [];
    for (let i = 0; i < oldLen; i += k) idxs.push(i);
    if (idxs[idxs.length - 1] !== oldLen - 1) idxs.push(oldLen - 1);
    const cols = [this.t, this.validCodes, ...AU_KEYS.map((key) => this.au[key]), ...META_KEYS.map((key) => this.meta[key])];
    for (const col of cols) {
      for (let w = 0; w < idxs.length; w++) col[w] = col[idxs[w]];
    }
    this.length = idxs.length;
    this.decimations += 1;
    return this.length;
  }

  /** @returns {boolean} false 表示已达容量上限（调用方置位 truncated.rawFrames） */
  push(frame) {
    if (this.length >= this.capacity) return false;
    const f = frame && typeof frame === 'object' ? frame : {};
    const i = this.length++;
    // 非有限/超出 Float32 范围的值按 0 处理（避免 Infinity/NaN 进入列式缓存并污染导出/精修）
    const finite = (v) => {
      const x = Number(v);
      return Number.isFinite(x) ? x : 0;
    };
    const f32 = (v) => {
      const x = Number(v);
      return Number.isFinite(x) && Math.abs(x) <= 3.4028234663852886e38 ? x : 0;
    };
    this.t[i] = finite(f.t);
    const v = f.valid || 'face';
    this.validCodes[i] = v === 'no-face' ? 1 : v === 'calibration' ? 2 : 0;
    const au = f.au && typeof f.au === 'object' ? f.au : {};
    for (const k of AU_KEYS) this.au[k][i] = f32(au[k]);
    for (const k of META_KEYS) this.meta[k][i] = f32(f[k]);
    return true;
  }

  at(i) {
    if (i < 0 || i >= this.length) return undefined;
    const au = Object.create(null);
    for (const k of AU_KEYS) au[k] = this.au[k][i];
    const row = {
      t: this.t[i],
      valid: VALID_CODES[this.validCodes[i]] || 'face',
      au,
    };
    for (const k of META_KEYS) row[k] = this.meta[k][i];
    return row;
  }

  *[Symbol.iterator]() {
    for (let i = 0; i < this.length; i++) yield this.at(i);
  }

  forEach(fn, thisArg) {
    for (let i = 0; i < this.length; i++) fn.call(thisArg, this.at(i), i, this);
  }

  filter(fn, thisArg) {
    const out = [];
    for (let i = 0; i < this.length; i++) {
      const row = this.at(i);
      if (fn.call(thisArg, row, i, this)) out.push(row);
    }
    return out;
  }

  every(fn, thisArg) {
    for (let i = 0; i < this.length; i++) {
      if (!fn.call(thisArg, this.at(i), i, this)) return false;
    }
    return true;
  }

  map(fn, thisArg) {
    const out = new Array(this.length);
    for (let i = 0; i < this.length; i++) out[i] = fn.call(thisArg, this.at(i), i, this);
    return out;
  }

  /** 列级统计：各类 valid 行数，不创建逐行对象（REV-27） */
  countByValid() {
    let face = 0, noFace = 0, calibration = 0;
    for (let i = 0; i < this.length; i++) {
      const c = this.validCodes[i];
      if (c === 1) noFace += 1;
      else if (c === 2) calibration += 1;
      else face += 1;
    }
    return { face, noFace, calibration, total: this.length };
  }

  /** 列级统计：人脸帧平均 quality，避免报告为每行创建对象（REV-27） */
  meanQuality() {
    let sum = 0, n = 0;
    const q = this.meta.quality;
    for (let i = 0; i < this.length; i++) {
      if (this.validCodes[i] !== 0) continue;
      sum += q[i];
      n += 1;
    }
    return n ? sum / n : 0;
  }

  /** 直接按列抽取回放帧，避免 buildSessionRecord 先物化全部行（REV-27） */
  replayFrames(maxFrames = 6000) {
    let faceCount = 0;
    for (let i = 0; i < this.length; i++) if (this.validCodes[i] === 0) faceCount += 1;
    const step = Math.max(1, Math.ceil(faceCount / Math.max(1, maxFrames)));
    const out = [];
    let seen = 0;
    for (let i = 0; i < this.length; i++) {
      if (this.validCodes[i] !== 0) continue;
      if (seen % step !== 0) { seen += 1; continue; }
      seen += 1;
      const au = {};
      for (const k of AU_KEYS) au[k] = this.au[k][i];
      out.push({ t: Number(this.t[i].toFixed(3)), au });
    }
    return out;
  }

  get byteLength() {
    let bytes = this.t.byteLength + this.validCodes.byteLength;
    for (const k of AU_KEYS) bytes += this.au[k].byteLength;
    for (const k of META_KEYS) bytes += this.meta[k].byteLength;
    return bytes;
  }
}
