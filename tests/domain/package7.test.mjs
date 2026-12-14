// 第七包守卫：运行时 manifest 必须与交付层一致（图集重打包后忘 sync 会帧错位）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('resources manifest 与 art/game manifest 资产一致', () => {
    const a = 'art/game/manifest.json';
    const b = 'game/assets/resources/manifest.json';
    if (!fs.existsSync(a) || !fs.existsSync(b)) return; // VM 部分副本跳过
    const ma = JSON.parse(fs.readFileSync(a, 'utf8'));
    const mb = JSON.parse(fs.readFileSync(b, 'utf8'));
    assert.equal(mb.assets.length, ma.assets.length,
        'manifest 资产数不一致：先 art:pack 再 game:sync');
    const byId = new Map(ma.assets.map((x) => [x.tier + ':' + x.id, x]));
    for (const x of mb.assets) {
        const y = byId.get(x.tier + ':' + x.id);
        assert.ok(y, `交付层缺资产 ${x.id}`);
        assert.deepEqual(x.frames, y.frames, `帧矩形不一致 ${x.id}：先 art:pack 再 game:sync`);
    }
});
