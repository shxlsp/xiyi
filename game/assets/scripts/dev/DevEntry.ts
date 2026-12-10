// dev 场景入口（assets/scenes/dev.scene）：按 URL 参数在「可玩切片」和「资源自检」之间切。
//
//   index.html            → 正式流程（Game）+ 调试桥
//   index.html?mode=selfcheck → 资源自检画廊（dev/ResSelfCheck）
//
// 正式场景 game.scene 直接挂 Game.ts，不经过这里。
import { _decorator, Component } from 'cc';
import { Game } from '../Game';
import { ResSelfCheck } from './ResSelfCheck';
import { DebugBridge } from './DebugBridge';

const { ccclass } = _decorator;

@ccclass('DevEntry')
export class DevEntry extends Component {
    start (): void {
        const g = globalThis as any;
        const search = g.location && g.location.search ? String(g.location.search) : '';
        const mode = new URLSearchParams(search).get('mode');

        if (mode === 'selfcheck') {
            this.node.addComponent(ResSelfCheck);
            return;
        }
        const game = this.node.addComponent(Game);
        new DebugBridge(game);
    }
}
