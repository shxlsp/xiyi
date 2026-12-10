"use strict";
// 配置表行类型（工作流 A3）。纯类型，不依赖 cc，领域层 / 表现层共用。
//
// 硬约束 R2：数值倍率一律来自这些表，领域层代码里不写死 gameplay 数字。
// 表文件在 assets/resources/data/*.json，字段与这里一一对应（schema.ts 负责运行时校验）。
Object.defineProperty(exports, "__esModule", { value: true });
