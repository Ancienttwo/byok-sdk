/**
 * The skills this app writes itself for the Tools catalog (#2896): one `SKILL.md` each, shipped inside the Host and
 * written to disk when the person adds one. Their text is the source of truth; `catalog.ts` lists them.
 */

export const XIAOHONGSHU_WRITING = `---
name: xiaohongshu-writing
description: 按小红书的风格写笔记：吸引人的标题、口语化正文、分段和表情、结尾互动和话题标签。Use when the user asks for a 小红书 / Xiaohongshu (RED) post, a 种草 note, or a social post in that style.
---

# 小红书写作

帮用户把一件事写成一篇小红书笔记。

## 先问清楚（缺什么问什么，一次问完）
- 写什么：产品、地方、经历、教程还是观点
- 给谁看：读者是谁，他们关心什么
- 用户自己的真实感受或数据：没有就不要编

## 写法
1. 标题：20 字以内，给出具体好处或反差，可以用数字（「3 步」「一周」）。给 3 个备选。
2. 开头两句就说清楚「为什么值得看」。
3. 正文分 3–6 小段，每段一个要点，口语化，短句；每段前可放一个贴切的表情。
4. 有步骤就用 1️⃣ 2️⃣ 3️⃣；有对比就写清前后差别。
5. 结尾一句互动（提问或邀请分享），再加 5–8 个话题标签，如 #好物分享。
6. 全文 300–800 字。

## 不要
- 不编造价格、功效、数据或亲身体验；用户没给的写成「可以补充你的真实感受」。
- 不写医疗、投资承诺，不夸大。
- 不抄别人的笔记。

交付：标题备选 + 正文 + 话题标签，方便用户直接复制。
`;

export const WEEKLY_REPORT = `---
name: weekly-report
description: 把一周做的事整理成清楚的周报：本周完成、数据、问题和风险、下周计划。Use when the user asks for a 周报 / weekly report / status update, or pastes notes to turn into one.
---

# 写周报

把用户给的零散记录（聊天、待办、笔记）整理成一份周报。

## 结构
1. **一句话总结**：这周最重要的结果。
2. **本周完成**：3–7 条，每条以结果开头（「上线了…」「完成了…」），能量化就写数字。
3. **进行中**：做到哪一步、预计什么时候完成。
4. **问题和风险**：卡在哪里、需要谁帮什么忙。没有就写「暂无」。
5. **下周计划**：3–5 条，可衡量。

## 规则
- 只用用户给的事实；缺的信息列在最后「待补充」里，不要编。
- 语气客观简洁，少用形容词。
- 如果用户给了公司的固定格式，按那个格式来。
- 默认中文；用户要英文就写英文。

交付：可以直接发出去的周报全文。
`;

export const MEETING_MINUTES = `---
name: meeting-minutes
description: 把会议记录、录音转写或聊天记录整理成会议纪要：结论、待办（谁、做什么、什么时候）、未决问题。Use when the user asks for 会议纪要 / meeting minutes / meeting notes or a summary of a meeting.
---

# 会议纪要

把用户给的会议材料整理成一份纪要。

## 结构
- **会议**：主题、日期、参会人（材料里有才写）
- **结论**：已经定下来的事，每条一句话
- **待办**：表格，列为「事项 / 负责人 / 截止时间」；材料里没说负责人或时间就写「待定」
- **未决问题**：还没有结论、需要下次再议的事
- **要点摘要**：按议题分段，每段 2–4 句

## 规则
- 只写材料里有的内容，不补充、不猜测；听不清或有歧义的地方标「（待确认）」。
- 去掉寒暄和重复，保留数字、日期和原话里的关键承诺。
- 待办要具体到动作，不写「跟进一下」这种空话。

交付：可以直接发给参会人的纪要。
`;

export const EMAIL_REPLY = `---
name: email-reply
description: 帮用户读懂一封邮件并起草得体的回复：先说要点，再给回复草稿，语气可选正式或轻松。Use when the user pastes an email and asks how to reply, or asks to write or polish an email.
---

# 写邮件和回邮件

## 回邮件
1. 先用 2–3 句话说清楚这封邮件要什么、有没有截止时间。
2. 如果需要用户做决定（同意、拒绝、改时间），先问用户，再写回复。
3. 回复草稿：称呼、一句回应、正文（每段一件事）、下一步、署名留空。

## 写新邮件
- 主题一行说清目的。
- 第一段就写请求或结论，再写背景。
- 结尾写明希望对方做什么、什么时候之前。

## 规则
- 语气默认礼貌简洁；用户要求正式或轻松就照做。
- 不替用户承诺他没说过的事；不确定的写成「（请确认）」。
- 用对方邮件的语言回复，除非用户另有要求。

交付：可以直接复制的邮件正文，主题单独一行。
`;
