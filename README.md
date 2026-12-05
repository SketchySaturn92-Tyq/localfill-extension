# LocalFill 本地快填

一款**纯本地加密存储、零联网、零云端同步**的 Chrome / Edge (Manifest V3) 浏览器快捷填表插件。专为解决日常登录注册时反复手动输入手机号、邮箱、账号与密码的繁琐痛点而设计。

---

## 核心特性

1. **纯本地加密存储（高安全性）**
   - 使用浏览器原生 Web Crypto API：`PBKDF2-SHA256`（310,000 次迭代 + 随机 16 字节 Salt）派生密钥，配合 `AES-256-GCM`（每次写入均生成全新 12 字节随机 IV）对所有预设信息进行整体加密。
   - 磁盘（`chrome.storage.local`）中**只保存加密后的密文**，不存储任何明文密码或主密码，也不使用 `chrome.storage.sync` 云同步。
   - 解锁后的会话密钥仅驻留于浏览器关闭即销毁的 `chrome.storage.session` 内存中，并支持无操作自动锁定（默认 15 分钟）与随时一键手动锁定。
   - **最小权限原则**：仅申请 `storage`、`contextMenus`、`alarms`、`activeTab` 权限，无任何网络请求权限或外部 CDN 依赖。

2. **多维度快捷输入**
   - **网页输入框浮标 `⚡`**：聚焦手机号、邮箱、用户名、密码等输入框时，右侧出现轻量浮标，点击即可弹出智能排序的预设列表（支持 `Alt + Shift + F` 快捷键呼出）。
   - **智能识别与域名优先**：自动识别当前输入框语义（手机 / 邮箱 / 密码 / 账号）并结合当前网站域名优先排序；**账号套装**支持在登录页同时一键填入账号与密码。
   - **右键菜单快填**：在任意可编辑输入框中右键 → `LocalFill 本地快填` → 直接选择对应预设填入（菜单中绝不暴露明文密码）。
   - **弹窗一键填入 / 复制**：支持搜索、分类筛选、一键填入当前网页、安全复制（可选 10/20/45 秒后自动清空剪贴板）。

3. **强密码生成器与本地加密备份**
   - 内置密码学安全随机数（CSPRNG + 无模偏差采样）强密码生成器，支持 8–32 位长度与字符集自由组合，可一键保存为预设。
   - 支持导出 / 导入 `.localfill.json` **加密备份文件**（文件本身仍为 AES-256-GCM 密文，导入时必须输入主密码验证）。

---

## 安装指南（Chrome / Edge）

1. 下载或克隆本仓库到本地目录：
   ```bash
   git clone https://github.com/<你的用户名>/localfill-extension.git
   ```
2. 打开 Chrome 扩展程序管理页 `chrome://extensions/`（Edge 为 `edge://extensions/`）。
3. 打开右上角的 **「开发者模式」** 开关。
4. 点击左上角 **「加载已解压的扩展程序」**，选择本项目的根目录（包含 `manifest.json` 的文件夹）。
5. 建议将 **LocalFill 本地快填** 固定（Pin）在浏览器工具栏右上角，方便随时解锁或一键填表。

---

## 使用流程

1. **创建本地保险库**：首次点击插件图标，设置一个主密码（用于本地加解密，请务必牢记）。
2. **添加预设信息**：点击 `+ 新增`，选择类型（账号套装 / 手机号 / 邮箱 / 常用密码 / 自定义文本），填写名称与内容，可选绑定网站域名。
3. **快捷填表**：
   - 在网页输入框内点击右侧 `⚡` 浮标，或按 `Alt + Shift + F`；
   - 或在输入框右键选择 **LocalFill 本地快填**；
   - 或直接打开插件弹窗点击 **「填入网页」**。

---

## 项目结构

```text
localfill-extension/
├── manifest.json                 # Chrome MV3 扩展清单
├── package.json                  # 测试脚本配置（零第三方依赖）
├── icons/                        # 16x16 / 48x48 / 128x128 插件图标
├── src/
│   ├── shared/
│   │   ├── constants.js          # 存储键名、默认安全配置与分类定义
│   │   ├── crypto.js             # PBKDF2 + AES-256-GCM 加解密与强密码生成器
│   │   ├── vault.js              # 保险库 CRUD、域名规范化与备份校验
│   │   └── field-detector.js     # 输入框语义识别与隐私脱敏排序
│   ├── background/
│   │   └── service-worker.js     # 会话管理、自动锁定定时器、右键菜单与消息鉴权
│   ├── content/
│   │   └── content.js            # Shadow DOM 隔离浮标/下拉菜单与 React/Vue 兼容填充
│   └── popup/
│       ├── popup.html            # 扩展弹窗界面结构
│       ├── popup.css             # 弹窗样式
│       └── popup.js              # 弹窗交互逻辑
└── tests/                        # Node.js 内置测试套件 (node --test)
    ├── crypto.test.js
    ├── field-detector.test.js
    └── vault.test.js
```

---

## 本地测试

项目使用 Node.js 20+ 内置测试运行器，零外部依赖：

```bash
npm test
```

---

## 开源协议

[MIT License](LICENSE)

---

## 附：Windows 桌面托盘版（全系统通用）

除了浏览器扩展，项目在 `desktop/` 目录下还提供了原生 Windows 系统托盘程序（不依赖浏览器，可在任意软件、游戏、桌面客户端中使用）：

- **构建运行**：在 Windows 上运行 `powershell -ExecutionPolicy Bypass -File desktop\build.ps1` 即可使用系统内置 .NET Framework 编译生成 `desktop\LocalFill.exe`（约 32 KB，零外部依赖）。
- **全局快捷键**：在任何窗口输入框按下 **`Ctrl + Alt + F`**，即可呼出快捷填充窗口并自动填入手机号、邮箱或账号密码；支持开机自启动与 15 分钟无操作自动锁定。
- **纯本地加密**：数据保存于 `%LOCALAPPDATA%\LocalFill\vault.enc.json`，采用 `PBKDF2-SHA256 + AES-256-CBC + HMAC-SHA256` 加密。
