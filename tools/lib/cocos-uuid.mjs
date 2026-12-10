// Cocos Creator 3.8.8 资产 uuid 工具：确定性 uuid + 压缩 uuid + 各类型 meta 的版本表。
// 「代码优先」路线需要：美术管线产出的资产 → 脚本生成 .meta → CLI build 直接导入，
// 全程不开编辑器 GUI，且 uuid 稳定可复现（同一路径永远同一个 uuid）。
import crypto from 'node:crypto';

/** 由相对路径 + 盐生成确定性 uuid（v4 位型，内容由路径决定） */
export function detUuid(rel, salt = 'xiyi') {
  const h = crypto.createHash('sha1').update(`${salt}:${rel}`).digest();
  const b = Buffer.from(h.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // variant
  const hex = b.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const BASE64_KEYS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
/**
 * Cocos 的「压缩 uuid」：场景 / 预制体里引用脚本时，`__type__` 用的是这个形式（23 字符）。
 * 保留前 5 个十六进制字符 + 剩余 27 个字符按 3 hex → 2 base64 编码。
 * 已用 Cocos 自带 taxi 模板的 4 组「脚本 meta.uuid ↔ 场景 __type__」实测校验通过。
 */
export function compressUuid(uuid) {
  const hex = uuid.replace(/-/g, '');
  let out = hex.slice(0, 5);
  const rest = hex.slice(5);
  for (let i = 0; i < rest.length; i += 3) {
    const h1 = parseInt(rest[i], 16);
    const h2 = parseInt(rest[i + 1], 16);
    const h3 = parseInt(rest[i + 2], 16);
    out += BASE64_KEYS[(h1 << 2) | (h2 >> 2)] + BASE64_KEYS[((h2 & 3) << 4) | h3];
  }
  return out;
}

/**
 * 「最小压缩 uuid」（22 字符）：节点 / 组件的 `_id` 用的是这个形式。
 * 保留前 2 个十六进制字符 + 剩余 30 个字符按 3 hex → 2 base64 编码。
 * 与引擎 `cocos/core/utils/decode-uuid.ts` 的解码逻辑一一对应（见 decodeUuid）。
 */
export function compressUuidMin(uuid) {
  const hex = uuid.replace(/-/g, '');
  let out = hex.slice(0, 2);
  const rest = hex.slice(2);
  for (let i = 0; i < rest.length; i += 3) {
    const h1 = parseInt(rest[i], 16);
    const h2 = parseInt(rest[i + 1], 16);
    const h3 = parseInt(rest[i + 2], 16);
    out += BASE64_KEYS[(h1 << 2) | (h2 >> 2)] + BASE64_KEYS[((h2 & 3) << 4) | h3];
  }
  return out;
}

/** 引擎解码逻辑的复刻，用于自检（长度不是 22 时原样返回） */
export function decodeUuid(base64) {
  const strs = base64.split('@');
  const uuid = strs[0];
  if (uuid.length !== 22) return base64;
  const B64 = {};
  for (let i = 0; i < BASE64_KEYS.length; i++) B64[BASE64_KEYS.charCodeAt(i)] = i;
  const HEX = '0123456789abcdef'.split('');
  const t = ['', '', '', ''];
  const tpl = t.concat(t, '-', t, '-', t, '-', t, '-', t, t, t);
  const idx = tpl.map((x, i) => (x === '-' ? NaN : i)).filter(Number.isFinite);
  const out = tpl.slice();
  out[0] = base64[0];
  out[1] = base64[1];
  for (let i = 2, j = 2; i < 22; i += 2) {
    const lhs = B64[base64.charCodeAt(i)];
    const rhs = B64[base64.charCodeAt(i + 1)];
    out[idx[j++]] = HEX[lhs >> 2];
    out[idx[j++]] = HEX[((lhs & 3) << 2) | (rhs >> 4)];
    out[idx[j++]] = HEX[rhs & 0xf];
  }
  return base64.replace(uuid, out.join(''));
}

/**
 * 各类型 meta 的模板。ver 取自 3.8.8 编辑器实际生成的值（2026-12-10 实测）。
 * 注意：meta 只需给 uuid + importer + ver，subMetas 与 userData 细节（含 redirect）由导入器
 * 在 build 时补全——这是「脚本生成 meta 能被 CLI build 接受」的关键。
 * 实测（2026-12-10）：编辑器自己生成的 image meta 里 redirect 指向 texture（@6c48a），
 * 脚本不要覆盖它，否则与编辑器行为不一致。
 * 运行时按路径加载的口径（bundle config 的 paths 实测）：
 *   <path>            → cc.ImageAsset（主资源）
 *   <path>/texture    → cc.Texture2D
 *   <path>/spriteFrame→ cc.SpriteFrame
 * 所以 `resources.load(path, SpriteFrame)` 走不通，必须用 `<path>/spriteFrame`。
 */
export const META_TEMPLATES = {
  directory: { ver: '1.1.0', importer: 'directory', files: [], userData: { compressionType: {}, isRemoteBundle: {} } },
  image: { ver: '1.0.27', importer: 'image', files: ['.json', '.png'], userData: { type: 'sprite-frame' } },
  json: { ver: '2.0.1', importer: 'json', files: ['.json'], userData: {} },
  typescript: { ver: '4.0.24', importer: 'typescript', files: [], userData: {} },
  scene: { ver: '1.1.35', importer: 'scene', files: ['.json'], userData: {} },
};

export const EXT_TO_IMPORTER = {
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.webp': 'image',
  '.json': 'json',
  '.ts': 'typescript',
  '.scene': 'scene',
};

/** 生成一份 meta 对象。ext 可选，用于让 image 的 files 跟随真实扩展名（.png/.jpg/.webp）。 */
export function makeMeta(importer, uuid, ext) {
  const t = META_TEMPLATES[importer];
  if (!t) throw new Error(`未知的 importer: ${importer}`);
  const files = ext && importer === 'image' ? ['.json', ext] : [...t.files];
  const userData = { ...t.userData };
  for (const k of Object.keys(userData)) {
    // '@f9941' → '<uuid>@f9941'
    if (typeof userData[k] === 'string' && userData[k].startsWith('@')) userData[k] = uuid + userData[k];
  }
  return {
    ver: t.ver,
    importer: t.importer,
    imported: true,
    uuid,
    files,
    subMetas: {},
    userData,
  };
}
