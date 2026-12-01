# AFFiNE 飞牛原生套件

适用于飞牛 fnOS x86_64（Intel / AMD），最低版本为已验证的 fnOS 1.2.0401。套件自带 AFFiNE Web 与服务端、Node.js 22、PostgreSQL 16、pgvector 和 Redis。运行由应用中心管理，运行时无需 Docker。

## 安装与访问

1. 在飞牛「应用中心 → 手动安装」选择安装数据卷，上传 `AFFiNE-2026.11.30-canary.907-fnos-x86_64-r909.fpk`。本地构建默认生成未签名包，设备须允许相应安装方式。
2. 在向导填写浏览器实际使用的 HTTP(S) 地址，例如 `http://192.168.1.10:13010`。使用反向代理时填其完整 HTTPS 地址，并通过同一地址访问。飞牛桌面图标仍打开设备的 13010 端口。
3. 首次进入 AFFiNE 时创建应用管理员。请在隔离或可信网络内完成初始化，再开放服务给其他用户。修改访问地址后，在应用中心停用并重新启用 AFFiNE，使 WebSocket 采用新地址。

Web 服务监听 TCP 13010。Redis 只在 IPv4 回环地址的 TCP 16379 上监听，并启用认证。PostgreSQL 只监听包用户私有目录中的 Unix 套接字。原生实例使用独立数据，已有 Docker 实例的数据需要另行迁移。

当前包包含 AFFiNE 的日期版 canary。上游同步协议对日期版客户端有约 62 天的有效期限，长期部署需换用更新或稳定渠道的构建。

## 升级和冷备份恢复

1. 在应用中心停用 AFFiNE，确认状态为「已停用」。用 `readlink -f /var/apps/affine/var` 找到实际数据目录。
2. 备份整个数据目录，保留文件的数字 UID/GID、权限和扩展属性。目录内包括 `postgres/`、`redis/`、`.affine/`（配置、签名私钥和附件）及运行日志。请将备份存放在目录外，并限制访问。
3. 在同一应用上手动安装更高修订号的 FPK。升级沿用现有访问地址和数据。若旧实例还没有在启动配置中指定访问地址，通过新版的「应用设置」保存地址，然后停用并重新启用。
4. 恢复前停用应用，将现有数据目录移到同一数据卷上的备用位置。将校验过的冷备份还原到原路径，保留原有权限和扩展属性，再启动应用。使用已安装版本兼容的 PostgreSQL 主版本和数据格式。恢复完成后验证账号、工作区和文档。

以下命令以拥有备份目录权限的管理员环境执行，示例保留 GNU tar 支持的 ACL 和扩展属性。

```sh
data_dir=$(readlink -f /var/apps/affine/var)
tar --numeric-owner --acls --xattrs --xattrs-include='*' \
  -cpf /path/to/backup/affine.tar -C "$(dirname "$data_dir")" "$(basename "$data_dir")"
sha256sum /path/to/backup/affine.tar
```

已在 PVE 隔离环境的 fnOS 1.2.0401 验证从 `2026.11.30-907` 原位升级至 `2026.11.30-909`，以及将 `-907` 冷备份还原给 `-909`。恢复后原管理员可重新登录，工作区、文档正文和签名私钥均通过核对。两个修订使用相同的 AFFiNE 版本和 PostgreSQL 主版本。

## 构建

准备能运行 `linux/amd64` 镜像的 Docker、[fnpack 1.3.3](https://developer.fnnas.com/docs/cli/fnpack/)、Python 3、curl 和 `sha256sum`，然后在仓库根目录执行：

```sh
packaging/fnos/build.sh
```

FPK 和 SHA-256 文件默认在 `packaging/fnos/dist/`。Docker 用于提取构建产物。设置 `FNOS_SIGN=1` 可使用已导入 fnpack 的飞牛开发者证书签名。

封装使用 AFFiNE 官方 `2026.11.30-canary.907` Linux 镜像中的 Web 和服务端构建，来源提交为 `6ba9044458fb`。该提交与本项目打包起点 `7e27087a5342` 之间的改动限于 Android 和 iOS 客户端。FPK 清单版本为 `2026.11.30-909`，服务端版本仍为上游的 `2026.11.30-canary.907`。镜像摘要和许可证随包附带。

## 验证解包后的运行环境

在 x86_64 飞牛上用普通用户解包后运行测试。测试使用临时目录和回环地址，覆盖访问地址校验、WebSocket 允许的浏览器来源、首次迁移、Web、数据库扩展和重启后的数据持久性。

```sh
mkdir -p /tmp/affine-fpk-test/app
tar -xzf AFFiNE-2026.11.30-canary.907-fnos-x86_64-r909.fpk -C /tmp/affine-fpk-test
tar -xzf /tmp/affine-fpk-test/app.tgz -C /tmp/affine-fpk-test/app
packaging/fnos/test-lifecycle.sh /tmp/affine-fpk-test
```
