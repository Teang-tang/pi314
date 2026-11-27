/**
 * 最小 5 字段 cron 解析与匹配：分 时 日 月 周。
 *
 * 支持通配、问号、步长（星号后接斜杠与数字）、单值、区间、区间加步长、逗号列表；
 * 周 0 与 7 都表示周日。不引入第三方依赖，保持仓库零新增依赖的原则。时间按进程本地时区计算。
 */

export interface CronSpec {
	readonly expression: string;
	readonly minutes: ReadonlySet<number>;
	readonly hours: ReadonlySet<number>;
	readonly daysOfMonth: ReadonlySet<number>;
	readonly months: ReadonlySet<number>;
	readonly daysOfWeek: ReadonlySet<number>;
	/** 日字段是否被限制（非 `*`/`?`）。 */
	readonly dayOfMonthRestricted: boolean;
	/** 周字段是否被限制。 */
	readonly dayOfWeekRestricted: boolean;
}

const FIELDS = [
	{ label: "分", min: 0, max: 59 },
	{ label: "时", min: 0, max: 23 },
	{ label: "日", min: 1, max: 31 },
	{ label: "月", min: 1, max: 12 },
	{ label: "周", min: 0, max: 7 },
] as const;

function parseField(field: string, spec: { label: string; min: number; max: number }): Set<number> {
	const values = new Set<number>();
	for (const part of field.split(",")) {
		const piece = part.trim();
		if (piece.length === 0) throw new Error(`cron ${spec.label}字段有空项：${field}`);

		if (piece === "*" || piece === "?") {
			for (let value = spec.min; value <= spec.max; value++) values.add(value);
			continue;
		}

		const [rangePart, stepPart] = piece.split("/");
		const step = stepPart === undefined ? 1 : Number(stepPart);
		if (!Number.isInteger(step) || step <= 0) throw new Error(`cron ${spec.label}字段步长非法：${piece}`);

		let start: number;
		let end: number;
		if (rangePart === "*") {
			start = spec.min;
			end = spec.max;
		} else if (rangePart.includes("-")) {
			const [rawStart, rawEnd] = rangePart.split("-");
			start = Number(rawStart);
			end = Number(rawEnd);
		} else {
			start = Number(rangePart);
			end = stepPart === undefined ? start : spec.max;
		}

		if (!Number.isInteger(start) || !Number.isInteger(end))
			throw new Error(`cron ${spec.label}字段含非数字：${piece}`);
		if (start < spec.min || end > spec.max || start > end) {
			throw new Error(`cron ${spec.label}字段超出范围 ${spec.min}-${spec.max}：${piece}`);
		}
		for (let value = start; value <= end; value += step) values.add(value);
	}
	return values;
}

/** 解析并校验 cron 表达式；非法时抛出带字段名的中文错误。 */
export function parseCron(expression: string): CronSpec {
	const fields = expression.trim().split(/\s+/);
	if (fields.length !== 5) {
		throw new Error(`cron 需要 5 个字段（分 时 日 月 周），实际 ${fields.length} 个：${expression}`);
	}
	const [minutes, hours, daysOfMonth, months, daysOfWeek] = fields.map((field, index) =>
		parseField(field, FIELDS[index]),
	);
	if (daysOfWeek.has(7)) {
		daysOfWeek.delete(7);
		daysOfWeek.add(0);
	}
	return {
		expression,
		minutes,
		hours,
		daysOfMonth,
		months,
		daysOfWeek,
		dayOfMonthRestricted: fields[2] !== "*" && fields[2] !== "?",
		dayOfWeekRestricted: fields[4] !== "*" && fields[4] !== "?",
	};
}

/** 某一分钟是否命中 cron。日与周同时受限时按常见 cron 语义取“或”。 */
export function cronMatches(spec: CronSpec, at: Date): boolean {
	if (!spec.minutes.has(at.getMinutes()) || !spec.hours.has(at.getHours()) || !spec.months.has(at.getMonth() + 1)) {
		return false;
	}
	const domOk = spec.daysOfMonth.has(at.getDate());
	const dowOk = spec.daysOfWeek.has(at.getDay());
	if (spec.dayOfMonthRestricted && spec.dayOfWeekRestricted) return domOk || dowOk;
	if (spec.dayOfMonthRestricted) return domOk;
	if (spec.dayOfWeekRestricted) return dowOk;
	return true;
}

/** 便于工具输出与日志的可读描述。 */
export function describeCron(spec: CronSpec): string {
	return spec.expression;
}
