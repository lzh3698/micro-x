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
    this.t = new Float64Array(this.capacity);
    this.validCodes = new Uint8Array(this.capacity);
    this.au = Object.create(null);
    for (const k of AU_KEYS) this.au[k] = new Float32Array(this.capacity);
    this.meta = Object.create(null);
    for (const k of META_KEYS) this.meta[k] = new Float32Array(this.capacity);
  }

  clear() {
    this.length = 0;
  }

  /** @returns {boolean} false 表示已达容量上限（调用方置位 truncated.rawFrames） */
  push(frame) {
    if (this.length >= this.capacity) return false;
    const i = this.length++;
    this.t[i] = Number(frame.t) || 0;
    const v = frame.valid || 'face';
    this.validCodes[i] = v === 'no-face' ? 1 : v === 'calibration' ? 2 : 0;
    const au = frame.au || {};
    for (const k of AU_KEYS) this.au[k][i] = Number(au[k]) || 0;
    for (const k of META_KEYS) this.meta[k][i] = Number(frame[k]) || 0;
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

  get byteLength() {
    let bytes = this.t.byteLength + this.validCodes.byteLength;
    for (const k of AU_KEYS) bytes += this.au[k].byteLength;
    for (const k of META_KEYS) bytes += this.meta[k].byteLength;
    return bytes;
  }
}
