-- The task trigger is now a bare slash followed by a space (`/ 明天 15:00 开会`).
-- Keep the optional AI prompt copy in sync with the new prefix.
UPDATE ai_prompt_templates
SET
  name = replace(name, '/todo', '/'),
  description = replace(description, '/todo', '/'),
  instruction = replace(instruction, '/todo', '/'),
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = workspace_id || '_aiprompt_ai-todo'
  AND seed_key IS NULL;
