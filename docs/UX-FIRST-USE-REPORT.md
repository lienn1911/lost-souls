# Threadline 首次使用体验记录

检查日期：2026-12-03。以完全不了解产品的新用户身份，先在隔离的本地 QA 数据库中完成注册、建项目、保存作业 brief、手动添加要求、保存报告版本，并查看桌面与 390px 手机界面；随后在 [线上网站](https://threadline-re40.onrender.com/) 的独立虚构项目中实际运行 AI 提取、AI 最终检查和 Ask Threadline。以下是使用中遇到的理解障碍和操作摩擦，按影响排序。

## 线上 AI 实测新增发现

状态说明：`Done` 表示代码已修改并通过本地验证。

线上测试项目名为 `QA AI Flow — Fictional Report`。brief 和报告都是虚构的，报告故意缺少若干要求。AI 从 brief 提取了 7 条带原文引述的建议；最终检查成功返回 7 项逐条分析；Ask Threadline 的“Before submission”也成功总结了缺项。

| 优先级 | 位置 | 实际遇到的情况 | 对新用户的影响与建议 | 修复状态 |
| --- | --- | --- | --- | --- |
| 高 | AI 最终检查 → 方法要求 | 要求是“解释招募方式和样本量”，报告只写“We surveyed 18 students”。结果标签却是 `evidence found`，说明正文又指出招募方式太薄弱，并提出补写问题。 | 只扫状态标签的人会误以为整条要求已满足；Submission 的“5 AI findings still need human confirmation”也未计入这条。建议把部分满足单列为“部分证据／仍需补充”，并纳入待处理数。 | Done |
| 高 | AI 提取 → 提交截止日 | AI 将“15 December 2026 前提交”提取成报告内容要求；最终检查对报告正文给出 `unable to determine`，让用户去确认提交日期。 | 截止日属于项目提交状态，不能靠报告正文验证。建议提取时将日期放入项目 deadline／提交清单，不作为正文逐项检查。 | Done |
| 中 | AI 提取 → 要求计数 | AI 提取完成后显示“7 active”，但 7 个“Confirm requirement”复选框初始都未勾。 | “active”容易被理解成已确认可用于检查；建议分别显示“7 条建议／0 条已确认”，并在进入检查前提示未确认数。 | Done |
| 中 | 保存 brief 与报告 | 点击保存后先看到“Saving…”，随后按钮恢复原文，但页面仍短暂显示“未保存草稿／没有版本”；几秒后才出现版本。确认多条要求后，Final check 也短暂显示仍有未确认要求。 | 用户可能重复点击或怀疑保存失败。建议请求完成与页面刷新作为同一个完成状态，保留明确的“保存成功”反馈。 | Done |
| 低 | 人工复核弹窗 | 对 `possible gap` 点击“Record human review”，Decision 默认是 `Human confirmed`。 | 新用户可能没改默认值就把缺项误记成已确认；建议依 AI 状态选择更安全的默认值，或要求主动选择。 | Done |

线上 AI 做得顺的地方：提取结果逐条附 brief 引文；检查明确指出字数、表格、第二个局限和参考文献数量的问题；“Open report”会高亮对应证据；Ask Threadline 也识别出招募方式需要补写，即使该条在最终检查里误标为 `evidence found`。线上检查结果不是成绩，也未验证真实文件上传或多人协作。
## 高优先级

| 位置 | 实际遇到的情况 | 为什么卡住 | 建议 | 修复状态 |
| --- | --- | --- | --- | --- |
| Assignment brief → Requirements 空状态 | 保存 brief 后仍显示“No requirements yet. Add the original brief, then ask ILMUcode to extract them.”，但 brief 已保存，且下方其实能手动添加要求。 | 文案与当前状态不符；新用户会以为只能等待 AI，或者以为刚才保存失败。 | brief 已存在时改成“尚未确认要求”，同时给出“提取要求”和“手动添加”两个可见入口。截图：[brief](../screenshots/qa-brief.png)。 | Done |
| Assignment brief → 手动添加要求 | “Add a requirement”藏在折叠区；展开后“Which source applies?”默认是“Manual clarification”，即使刚保存了 Brief #1。 | 以为新要求自然属于刚上传的 brief，实际保存后显示“Added manually”；来源关联需要用户主动发现并选择。 | 在保存 brief 后显露手动添加入口；若已有 brief，默认选最新 brief，或明确提示当前要求未关联源文件。 | Done |
| Final check → 检查与保存 | 页面先出现醒目的“Check with ILMUcode”，而“Save current version”在长输入框、文件选择器之后。 | 新用户会先想点检查，但前置条件是先保存版本；当前视觉顺序与任务顺序相反。 | 将“保存版本 → 运行检查”排成连续步骤；未保存时明确显示前置条件。桌面截图：[Final check](../screenshots/qa-check.png)，手机截图：[手机 Final check](../screenshots/qa-mobile-check.png)。 | Done |
| Final check → Submission | 同一屏出现“Saved report versions”“Report packages”“Lock report package”“Mark ready”“Record a hand-in”多个概念，说明分散在折叠区。 | 刚完成报告保存时，不容易判断这些动作的区别、先后顺序，以及哪个动作真正完成提交。 | 在 Submission 顶部给出简短三步流程：检查报告、去课程平台提交、回此处记录；在每个动作旁用一句话解释结果。当前页面虽然写了“不替你提交”，但没有把这些术语串起来。截图：[手机 Final check](../screenshots/qa-mobile-check.png)。 | Done |
## 中优先级

| 位置 | 实际遇到的情况 | 为什么不顺 | 建议 | 修复状态 |
| --- | --- | --- | --- | --- |
| Assignment brief → 保存后 | 保存后输入区域自动折叠为“Edit saved brief or upload a version”；主界面只显示“Brief #1”及时间，不直接显示 brief 摘要。 | 想核对刚保存的原文，需要再找折叠区或历史版本；容易怀疑内容是否正确保存。 | 在当前 brief 下显示前几行预览和“查看全文”，编辑保持单独动作。 | Done |
| Team progress → Add task | 打开任务弹窗时，Owner 默认“Unassigned”，但唯一成员已是我；Related requirements 也需要在密集表单中另行勾选。 | 单人新项目的第一次建任务，要做额外选择；若跳过，任务与 brief 的关系未建立。 | 单成员项目默认当前用户为 Owner；在提交前提示是否关联已有要求。截图：[手机任务表单](../screenshots/qa-mobile-add-task.png)。 | Done |
| Final check → 版本时间 | 保存后显示“03/12/2026, 11:26:25 am”，而任务日期输入在手机上显示“dd/mm/yyyy”。 | 日期展示受环境格式影响，跨地区用户可能把 03/12 读成 3 月 12 日。 | 用月份文字或统一的明确格式，并与项目时区一起展示。截图：[已保存报告](../screenshots/qa-report-saved.png)。 | Done |
| 手机导航 | 在手机上，侧栏功能入口全部收在汉堡菜单中；从 Final check 去 Team progress，需要先重新打开菜单。 | 在 brief、任务和报告之间反复切换时步骤较多；页面内也没有下一步入口。 | 在每个主流程页面底部提供“下一步”链接，或保留一条简短的流程导航。截图：[手机菜单](../screenshots/qa-mobile-menu.png)。 | Done |
## 已确认的顺畅点与测试边界

- 首页“Start a project”能直达注册，空项目页能明确引导建项目。
- 保存报告后会出现版本编号；改动已保存报告时，显示“Unsaved draft kept on this device.”，检查按钮会禁用，避免拿旧版本误检。
- 手机宽度 390px 时，Overview 和 Final check 均未出现横向溢出。
- QA 环境点击 AI 检查返回“ILMU_API_KEY is not configured on the server”，且提示保存的文件未改动。这是本地测试环境配置，不计作 UI 缺陷。线上 AI 文本流程已另行验证；多人协作、真实文件上传、实际课程平台提交未在本次检查中验证。

## 复现环境

运行 `scripts/start-local-qa.ps1 -Port 8031`，使用隔离的 `data/qa-8031` 数据；桌面视口 1365×850，手机视口 390×844。测试数据为 QA Research Report，brief 与报告均为虚构研究报告文字。

## 修复验证（2026-12-03）

- 后端回归测试：30 项执行，29 通过，1 项 PostgreSQL 集成测试因未设置独立测试数据库而跳过。新增测试覆盖“提交截止日不进入报告内容要求”和“有待回答问题的证据不能标为完全满足”。
- 本地浏览器实际走通：注册、建项目、保存 brief、手动添加并确认要求、打开任务表单、保存报告版本；桌面 1365×850 和手机 390×844 均已截图检查，手机无横向溢出。
- `Done` 均指代码及隔离测试环境已验证。线上现有项目里已经生成的截止日要求会保留，但会标为提交时间并排除在报告正文检查之外；项目负责人需要核对并设置项目截止日。

### 旧项目截止日修复补验

- 旧的截止日要求仍保留在项目列表，标为“Timing”；报告 AI 检查与报告版本哈希只使用正文要求。
- 未设置项目截止日时，项目负责人可从 brief 页面直接打开 Manage project 设置；准备提交也会提示该动作。
- 本地 API 回归测试验证了旧要求保留、检查排除截止日以及设置项目截止日后检查仍为当前版本；浏览器验证了标签、默认来源和编辑入口。
