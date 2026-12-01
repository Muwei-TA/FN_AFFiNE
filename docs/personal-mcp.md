# 个人 MCP 连接

在 AFFiNE 的「设置 → 账户 → 个人 MCP 连接」创建凭据。只读凭据适合搜索和读取文档。要邀请成员或编辑文档，创建时选择读写，并将面板生成的地址和 Bearer 令牌复制到支持 Streamable HTTP 的客户端。实例入口为 `/api/mcp`，部署在子路径时保留该路径。

调用 `list_workspaces` 可取得当前账户已加入的工作区、角色和具体权限。记录中的 `Workspace.Users.Manage` 表示可以管理成员。将所选工作区的 ID 传给后续工具。例如，`list_members` 可取得成员的用户 ID，工作区所有者随后可调用：

```json
{
  "name": "set_member_role",
  "arguments": {
    "workspaceId": "<工作区 ID>",
    "userId": "<已加入成员的用户 ID>",
    "permission": "Admin"
  }
}
```

可以对多位成员分别执行此操作。将其中一人的角色改为 `Collaborator` 会撤销该用户的管理员权限。Web 端也可以在「工作区设置 → 成员」完成这两项操作。自托管工作区采用无固定席位上限的策略，邀请限流、加入审批和存储配额继续生效。

## 工具兼容性

个人接口基于 [affine-mcp-server v3.16.0 的工具清单](https://github.com/DAWNCR0W/affine-mcp-server/blob/v3.16.0/tool-manifest.json)。其中 117 项沿用上游名称，另有三项成员工具。调用 `tools/list` 获取当前凭据的工具和参数，指定工作区后服务端会检查账户的实时权限。

| 工具 | 个人接口的行为 |
| --- | --- |
| `list_workspaces`、`get_capabilities` | 返回当前账户的工作区或当前凭据的工具清单。 |
| `get_workspace`、`update_workspace`、`delete_workspace` | 使用上游参数 `id` 指定工作区。其他工作区工具使用 `workspaceId`。 |
| `list_docs`、`search_docs`、`find_doc_by_title`、`list_docs_by_tag` | 列表、计数、搜索和分页按调用者可读取的文档计算。 |
| `get_blob`、`upload_blob` | 下载时还需提供引用该附件的 `docId`。上传使用 `content` 传入文件内容。 |
| `list_members`、`invite_members`、`set_member_role` | 本仓库新增。读取成员、邀请和角色变更分别校验对应权限。 |
| 上游其余文档、块、数据库、白板、评论、历史、属性及组织工具 | 同名映射。文档读写受具体文档权限控制。扫描整个工作区组织结构的工具要求成员管理权限。 |
| `create_workspace`、`current_user`、`list_notifications`、`read_all_notifications`、`sign_in`、`update_profile`、`update_settings` | 这些实例或账户操作由 AFFiNE 客户端提供，个人 MCP 仅开放工作区操作。 |

工作区原有地址 `/api/workspaces/<id>/mcp` 和在该工作区签发的令牌继续按原范围工作。在账户设置中可轮换或撤销个人凭据。撤销对同一凭据的各代令牌生效。

部署本版本需要同时更新 Web、服务端和 Rust 原生模块，并运行仓库原有的数据库迁移流程。成员配额的数值字段以 `2147483647` 兼容旧客户端，新版成员设置显示「无上限」。
