#!/usr/bin/env node
// 生成 Cocos Creator 3.8.8 的最小 2D 引导场景（Canvas + Camera + 一个挂脚本的节点）。
//
// 为什么需要：「代码优先」路线只保留一个引导场景，其余节点全部运行时用代码建。
// 场景文件是 JSON，格式固定（取自编辑器自带的 scene-2d 模板），可以脚本生成，
// 不必打开编辑器 GUI。脚本组件用「压缩 uuid」引用（见 lib/cocos-uuid.mjs）。
//
// 用法:
//   node tools/cocos-scene.mjs --assets cocos-probe/assets --out scenes/probe.scene \
//        --script scripts/Probe.ts [--node Probe] [--name probe] [--size 750x1334] [--salt xiyi]
import fs from 'node:fs';
import path from 'node:path';
import { detUuid, compressUuid, compressUuidMin } from './lib/cocos-uuid.mjs';

function parseArgs(argv) {
  const opt = { assets: null, out: null, script: null, node: 'Probe', name: null, size: '750x1334', salt: 'xiyi' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--assets') opt.assets = argv[++i];
    else if (a === '--out') opt.out = argv[++i];
    else if (a === '--script') opt.script = argv[++i];
    else if (a === '--node') opt.node = argv[++i];
    else if (a === '--name') opt.name = argv[++i];
    else if (a === '--size') opt.size = argv[++i];
    else if (a === '--salt') opt.salt = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/cocos-scene.mjs --assets <assets 目录> --out <相对 assets 的 .scene 路径> --script <相对 assets 的 .ts 路径> [--node Probe] [--name probe] [--size 750x1334] [--salt xiyi]');
      process.exit(0);
    }
  }
  if (!opt.assets || !opt.out || !opt.script) {
    console.error('必须给 --assets / --out / --script');
    process.exit(2);
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const [W, H] = opt.size.split('x').map(Number);
const sceneName = opt.name || path.basename(opt.out, '.scene');
const sceneUuid = detUuid(opt.out, opt.salt);
const scriptUuid = detUuid(opt.script, opt.salt);

// 节点 / 组件的 _id 用「最小压缩 uuid」（22 字符），由路径 + 序号确定性派生
const idOf = (i) => compressUuidMin(detUuid(`${opt.out}#${i}`, opt.salt));

const V3 = (x, y, z) => ({ __type__: 'cc.Vec3', x, y, z });
const QUAT = { __type__: 'cc.Quat', x: 0, y: 0, z: 0, w: 1 };
const SIZE = (w, h) => ({ __type__: 'cc.Size', width: w, height: h });

const scene = [
  // 0 SceneAsset
  { __type__: 'cc.SceneAsset', _name: sceneName, _objFlags: 0, _native: '', scene: { __id__: 1 } },
  // 1 Scene（_id 必须等于场景 meta 的 uuid，由 cocos-meta.mjs 保证一致）
  {
    __type__: 'cc.Scene',
    _name: sceneName,
    _objFlags: 0,
    _parent: null,
    _children: [{ __id__: 2 }],
    _active: true,
    _components: [],
    _prefab: null,
    autoReleaseAssets: false,
    _globals: { __id__: 8 },
    _id: sceneUuid,
  },
  // 2 Canvas 节点
  {
    __type__: 'cc.Node',
    _name: 'Canvas',
    _objFlags: 0,
    _parent: { __id__: 1 },
    _children: [{ __id__: 3 }, { __id__: 15 }],
    _active: true,
    _components: [{ __id__: 5 }, { __id__: 6 }, { __id__: 7 }],
    _prefab: null,
    _lpos: V3(W / 2, H / 2, 0),
    _lrot: QUAT,
    _lscale: V3(1, 1, 1),
    _layer: 33554432, // UI_2D
    _euler: V3(0, 0, 0),
    _id: idOf(2),
  },
  // 3 Camera 节点
  {
    __type__: 'cc.Node',
    _name: 'Camera',
    _objFlags: 0,
    _parent: { __id__: 2 },
    _children: [],
    _active: true,
    _components: [{ __id__: 4 }],
    _prefab: null,
    _lpos: V3(0, 0, 0),
    _lrot: QUAT,
    _lscale: V3(1, 1, 1),
    _layer: 1073741824, // DEFAULT
    _euler: V3(0, 0, 0),
    _id: idOf(3),
  },
  // 4 Camera 组件（正交，UI 相机）
  {
    __type__: 'cc.Camera',
    _name: '',
    _objFlags: 0,
    node: { __id__: 3 },
    _enabled: true,
    __prefab: null,
    _projection: 0,
    _priority: 0,
    _fov: 45,
    _fovAxis: 0,
    _orthoHeight: 10,
    _near: 0,
    _far: 2000,
    _color: { __type__: 'cc.Color', r: 0, g: 0, b: 0, a: 255 },
    _depth: 1,
    _stencil: 0,
    _clearFlags: 7,
    _rect: { __type__: 'cc.Rect', x: 0, y: 0, width: 1, height: 1 },
    _aperture: 19,
    _shutter: 7,
    _iso: 0,
    _screenScale: 1,
    _visibility: 1108344832,
    _targetTexture: null,
    _id: idOf(4),
  },
  // 5 Canvas 的 UITransform
  {
    __type__: 'cc.UITransform',
    _name: '',
    _objFlags: 0,
    node: { __id__: 2 },
    _enabled: true,
    __prefab: null,
    _contentSize: SIZE(W, H),
    _anchorPoint: { __type__: 'cc.Vec2', x: 0.5, y: 0.5 },
    _id: idOf(5),
  },
  // 6 Canvas 组件
  {
    __type__: 'cc.Canvas',
    _name: '',
    _objFlags: 0,
    node: { __id__: 2 },
    _enabled: true,
    __prefab: null,
    _cameraComponent: { __id__: 4 },
    _alignCanvasWithScreen: true,
    _id: idOf(6),
  },
  // 7 Canvas 的 Widget（四边贴合屏幕）
  {
    __type__: 'cc.Widget',
    _name: '',
    _objFlags: 0,
    node: { __id__: 2 },
    _enabled: true,
    __prefab: null,
    _alignFlags: 45,
    _target: null,
    _left: 0,
    _right: 0,
    _top: 0,
    _bottom: 0,
    _horizontalCenter: 0,
    _verticalCenter: 0,
    _isAbsLeft: true,
    _isAbsRight: true,
    _isAbsTop: true,
    _isAbsBottom: true,
    _isAbsHorizontalCenter: true,
    _isAbsVerticalCenter: true,
    _originalWidth: 0,
    _originalHeight: 0,
    _alignMode: 2,
    _lockFlags: 0,
    _id: idOf(7),
  },
  // 8 SceneGlobals
  {
    __type__: 'cc.SceneGlobals',
    ambient: { __id__: 9 },
    shadows: { __id__: 10 },
    _skybox: { __id__: 11 },
    fog: { __id__: 12 },
    octree: { __id__: 13 },
    skin: { __id__: 14 },
  },
  // 9 AmbientInfo
  {
    __type__: 'cc.AmbientInfo',
    _skyColorHDR: { __type__: 'cc.Vec4', x: 0, y: 0, z: 0, w: 0.520833125 },
    _skyColor: { __type__: 'cc.Vec4', x: 0, y: 0, z: 0, w: 0.520833125 },
    _skyIllumHDR: 20000,
    _skyIllum: 20000,
    _groundAlbedoHDR: { __type__: 'cc.Vec4', x: 0, y: 0, z: 0, w: 0 },
    _groundAlbedo: { __type__: 'cc.Vec4', x: 0, y: 0, z: 0, w: 0 },
    _skyColorLDR: { __type__: 'cc.Vec4', x: 0.2, y: 0.5, z: 0.8, w: 1 },
    _skyIllumLDR: 20000,
    _groundAlbedoLDR: { __type__: 'cc.Vec4', x: 0.2, y: 0.2, z: 0.2, w: 1 },
  },
  // 10 ShadowsInfo
  {
    __type__: 'cc.ShadowsInfo',
    _enabled: false,
    _type: 0,
    _normal: V3(0, 1, 0),
    _distance: 0,
    _shadowColor: { __type__: 'cc.Color', r: 76, g: 76, b: 76, a: 255 },
    _maxReceived: 4,
    _size: { __type__: 'cc.Vec2', x: 512, y: 512 },
  },
  // 11 SkyboxInfo
  {
    __type__: 'cc.SkyboxInfo',
    _envLightingType: 0,
    _envmapHDR: null,
    _envmap: null,
    _envmapLDR: null,
    _diffuseMapHDR: null,
    _diffuseMapLDR: null,
    _enabled: false,
    _useHDR: true,
  },
  // 12 FogInfo
  {
    __type__: 'cc.FogInfo',
    _type: 0,
    _fogColor: { __type__: 'cc.Color', r: 200, g: 200, b: 200, a: 255 },
    _enabled: false,
    _fogDensity: 0.3,
    _fogStart: 0.5,
    _fogEnd: 300,
    _fogAtten: 5,
    _fogTop: 1.5,
    _fogRange: 1.2,
    _accurate: false,
  },
  // 13 OctreeInfo
  {
    __type__: 'cc.OctreeInfo',
    _enabled: false,
    _minPos: V3(-1024, -1024, -1024),
    _maxPos: V3(1024, 1024, 1024),
    _depth: 8,
  },
  // 14 SkinInfo
  { __type__: 'cc.SkinInfo', _enabled: false, _scale: 5 },
  // 15 脚本节点
  {
    __type__: 'cc.Node',
    _name: opt.node,
    _objFlags: 0,
    _parent: { __id__: 2 },
    _children: [],
    _active: true,
    _components: [{ __id__: 16 }, { __id__: 17 }],
    _prefab: null,
    _lpos: V3(0, 0, 0),
    _lrot: QUAT,
    _lscale: V3(1, 1, 1),
    _layer: 33554432,
    _euler: V3(0, 0, 0),
    _id: idOf(15),
  },
  // 16 脚本组件（__type__ = 脚本 uuid 的压缩形式，23 字符）
  {
    __type__: compressUuid(scriptUuid),
    _name: '',
    _objFlags: 0,
    node: { __id__: 15 },
    _enabled: true,
    __prefab: null,
    _id: idOf(16),
  },
  // 17 脚本节点的 UITransform（2D 节点必须有，否则 getComponent(UITransform) 为空）
  {
    __type__: 'cc.UITransform',
    _name: '',
    _objFlags: 0,
    node: { __id__: 15 },
    _enabled: true,
    __prefab: null,
    _contentSize: SIZE(W, H),
    _anchorPoint: { __type__: 'cc.Vec2', x: 0.5, y: 0.5 },
    _id: idOf(17),
  },
];

const outPath = path.join(path.resolve(opt.assets), opt.out);
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(scene, null, 2) + '\n');
console.log(`✓ 场景已写出 ${outPath}`);
console.log(`  场景 uuid  ${sceneUuid}`);
console.log(`  脚本 uuid  ${scriptUuid}  → __type__ ${compressUuid(scriptUuid)}`);
console.log(`  画布 ${W}×${H}，节点 ${opt.node}（挂 ${opt.script}）`);
console.log('  记得跑 node tools/cocos-meta.mjs 生成 / 同步 .meta');
