# API说明

## 统一返回格式

```json
{
  "success": true,
  "data": {},
  "message": "",
  "meta": {
    "year": 2026,
    "periodType": "month",
    "periodValue": 5,
    "businessLines": [],
    "orgs": [],
    "metric": "",
    "unit": "",
    "dataSource": "",
    "updatedAt": ""
  }
}
```

错误返回：

```json
{
  "success": false,
  "data": null,
  "message": "错误说明",
  "errorCode": "ERROR_CODE"
}
```

## 接口清单

| 接口 | 方法 | 说明 |
|---|---|---|
| `/api/health` | GET | 健康检查 |
| `/api/kpi?year=2026` | GET | KPI 概览统一接口 |
| `/api/platform-data?year=2026` | GET | 平台聚合数据，供生产页面年度数据装载使用 |
| `/api/platform-trend?year=2026&month=5&businessLines=经代,OTO&metric=qj` | GET | 平台趋势统一接口 |
| `/api/org-analysis?year=2026` | GET | 机构分析 |
| `/api/team-analysis?year=2026` | GET | 队伍分析 |
| `/api/team-enhanced-analysis?year=2026&periodType=quarter&periodValue=2&businessLines=OTO,证保&orgs=上海` | GET | 队伍结构与产能分析；支持年度/季度/月度，输出司龄段、产能段、业务模式/机构 P25/P50/P75 及达标人数 |
| `/api/product-analysis?year=2026&dimension=product_mix&months=4,5,6&metric=gm` | GET | 产品结构，支持业务线、机构、月份和保费口径筛选 |
| `/api/targets?year=2026` | GET | 读取目标配置 |
| `/api/targets?year=2026` | POST | 保存目标配置并同步写入 `target_values` |
| `/api/import` | POST | 上传 Excel 并导入 |
| `/api/data-backup` | POST | 管理员创建数据库或项目数据 ZIP |
| `/api/data-backup` | GET | 管理员查询备份任务、下载地址及数据库 SHA-256 |
| `/api/data-backup/download/{filename}` | GET | 管理员下载已生成的 ZIP，支持 HTTP Range |

## 管理员全量数据访问

1. 通过 `POST /api/auth/login` 登录看板管理员账号。以下三个请求均携带 `Authorization: Bearer <登录会话Token>`，通过同一个看板 HTTPS 地址发送。
2. 向 `POST /api/data-backup` 提交 `{"scope":"project"}`，收到 `202` 后轮询 `GET /api/data-backup`。可以用 `root` 指定状态接口列出的备份目录，并用 `folder` 指定一级子目录。旧客户端省略 `scope` 时仍生成数据库备份。
3. 在 `job.status=success` 后请求 `job.downloadUrl`。保存 ZIP 后，用 `manifest.json` 中的 `sha256` 校验解压出的 `business_data.db`。只要 ZIP 仍保存在已配置的备份目录，原下载地址可以重试。

`business_data.db` 是完整 SQLite 一致性快照，含全部表及已提交的 WAL 数据，包括管理表。下载后可用 SQLite 客户端离线查询。项目模式同时归档服务器留存的工作簿、`excel/` 数据、参考表、目标导入文件、数据库索引的产品资料原件及已发布的历史市场研判。附属文件列表见清单的 `businessFiles`。这些文件在 SQLite 快照生成后读取，时间点可能与数据库快照相差一个归档窗口。

服务器以 `PRODUCT_CENTER_DATA_DIR` 和 `MARKET_ANALYSIS_DATA_DIR` 识别外置资料目录。产品原件缺失时项目归档失败并报告原因。配置密钥、服务日志、临时上传以及服务器从未保存或已经清理的原件不在归档范围内。完整备份含客户明细、账号与会话哈希，按管理员备份管理。AI 只读服务 Token 和普通账号没有下载权限。

## 兼容接口

为保证历史页面和外部书签不丢功能，暂时保留 `/api/data/{year}`、`/api/kpi/{year}`、`/api/product/{year}`、`/api/org-kpi/{year}`、`/api/targets/{year}`。当前生产页面读取链路已优先使用统一响应接口；兼容接口集中维护在 `backend/api/legacy.py`，响应头会返回 `X-API-Deprecated: true` 和 `X-API-Replacement`，后续删除前需先确认无人调用。
