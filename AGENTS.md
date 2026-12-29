# 協作與 PR 規範（Claude Code 開發 / Antigravity 審查）

- 所有改動必須喺新 branch 開發並開 PR 到 `main`，唔好直接 push 去 `main`。
- 每個 PR 描述必須列出：改動摘要、影響檔案、自測方式、已知假設。
- 本儲存庫為公開 repo，嚴禁提交任何密鑰、token、試算表編號或真實學生資料。
- 當 PR 收到標示 `[CHANGES_REQUESTED]` 嘅 review comment：
  - 優先修正所有標為 `Blocker` 嘅項目；`Nit` 屬可選。
  - 修正後 push 到同一條 branch，並喺 PR 留言簡述已修正項目同自測方式。
- 唔好自行 merge PR，等收到 `[LGTM]` 後由 Jacky 決定合併。

## 參考文件

- 改動前先睇相關原則：[產品](docs/PRODUCT.md)、[設計](docs/DESIGN.md)、[保安同私隱](docs/SECURITY.md)。
- 改完 `index.html` 後，按 [verify](.claude/skills/verify/SKILL.md) 檢查，並將結果寫入 PR「自測方式」。
