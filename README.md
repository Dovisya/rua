# rua · 双摄像头机械臂工作台

用一个浏览器窗口同时看工作区全景和夹爪近景，按轴调节 AUBO i5H 的末端位姿。rua 用 Node.js 连接工控机，用 Three.js 显示机械臂和目标位置。没有硬件也可以先跑一遍抓取演示。

**[下载机械臂操作演示 · 高清中文字幕版 MP4](https://github.com/Dovisya/rua/releases/download/demo-2026-12-18/rua-demo-2026-12-18-zh.mp4)**　2 分 15 秒 · 1080 × 1920 · 511 MB　[视频详情与校验值](https://github.com/Dovisya/rua/releases/tag/demo-2026-12-18)

[快速开始](#快速开始) · [硬件与接线](docs/hardware.md) · [部署与排错](docs/setup.md) · [MIT 许可证](LICENSE)

![rua 离线演示，左侧为工作区全景，右侧为夹爪提起黑板擦的近景，下方为平移、旋转和夹爪按键](docs/demo.png)

*图中为离线仿真。两个视角来自同一个虚拟场景，没有使用工位实拍。*

## 快速开始

准备 Node.js 22.15 或更高版本、npm，以及支持 WebGL 2 的浏览器。

```sh
git clone https://github.com/Dovisya/rua.git
cd rua
npm ci
npm start
```

打开 [http://127.0.0.1:8740/](http://127.0.0.1:8740/)。这个端口只提供演示页，不加载工位配置，不启动 SSH，也没有设备控制接口。终端按 `Ctrl+C` 退出。

**试一次虚拟抓取**　点击「复位」，依次单击四次 `Z −`，点击「闭合」，再按 `Z +` 提起黑板擦。点击「打开」释放。单击任一视图右上角可放大，按 `Esc` 返回。

想在没有 Node.js 的电脑上演示，可以先运行 `npm run build:demo`，再复制项目根目录生成的 **仿真控制平台.html**，用浏览器打开。场景使用简化的几何夹持判定，不计算真实接触力。上面的按键顺序只适用于虚拟初始场景。

## 实体工作台

| 页面 | 用途 | 初始状态 |
| --- | --- | --- |
| `127.0.0.1:8740/` | 双视角虚拟抓取 | 完全离线 |
| `127.0.0.1:8741/` | 双路视频、基座系平移和旋转、夹爪 | 默认只读 |
| `127.0.0.1:8741/#full` | 关节与 TCP 调节、工具坐标系、力反馈、模拟点位和日志 | 默认只读 |

> [!WARNING]
> 8741 连接实体设备。启用实体单步后，单击方向键可直接请求一次真实运动。页面关闭、失焦、断网或退出单步都不能中止已提交的动作。现场必须具备独立的防护与急停措施。请先阅读[现场使用条件](docs/hardware.md#现场使用条件)。

```mermaid
flowchart LR
    UI["浏览器 · 双画面与控制键"] <-->|"本机 HTTP"| Mac["Mac · Node.js"]
    Mac <-->|"有线以太网 · OpenSSH"| IPC["Linux 工控机"]
    IPC <-->|"JSON-RPC"| Robot["AUBO i5H 控制柜"]
    Camera["全景采集卡 / USB 近景"] -->|"V4L2"| IPC
    IPC <-->|"Modbus RTU"| Grip["可选 · 电动夹爪"]
    Force["可选 · 六维力传感器"] -->|"ROS"| IPC
```

1. 按[硬件清单](docs/hardware.md)准备设备。视频可以单路接入，力传感器和夹爪均可留空。
2. 按[部署指南](docs/setup.md)填写本机配置，验证 SSH 主机身份，先部署只读版本。
3. 检查画面方向、控制柜状态和 TCP 偏移。在完整版里先用模拟调节确认坐标系与目标方向。模拟点位回放只更新模型。
4. 需要实机操作时，由现场负责人确认工位条件，再按部署指南启用单步。每次重新连接都要手动进入单步，rua 不会恢复或重放动作。

### 按键和反馈

- **平移与旋转**　`X / Y / Z` 改变工具中心点（TCP）的位置，`Rx / Ry / Rz` 绕所选轴旋转。正负方向基于所选坐标系。简版固定为基座系，每步 25 mm 或 5°。
- **精调**　完整版提供基座系、工具系和关节单步。四档平移为 2.5、5、25、50 mm，角度为 0.5、2.5、5、10°。实际姿态仍以控制柜反馈为准。
- **夹爪**　打开目标为 100%，闭合目标为 50%。单步和冷却期间暂停开度轮询，新读数返回前按键不可用。初始化会让夹爪向外张开。
- **反馈异常**　常规开度轮询异常仅在浏览器本地记录。掉落、结果未知或未决锁会提示现场核查。遇到未决状态请勿重复点击。

## 开发与测试

| 命令 | 作用 |
| --- | --- |
| `npm run build:web` | 构建浏览器脚本和独立仿真 HTML |
| `npm run build:ipc` | 打包工控机端 Node.js 服务，不连接设备 |
| `npm run build` | 同时构建两端 |
| `npm test` | Node.js 离线测试，覆盖指令校验、互斥、重连和协议 |
| `npm run test:python` | Python 标准库离线测试，模拟相机、串口和配置 |
| `npm run test:ui` | 需要本机 Google Chrome，使用离线页面和模拟控制柜测试界面 |

`tests/live.mjs` 和 `tests/smoke.mjs` 面向已运行的工作台，不属于上面的离线测试。普通开发无需配置工控机。

| 想改什么 | 从哪里开始 |
| --- | --- |
| 双画面、按键与样式 | [public/index.html](public/index.html) · [public/style.css](public/style.css) · [src/panel.js](src/panel.js) |
| 离线仿真 | [src/demo.js](src/demo.js) · [src/demo-scene.js](src/demo-scene.js) |
| 实体操作与夹爪反馈 | [src/manual.js](src/manual.js) · [src/gripper-ui.js](src/gripper-ui.js) |
| 本机服务、SSH 与重连 | [server.js](server.js) · [bridge.js](bridge.js) · [reconnect.js](reconnect.js) |
| 运动预检、步长和位姿 | [jog.js](jog.js) · [step.js](step.js) · [tcp.js](tcp.js) |
| 控制柜、视频、串口与力反馈 | [ipc/](ipc/) |

## 许可与来源

项目代码按 [MIT](LICENSE) 发布。三维场景由代码绘制，运动学尺寸来源标注在 [kinematics.js](src/kinematics.js)。第三方库保留各自的许可证，详见[第三方声明](THIRD_PARTY.md)。仓库不包含厂商固件、私有驱动、现场配置或采集数据。
