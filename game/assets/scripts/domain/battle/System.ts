// System 接口（方案 4.6.1）：World 持有一组 System，每步按顺序各跑一次，纯逻辑。
import { World } from './World';

export interface System {
    readonly name: string;
    update (world: World, dt: number): void;
}
