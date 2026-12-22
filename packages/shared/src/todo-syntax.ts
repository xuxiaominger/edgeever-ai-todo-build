/**
 * Deterministic slash-task syntax. This parser runs on-device: it never asks an AI
 * provider to guess a date. A line beginning with `/ ` is converted to a
 * standard Markdown task with Tasks-plugin fields.
 *
 * `/ 明天 15:00 开会 [remind:: 明天 14:30] [scheduled:: 明天]`
 * becomes
 * `- [ ] 开会 [scheduled:: 2026-12-22] [due:: 2026-12-22 15:00] [remind:: 2026-12-22 14:30]`.
 */
export type TodoSyntaxPriority = "highest" | "high" | "medium" | "low" | "lowest";

export type TodoSyntaxTask = {
  description: string;
  due?: string;
  remind?: string;
  scheduled?: string;
  start?: string;
  repeat?: string;
  priority?: TodoSyntaxPriority;
};

type DateMatch = {
  date: Date;
  rest: string;
  /** A bare weekday (周一) should move to next week when its time already passed today. */
  weekdayWithoutPrefix?: boolean;
  /** 今晚 / 明晚 imply an evening time when the time has no period word. */
  evening?: boolean;
};

type TimeMatch = { hour: number; minute: number; second: number; rest: string; explicit: boolean };
/** `rejected` marks text that clearly is a clock time but is out of range. */
type TimeParse = TimeMatch | { rejected: true };
type TemporalMatch = { date: Date; hour: number | null; minute: number | null; second: number | null; rest: string };
/** A relative offset ("30秒后") resolves to an exact instant, not a clock time. */
type RelativeMatch = { at: Date; rest: string } | { rejected: true };

const CHINESE_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

const CHINESE_NUMBER_PATTERN = "[零〇一二两三四五六七八九十百]+";
const WEEKDAY_CHARACTERS: Record<string, number> = {
  日: 0, 天: 0, 1: 1, 一: 1, 2: 2, 二: 2, 3: 3, 三: 3, 4: 4, 四: 4, 5: 5, 五: 5, 6: 6, 六: 6, 7: 0,
};

const parseNumberText = (input: string): number | null => {
  const text = input.trim();
  if (/^\d+$/u.test(text)) return Number(text);
  if (!new RegExp(`^${CHINESE_NUMBER_PATTERN}$`, "u").test(text)) return null;
  let total = 0;
  let current = 0;
  for (const character of text) {
    if (character === "百") {
      total += (current || 1) * 100;
      current = 0;
    } else if (character === "十") {
      total += (current || 1) * 10;
      current = 0;
    } else {
      current = current * 10 + CHINESE_DIGITS[character]!;
    }
  }
  return total + current;
};

const startOfLocalDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());

const addDays = (date: Date, days: number) => {
  const next = startOfLocalDay(date);
  next.setDate(next.getDate() + days);
  return next;
};

const makeLocalDate = (year: number, month: number, day: number): Date | null => {
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
};

const pad2 = (value: number) => String(value).padStart(2, "0");
const formatDate = (date: Date) =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
/** Seconds are only emitted when non-zero, so existing minute-precision output is unchanged. */
const formatDateTime = (date: Date, hour: number, minute: number, second = 0) =>
  `${formatDate(date)} ${pad2(hour)}:${pad2(minute)}${second ? `:${pad2(second)}` : ""}`;

const trimLeadingSeparators = (value: string) =>
  value.replace(/^[\s,，、:：]+/u, "").trimStart();

const RELATIVE_UNIT_MS: Record<string, number> = {
  秒: 1_000,
  秒钟: 1_000,
  分: 60_000,
  分钟: 60_000,
  分鐘: 60_000,
  小时: 3_600_000,
  小時: 3_600_000,
  钟头: 3_600_000,
  鐘頭: 3_600_000,
};

/**
 * Parse "30秒后" / "5分钟后" / "2小时后" into an exact instant. Offsets keep
 * sub-minute precision, which a clock-time phrase cannot express.
 */
const consumeRelativeOffset = (input: string, now: Date): RelativeMatch | null => {
  const match = /^(\d+|[零〇一二两三四五六七八九十百]+)\s*(秒钟|秒|分钟|分鐘|分|小时|小時|钟头|鐘頭)\s*(?:之)?后/u.exec(input);
  if (!match) return null;
  const count = parseNumberText(match[1]!);
  const unitMs = RELATIVE_UNIT_MS[match[2]!];
  if (count === null || count < 0 || unitMs === undefined) return { rejected: true };
  const deltaMs = count * unitMs;
  // Cap at ~1 year so a typo cannot schedule an absurd instant.
  if (!Number.isFinite(deltaMs) || deltaMs > 366 * 24 * 60 * 60 * 1000) return { rejected: true };
  return {
    at: new Date(now.getTime() + deltaMs),
    rest: trimLeadingSeparators(input.slice(match[0].length)),
  };
};

const consumeDatePrefix = (input: string, now: Date): DateMatch | null => {
  const fullDate = /^(\d{4})\s*(?:年|[-/.])\s*(\d{1,2})\s*(?:月|[-/.])\s*(\d{1,2})\s*(?:日|号)?/u.exec(input);
  if (fullDate) {
    const date = makeLocalDate(Number(fullDate[1]), Number(fullDate[2]), Number(fullDate[3]));
    if (date) return { date, rest: trimLeadingSeparators(input.slice(fullDate[0].length)) };
  }

  const monthDay = /^(\d{1,2})\s*月\s*(\d{1,2})\s*(?:日|号)?/u.exec(input);
  if (monthDay) {
    let date = makeLocalDate(now.getFullYear(), Number(monthDay[1]), Number(monthDay[2]));
    if (date) {
      if (date.getTime() < startOfLocalDay(now).getTime()) {
        date = makeLocalDate(now.getFullYear() + 1, Number(monthDay[1]), Number(monthDay[2]));
      }
      if (date) return { date, rest: trimLeadingSeparators(input.slice(monthDay[0].length)) };
    }
  }

  const relative = /^(大后天|后天|明天|明日|今天|今日|今晚|明晚)/u.exec(input);
  if (relative) {
    const word = relative[1]!;
    const offset = word === "大后天" ? 3 : word === "后天" ? 2 : word === "明天" || word === "明日" || word === "明晚" ? 1 : 0;
    return {
      date: addDays(now, offset),
      rest: trimLeadingSeparators(input.slice(relative[0].length)),
      ...(word === "今晚" || word === "明晚" ? { evening: true } : {}),
    };
  }

  const weekday = /^(下下|下|这|本)?\s*(?:周|星期|礼拜)\s*([一二三四五六日天1-7])/u.exec(input);
  if (weekday) {
    const target = WEEKDAY_CHARACTERS[weekday[2]!];
    if (target !== null) {
      const prefix = weekday[1] ?? "";
      let daysAhead = (target - now.getDay() + 7) % 7;
      if (prefix === "下") daysAhead += 7;
      else if (prefix === "下下") daysAhead += 14;
      return {
        date: addDays(now, daysAhead),
        rest: trimLeadingSeparators(input.slice(weekday[0].length)),
        weekdayWithoutPrefix: !prefix,
      };
    }
  }

  const offsetDays = /^(\d+|[零〇一二两三四五六七八九十百]+)\s*天(?:之)?后/u.exec(input);
  if (offsetDays) {
    const count = parseNumberText(offsetDays[1]!);
    if (count !== null && count >= 0 && count <= 3650) {
      return { date: addDays(now, count), rest: trimLeadingSeparators(input.slice(offsetDays[0].length)) };
    }
  }

  return null;
};

const PERIOD_WORDS = ["凌晨", "清晨", "早上", "早晨", "上午", "中午", "下午", "傍晚", "晚上", "夜里", "夜间", "夜晚"];

const applyPeriod = (hour: number, period: string): number | null => {
  let result = hour;
  if (["下午", "傍晚", "晚上", "夜里", "夜间", "夜晚"].includes(period) && result < 12) result += 12;
  else if (period === "中午" && result < 6) result += 12;
  else if (["凌晨", "清晨", "早上", "早晨", "上午"].includes(period) && result === 12) result = 0;
  return result >= 0 && result <= 23 ? result : null;
};

const consumeTimePrefix = (input: string, defaultEvening: boolean): TimeParse | null => {
  let rest = input;
  let period = "";
  let explicitPeriod = false;
  for (const candidate of PERIOD_WORDS) {
    if (rest.startsWith(candidate)) {
      period = candidate;
      explicitPeriod = true;
      rest = rest.slice(candidate.length).trimStart();
      break;
    }
  }
  if (!period && defaultEvening) period = "晚上";

  let hour: number | null = null;
  let minute = 0;
  let second = 0;
  let consumed = 0;
  // `HH:mm` and `HH:mm:ss`. The trailing guard rejects a dangling `:3`, so a
  // malformed seconds part fails loudly instead of silently firing early.
  const colonTime = /^(\d{1,2})\s*[:：]\s*(\d{2})(?:\s*[:：]\s*(\d{2}))?(?!\s*[:：]?\d)/u.exec(rest);
  if (colonTime) {
    hour = Number(colonTime[1]);
    minute = Number(colonTime[2]);
    second = colonTime[3] === undefined ? 0 : Number(colonTime[3]);
    consumed = colonTime[0].length;
  } else {
    const dotTime = new RegExp(
      `^(\\d{1,2}|${CHINESE_NUMBER_PATTERN})\\s*[点时]钟?(?:\\s*(?:(半)|(\\d{1,2}|${CHINESE_NUMBER_PATTERN})\\s*分?))?(?:\\s*(\\d{1,2}|${CHINESE_NUMBER_PATTERN})\\s*秒)?`,
      "u",
    ).exec(rest);
    if (dotTime) {
      hour = parseNumberText(dotTime[1]!);
      if (dotTime[2] === "半") minute = 30;
      else if (dotTime[3]) minute = parseNumberText(dotTime[3]) ?? -1;
      if (dotTime[4]) second = parseNumberText(dotTime[4]) ?? -1;
      consumed = dotTime[0].length;
    }
  }
  if (hour === null) return null;
  // A recognized but out-of-range clock time is rejected outright. Returning
  // null here used to drop the whole phrase, leaving "三点四十分60秒" inside the
  // task title and silently scheduling a date-only reminder.
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return { rejected: true };
  if (period) {
    const adjusted = applyPeriod(hour, period);
    if (adjusted === null) return { rejected: true };
    hour = adjusted;
  }
  return {
    hour,
    minute,
    second,
    rest: trimLeadingSeparators(rest.slice(consumed)),
    explicit: explicitPeriod || Boolean(colonTime),
  };
};

/** `rejected` propagates an out-of-range clock time so the whole line fails. */
const parseTemporalPrefix = (input: string, now: Date): TemporalMatch | { rejected: true } | null => {
  // A relative offset wins over calendar parsing: it already is an instant.
  const relative = consumeRelativeOffset(input.trimStart(), now);
  if (relative && "rejected" in relative) return { rejected: true };
  if (relative) {
    return {
      date: relative.at,
      hour: relative.at.getHours(),
      minute: relative.at.getMinutes(),
      second: relative.at.getSeconds(),
      rest: trimLeadingSeparators(relative.rest.replace(/^(?:之前|以前|前)/u, "")),
    };
  }
  const dateMatch = consumeDatePrefix(input, now);
  const restAfterDate = dateMatch?.rest ?? input.trimStart();
  const timeParse = consumeTimePrefix(restAfterDate, Boolean(dateMatch?.evening));
  if (timeParse && "rejected" in timeParse) return { rejected: true };
  const timeMatch = timeParse;
  if (!dateMatch && !timeMatch) return null;
  if (!dateMatch && timeMatch && !timeMatch.explicit) return null;

  let date = dateMatch?.date ?? null;
  const hour = timeMatch?.hour ?? null;
  const minute = timeMatch?.minute ?? null;
  const second = timeMatch?.second ?? null;
  if (!date && hour !== null) {
    const today = startOfLocalDay(now);
    const candidate = new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour, minute ?? 0, second ?? 0);
    date = candidate.getTime() <= now.getTime() ? addDays(today, 1) : today;
  }
  if (!date) return null;

  if (timeMatch && dateMatch?.weekdayWithoutPrefix && hour !== null) {
    const candidate = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute ?? 0, second ?? 0);
    if (candidate.getTime() <= now.getTime()) date = addDays(date, 7);
  }

  let rest = timeMatch ? timeMatch.rest : restAfterDate;
  rest = trimLeadingSeparators(rest.replace(/^(?:之前|以前|前)/u, ""));
  return { date, hour, minute, second, rest };
};

const FIELD_ALIASES: Record<string, keyof TodoSyntaxTask> = {
  due: "due",
  截止: "due",
  到期: "due",
  remind: "remind",
  提醒: "remind",
  scheduled: "scheduled",
  计划: "scheduled",
  执行: "scheduled",
  start: "start",
  开始: "start",
  repeat: "repeat",
  重复: "repeat",
  priority: "priority",
  优先级: "priority",
};

const RECURRENCE_MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];
const RECURRENCE_WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const RECURRENCE_WEEKDAY_CHARS = WEEKDAY_CHARACTERS;

const englishOrdinal = (value: number) => {
  const mod100 = value % 100;
  const suffix = mod100 >= 11 && mod100 <= 13 ? "th" : value % 10 === 1 ? "st" : value % 10 === 2 ? "nd" : value % 10 === 3 ? "rd" : "th";
  return `${value}${suffix}`;
};

const parseWeekdayList = (value: string): string[] | null => {
  const cleaned = value.replace(/[、,，和及与]/gu, " ").trim();
  if (!cleaned) return null;
  const names: string[] = [];
  for (const part of cleaned.split(/\s+/u)) {
    const range = /^([一二三四五六日天1-7])\s*(?:至|到|-|~|～)\s*([一二三四五六日天1-7])$/u.exec(part);
    if (range) {
      const from = RECURRENCE_WEEKDAY_CHARS[range[1]!];
      const to = RECURRENCE_WEEKDAY_CHARS[range[2]!];
      if (from === undefined || to === undefined) return null;
      let current = from;
      for (let step = 0; step < 7; step += 1) {
        names.push(RECURRENCE_WEEKDAYS[current]!);
        if (current === to) break;
        current = (current + 1) % 7;
      }
      continue;
    }
    for (const character of part) {
      const index = RECURRENCE_WEEKDAY_CHARS[character];
      if (index === undefined) return null;
      names.push(RECURRENCE_WEEKDAYS[index]!);
    }
  }
  return names.length ? [...new Set(names)] : null;
};

const localizeRecurrence = (raw: string): string | null => {
  const text = raw.trim().replace(/\s+/gu, " ");
  if (!text) return null;
  if (/^every\s/iu.test(text)) return text.toLowerCase();
  if (text === "工作日" || text === "每个工作日" || text === "每工作日") return "every weekday";
  if (text === "每天" || text === "每日" || text === "天天") return "every day";
  if (text === "每周" || text === "每星期" || text === "每礼拜") return "every week";

  const weekly = /^每(?:周|星期|礼拜)(.+)$/u.exec(text);
  if (weekly) {
    const days = parseWeekdayList(weekly[1]!.replace(/^的/u, ""));
    if (days) return `every week on ${days.join(", ")}`;
  }

  const everyMonth = /^每(?:个)?月(?:的)?(最后一天|(\d{1,2}|[一二两三四五六七八九十]+)[日号]?)?$/u.exec(text);
  if (everyMonth) {
    if (!everyMonth[1]) return "every month";
    if (everyMonth[1] === "最后一天") return "every month on the last";
    const day = parseNumberText(everyMonth[2]!);
    if (day !== null && day >= 1 && day <= 31) return `every month on the ${englishOrdinal(day)}`;
  }

  const everyYear = /^每(?:个)?年(?:(\d{1,2})月(\d{1,2})[日号]?)?$/u.exec(text);
  if (everyYear) {
    if (!everyYear[1]) return "every year";
    const month = Number(everyYear[1]);
    const day = Number(everyYear[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `every ${RECURRENCE_MONTHS[month - 1]} on the ${englishOrdinal(day)}`;
    }
  }

  const interval = new RegExp(`^每(\\d+|[零〇一二两三四五六七八九十百]+)(天|日|周|星期|礼拜|个月|月|年)$`, "u").exec(text);
  if (interval) {
    const count = parseNumberText(interval[1]!);
    if (count === null || count < 1 || count > 999) return null;
    const unit = interval[2]!;
    if (unit === "天" || unit === "日") return `every ${count} ${count === 1 ? "day" : "days"}`;
    if (unit === "周" || unit === "星期" || unit === "礼拜") return `every ${count} ${count === 1 ? "week" : "weeks"}`;
    if (unit === "个月" || unit === "月") return `every ${count} ${count === 1 ? "month" : "months"}`;
    return `every ${count} ${count === 1 ? "year" : "years"}`;
  }
  return null;
};

const PRIORITY_BY_TEXT: Record<string, TodoSyntaxPriority> = {
  highest: "highest", 最高: "highest", 最高级: "highest",
  high: "high", 高: "high",
  medium: "medium", 中: "medium", 普通: "medium", 一般: "medium",
  low: "low", 低: "low",
  lowest: "lowest", 最低: "lowest", 最低级: "lowest",
};

/**
 * An explicit "remind me" verb in the task text means the user asked to be
 * notified, not merely to record a deadline. Without this, `提醒我吃饭` only
 * produced a `due` field and no notification ever fired.
 */
const REMINDER_VERB_PATTERN = /^(?:请|麻烦|记得|别忘了|不要忘记)?\s*(?:提醒我|提醒一下我|提醒我们|叫我|通知我|remind me to|remind me)\s*/iu;

const stripReminderVerb = (description: string): { text: string; asked: boolean } => {
  const match = REMINDER_VERB_PATTERN.exec(description);
  if (!match) return { text: description, asked: false };
  const text = trimLeadingSeparators(description.slice(match[0].length));
  // Keep the original text if stripping would leave nothing behind.
  return text ? { text, asked: true } : { text: description, asked: false };
};

const parseFieldTemporal = (value: string, now: Date): TemporalMatch | null => {
  const temporal = parseTemporalPrefix(value, now);
  if (!temporal || "rejected" in temporal) return null;
  return temporal.rest.trim() ? null : temporal;
};

const formatTemporal = (temporal: TemporalMatch) =>
  temporal.hour === null
    ? formatDate(temporal.date)
    : formatDateTime(temporal.date, temporal.hour, temporal.minute ?? 0, temporal.second ?? 0);

export const parseTodoSyntax = (input: string, now = new Date()): TodoSyntaxTask | null => {
  const fields: Partial<Record<keyof TodoSyntaxTask, string>> = {};
  const body = input
    .replace(/\[([^[\]]+?)::\s*([^[\]]*?)\s*\]/gu, (whole, rawKey: string, rawValue: string) => {
      const field = FIELD_ALIASES[rawKey.trim()] ?? FIELD_ALIASES[rawKey.trim().toLowerCase()];
      if (!field) return whole;
      fields[field] = rawValue.trim();
      return " ";
    })
    .replace(/\s+/gu, " ")
    .trim();

  const temporalParse = parseTemporalPrefix(body, now);
  // An out-of-range clock time must fail the line, not degrade into a plain
  // task whose title still contains the time words.
  if (temporalParse && "rejected" in temporalParse) return null;
  const temporal = temporalParse;
  if (!temporal && !body) return null;

  let due: string | undefined = temporal
    ? temporal.hour === null
      ? formatDate(temporal.date)
      : formatDateTime(temporal.date, temporal.hour, temporal.minute ?? 0, temporal.second ?? 0)
    : undefined;
  let remind: string | undefined;
  let scheduled: string | undefined;
  let start: string | undefined;
  let repeat: string | undefined;
  let priority: TodoSyntaxPriority | undefined;

  if ("due" in fields) {
    if (!fields.due) return null;
    const parsed = parseFieldTemporal(fields.due, now);
    if (!parsed) return null;
    due = formatTemporal(parsed);
  }
  if ("remind" in fields) {
    if (!fields.remind) return null;
    const parsed = parseFieldTemporal(fields.remind, now);
    if (!parsed) return null;
    remind = parsed.hour === null
      ? formatDateTime(parsed.date, 9, 0, 0)
      : formatDateTime(parsed.date, parsed.hour, parsed.minute ?? 0, parsed.second ?? 0);
  }
  if ("scheduled" in fields) {
    if (!fields.scheduled) return null;
    const parsed = parseFieldTemporal(fields.scheduled, now);
    if (!parsed) return null;
    scheduled = formatDate(parsed.date);
  }
  if ("start" in fields) {
    if (!fields.start) return null;
    const parsed = parseFieldTemporal(fields.start, now);
    if (!parsed) return null;
    start = formatDate(parsed.date);
  }
  if ("repeat" in fields) {
    if (!fields.repeat) return null;
    repeat = localizeRecurrence(fields.repeat) ?? undefined;
    if (!repeat) return null;
  }
  if ("priority" in fields) {
    if (!fields.priority) return null;
    priority = PRIORITY_BY_TEXT[fields.priority.trim().toLowerCase()] ?? PRIORITY_BY_TEXT[fields.priority.trim()];
    if (!priority) return null;
  }

  const rawDescription = trimLeadingSeparators(temporal ? temporal.rest : body);
  if (!rawDescription) return null;
  const { text: description, asked } = stripReminderVerb(rawDescription);
  // "提醒我…" with a known instant implies a reminder at that instant, unless
  // an explicit [remind::] field already decided otherwise.
  if (asked && remind === undefined && !("remind" in fields) && temporal?.hour !== null && temporal?.hour !== undefined) {
    remind = formatDateTime(temporal.date, temporal.hour, temporal.minute ?? 0, temporal.second ?? 0);
  }
  return {
    description,
    ...(due ? { due } : {}),
    ...(remind ? { remind } : {}),
    ...(scheduled ? { scheduled } : {}),
    ...(start ? { start } : {}),
    ...(repeat ? { repeat } : {}),
    ...(priority ? { priority } : {}),
  };
};

export const formatTodoSyntaxTask = (task: TodoSyntaxTask): string => {
  const fields: string[] = [];
  if (task.priority) fields.push(`[priority:: ${task.priority}]`);
  if (task.repeat) fields.push(`[repeat:: ${task.repeat}]`);
  if (task.start) fields.push(`[start:: ${task.start}]`);
  if (task.scheduled) fields.push(`[scheduled:: ${task.scheduled}]`);
  if (task.due) fields.push(`[due:: ${task.due}]`);
  if (task.remind) fields.push(`[remind:: ${task.remind}]`);
  return `- [ ] ${task.description}${fields.length ? ` ${fields.join(" ")}` : ""}`.trimEnd();
};

/** Convert one slash-task line. Returns `null` when the line is not valid todo syntax. */
export const convertTodoSyntaxLine = (line: string, now = new Date()): string | null => {
  const match = /^(\s*)\/(?:\s+|$)(.*)$/u.exec(line);
  if (!match) return null;
  const task = parseTodoSyntax(match[2] ?? "", now);
  return task ? `${match[1] ?? ""}${formatTodoSyntaxTask(task)}` : null;
};
