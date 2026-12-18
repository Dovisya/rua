# 从空目录搭建工作台

[返回首页](../README.md) · [硬件清单与参数](hardware.md)

只看仿真时执行首页的 `npm ci` 和 `npm start` 即可。以下步骤用于有 **Mac、Linux 工控机及兼容控制柜** 的工位，按顺序先验证只读链路。

## 1. 准备两端环境

**Mac**　安装 Node.js ≥ 22.15、npm、Git 和系统 OpenSSH。从项目根目录执行以下命令。

```sh
npm ci
npm run build
npm test
```

**Linux 工控机**　使用普通账户，当前脚本约定家目录为 `/home/<用户名>`，程序路径为 `/usr/bin/node`、`/usr/bin/python3` 和 `/usr/sbin/ip`。检查 SSH 服务、Unix 套接字转发权限、`tar`、`flock`、`fuser` 与 `/dev/shm`。请用受维护的 Node.js 版本。以下是 Debian / Ubuntu 环境的依赖示例，按实际发行版选择包源。

```sh
sudo apt-get install openssh-server iproute2 util-linux psmisc tar python3 python3-opencv python3-serial v4l-utils usbutils
/usr/bin/node --version
/usr/bin/python3 -I -B -c 'import cv2, serial'
```

工控机不需要复制整个仓库，也不用运行 npm。请由管理员仅授予运行账户所需设备的访问权限，不要把串口或摄像头设为所有人可写。

**可选力反馈**　现有适配器依赖 `/opt/ros/noetic/setup.bash` 和 `~/forceDriver/devel/setup.bash`，启动 `forceDriver/force_sensor.launch`。该外部驱动不随本仓库分发。独立 ROS master 使用本机端口 11471。不具备上述环境时保持 `force: null`，视频可独立使用。

## 2. 填写本地配置

在 Mac 上复制模板。不要覆盖已有的工位配置。

```sh
cp -n config/site.example.json config/site.json
```

编辑 `config/site.json`。模板中的网络标识是示例值，原样使用会被拒绝。不要在此文件中写密码或密钥。设备识别方法见[硬件指南](hardware.md#网络和设备识别)。

| 字段 | 填写内容 |
| --- | --- |
| `allowMotion` | 首次安装保留布尔值 `false` |
| `ssh.adapterMac` | Mac 有线网卡的 MAC，使用冒号分隔 |
| `ssh.peer` | 工控机朝向 Mac 那一侧的 IPv6 链路本地地址，去掉 `%接口名`。程序在 Mac 上自动附加作用域 |
| `ssh.user` | 工控机普通 Linux 用户名 |
| `ssh.hostKeyAlias` | 本机 known_hosts 中已核验的 SSH 主机别名，例如 `lab-rua-ipc` |
| `robot.interface` | 工控机接控制柜的网卡名称 |
| `robot.source` | 上一行网卡的静态 IPv4 地址 |
| `robot.peer`、`robot.mac` | 控制柜 IPv4 地址及其有线 MAC |
| `devices.overviewCamera` | 全景视频的 `/dev/v4l/by-id/...` |
| `devices.usbCamera`、`devices.usbCameraId` | 近景视频的 by-id 路径、两段十六进制 USB ID |
| `devices.gripper`、`devices.force` | 两个独立的 `/dev/serial/by-id/...`，未安装则为 `null` |

例如，若某台相机在 `lsusb` 中显示 `abcd:1234`，则 `devices` 配置的写法如下。示例路径和数字需换成你的设备值。

```json
{
  "usbCamera": "/dev/v4l/by-id/usb-Example_Close-video-index0",
  "usbCameraId": ["abcd", "1234"],
  "overviewCamera": "/dev/v4l/by-id/usb-Example_Wide-video-index0",
  "gripper": null,
  "force": null
}
```

执行 `npm run check:site` 验证格式。该命令不联网，也不能确认电气连接、设备身份或机械参数。文件已被 Git 忽略，请勿用 `git add -f` 强行提交。

## 3. 验证 SSH 主机

首次使用时，先请工控机管理员从可信控制台提供主机公钥指纹。用与配置一致的用户名、主机别名和目标地址在 Mac 终端建立一次连接，确认指纹一致后再信任。下面的 `enN` 指 **Mac 的有线接口**，整条命令中的示例均需替换。

```sh
ssh -6 -o HostKeyAlias=lab-rua-ipc -o StrictHostKeyChecking=ask operator@fe80::abcd%enN true
```

工作台固定启用 `StrictHostKeyChecking=yes`。若指纹变化，先查明原因，勿关闭校验。参见 [OpenSSH 主机密钥选项](https://man.openbsd.org/ssh_config#HostKeyAlias)。有线网提供网络链路，SSH 提供登录认证和私有套接字转发。

## 4. 部署并验证只读连接

部署前停止旧工作台，确认设备静止、无待执行或需核查的动作。只在已核实身份的工控机上安装。Mac 终端执行以下命令。

```sh
npm run deploy
npm run start:live
```

- 部署只写入工控机 `~/.local/share/rua-public/`。脚本发送打包后的控制服务、Python 脚本和运行所需的 `site.json`，其中不包含 SSH 配置。检测到正在运行的实例或未决记录会停止安装。部署本身不会启动运动。
- 启动后打开 [工作台](http://127.0.0.1:8741/) 或 [完整版](http://127.0.0.1:8741/#full)。也可以在配置和部署完成后双击 Mac 上的 `启动 rua.command`。两种启动方式选其一，保留终端窗口。
- 优先使用已配置的 SSH 公钥。如果出现密码提示，仅在自己的终端输入。工作台将本次口令留在进程内存中以支持自动重连。运行期间同一 Mac 用户可通过私有套接字复用 SSH 登录权限，仅在可信账户下运行。退出用 `Ctrl+C`。
- 确认页面显示只读状态、型号和反馈符合预期、视频方向正确。在 `/#full` 确认当前工具偏移、坐标系及姿态。停用的通道没有画面或数据是正常的。
- Mac 网站只监听回环地址。不要把 8741 反向代理到公网、做端口映射或上传运行配置到静态网站。离线演示可以独立使用。

## 5. 实体单步的启用条件

只有现场负责人已按[现场使用条件](hardware.md#现场使用条件)核实设备、负载、参数、防护与急停后，才可以考虑启用。停止工作台后，将本地配置的 `allowMotion` 改为布尔值 `true`，重新部署并启动。若只需要观看视频，保持 `false` 即可。

Mac 与工控机都需要允许操作，进入页面后仍要手动开启实体单步。简版通过右上角的手形按钮进入。**进入后单击方向键就会请求一次实体运动，无二次确认。** 完整版还可选择关节、末端和坐标系。不要把离线抓取示例的按键序列用于实体设备。

每步都会校验新鲜状态、当前会话与一次性授权。重连只恢复通信和视频，不补发点击。更换配置后须重新部署并重启，避免两端参数不同。切回只读也应把两端配置一同更新。

## 常见问题

| 现象 | 排查顺序 |
| --- | --- |
| `npm start` 看不到实拍 | 8740 是虚拟场景。硬件版要单独配置、部署并启动 8741 |
| 提示找不到适配器 | 核对实际网卡 MAC、链路本地 IPv6 与网口状态。不会自动回退到 Wi-Fi |
| 认证失败或密钥变化 | 复核主机指纹、别名及账户权限，解决后重新启动工作台。勿在 Issues 上传口令或私钥 |
| 画面单路中断 | 检查数据线、by-id 路径、VID/PID、视频格式和占用情况。用 `fuser <设备路径>` 查看占用，不强行接管设备 |
| 页面提示协议不一致 | 核对两端来自同一提交，停止旧版并重新部署，刷新浏览器 |
| 夹爪按钮灰色 | 检查是否处于只读、冷却、未初始化、当前开度已达目标或反馈失效。确认型号与现场状态后再操作 |
| 锁定、掉落、未确认、TCP 偏差 | 停止操作，核查现场、控制柜队列、实际姿态、TCP 配置和日志。禁止反复发送、直接删除未决记录或放宽阈值 |
| 端口被占用 | 确认已有服务的来源，勿同时启动两个工位控制端 |

提交问题时请附版本、操作系统、复现步骤及脱敏后的错误文字。移除用户名、网络标识、设备序列号和现场画面。
