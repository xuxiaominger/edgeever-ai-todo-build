-- Install the reusable /todo AI instruction in existing workspaces. New
-- workspaces receive the same custom prompt from workspace provisioning.
INSERT OR IGNORE INTO ai_prompt_templates (
  id, workspace_id, seed_key, action, parameter_kind, result_mode,
  name, description, instruction,
  name_customized, description_customized, instruction_customized,
  created_at, updated_at
)
SELECT
  id || '_aiprompt_ai-todo',
  id,
  NULL,
  'custom',
  'none',
  'replace',
  'AI 待办（/todo）',
  '把以 /todo 开头的行解析成带截止时间的 Markdown 待办任务',
  '把笔记里以 /todo 开头的每一行转换成 Tasks 插件可识别的 Markdown 待办；其他内容保持原样。

当前本地日期：{{date}}（{{weekday}}）
当前本地时间：{{time}}

规则：
1. 每行一个任务。只处理允许前置空格的 /todo 行；不要新增、合并、拆分或重排任务。
2. 删除 /todo 前缀，把时间表达按上面的当前日期和时间解析为绝对日期/时间。例如“明天下午三点”“周五前”“今晚 8 点”“每周一”。没有足够信息时不要猜测日期。
3. 输出行以 `- [ ] 描述` 开头。有截止时间时追加 `[due:: YYYY-MM-DD HH:mm]`；只有日期时追加 `[due:: YYYY-MM-DD]`。时间用 24 小时制。
4. 仅当原文明确提及时追加：[remind:: YYYY-MM-DD HH:mm]、[scheduled:: YYYY-MM-DD]、[priority:: highest|high|medium|low|lowest]、[repeat:: …]。
5. 如果句首的时间词只是安排时间（如“明天下午三点开会”），把“开会”作为任务描述，不要把时间词留在描述里。
6. 只返回转换后的完整笔记文本；不要代码块、解释或额外标记。没有 /todo 行时原样返回。',
  1, 1, 1,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM workspaces;
