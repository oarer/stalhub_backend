import { MSK_OFFSET_MS } from '@/lib/msk'

export const MONTHLY_SCHEMA_VERSION = 1

export const CORE_STAT_IDS = [
	'kil',
	'dea',
	'ast',
	'sho-fir',
	'sho-hit',
	'sho-hea',
	'dam-dea-all',
	'dam-rec-all',
	'max-kil-ser',
	'kni-kil',
	'mut-kil',
	'rad-dea',
	'ano-dea',
	'pla-tim',
	'dis-on-foo',
	'que-fin',
	'dai-que-fin',
	'dun-pas',
	'art-col',
	'mining-count',
	'mon-gai-dro',
	'hid-wrk-crft',
	'ite-cra',
	'completed-ops',
	'part-bf',
	'br-count',
	'pres-plays',
	'ach-gai',
	'ach-points',
] as const

export const DAILY_STAT_IDS = [
	'kil',
	'dea',
	'ast',
	'sho-fir',
	'sho-hit',
	'sho-hea',
	'pla-tim',
	'que-fin',
] as const

const DATE_STAT_IDS = new Set(['reg-tim', 'joined-guild'])

const ACTIVE_STAT_IDS = [
	'pla-tim',
	'kil',
	'dea',
	'que-fin',
	'dai-que-fin',
] as const

const DISTANCE_DIVISOR = 100_000

export interface RawStat {
	id: string
	value: unknown
}

export interface DailyInput {
	day: Date
	stats: unknown
	profile?: unknown
}

export interface StageSummary {
	sessions: number
	appearances: number
	kills: number
	deaths: number
	assists: number
	kd: number
}

export interface StatAggregate {
	start: number
	end: number
	delta: number
	min: number
	max: number
	reset: boolean
	peak?: number
}

export function isExcludedStat(id: string): boolean {
	return DATE_STAT_IDS.has(id)
}

export function isPeakStat(id: string): boolean {
	return id.startsWith('max-') || id.includes('-max-')
}

export function numericStats(stats: unknown): Map<string, number> {
	const out = new Map<string, number>()
	if (!Array.isArray(stats)) return out
	for (const item of stats as RawStat[]) {
		if (!item || typeof item.id !== 'string') continue
		const value =
			typeof item.value === 'number'
				? item.value
				: typeof item.value === 'string' && item.value.trim() !== ''
					? Number(item.value)
					: Number.NaN
		if (!Number.isFinite(value)) continue
		if (isExcludedStat(item.id)) continue
		out.set(item.id, value)
	}
	return out
}

function round(value: number, digits = 4): number {
	const factor = 10 ** digits
	return Math.round(value * factor) / factor
}

function dayKey(d: Date): string {
	return new Date(d.getTime() + MSK_OFFSET_MS).toISOString().slice(0, 10)
}

function daysInMonth(year: number, month: number): number {
	return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function dayNumber(day: string): number {
	const [y, m, d] = day.split('-').map(Number)
	return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000)
}

function kdOf(kills: number, deaths: number): number {
	return deaths > 0 ? kills / deaths : kills
}

function activeStreak(days: string[]): number {
	if (days.length === 0) return 0
	const unique = [...new Set(days)].sort()
	let best = 1
	let current = 1
	for (let i = 1; i < unique.length; i++) {
		if (dayNumber(unique[i]) - dayNumber(unique[i - 1]) === 1) {
			current++
		} else {
			current = 1
		}
		if (current > best) best = current
	}
	return best
}

export interface BuildMonthlyInput {
	year: number
	month: number
	region: string
	characterName: string
	characterUuid: string | null
	days: DailyInput[]
	baseline?: DailyInput | null
	stages?: StageSummary
}

export function emptyStages(): StageSummary {
	return {
		sessions: 0,
		appearances: 0,
		kills: 0,
		deaths: 0,
		assists: 0,
		kd: 0,
	}
}

export function buildMonthlyData(input: BuildMonthlyInput) {
	const days = [...input.days].sort(
		(a, b) => a.day.getTime() - b.day.getTime()
	)
	if (days.length === 0) {
		throw new Error('Cannot build monthly snapshot without daily data')
	}

	const period = {
		start: new Date(Date.UTC(input.year, input.month - 1, 1) - MSK_OFFSET_MS),
		end: new Date(Date.UTC(input.year, input.month, 1) - MSK_OFFSET_MS),
	}

	const parsedDays = days.map((d) => ({
		day: dayKey(d.day),
		profile: d.profile ?? null,
		stats: numericStats(d.stats),
	}))

	let baseline: DailyInput | null = input.baseline ?? null
	if (baseline && !(baseline.day.getTime() < days[0].day.getTime())) {
		baseline = null
	}
	const baselineStats = baseline ? numericStats(baseline.stats) : null

	const firstStats = parsedDays[0].stats
	const lastStats = parsedDays[parsedDays.length - 1].stats

	const statIds = new Set<string>()
	for (const d of parsedDays) {
		for (const id of d.stats.keys()) statIds.add(id)
	}

	const aggregates: Record<string, StatAggregate> = {}
	for (const id of statIds) {
		const values: number[] = []
		for (const d of parsedDays) {
			const v = d.stats.get(id)
			if (v !== undefined) values.push(v)
		}
		if (values.length === 0) continue
		const fallbackStart = firstStats.get(id) ?? values[0]
		const start = baselineStats?.get(id) ?? fallbackStart
		const end = values[values.length - 1]
		const min = Math.min(...values)
		const max = Math.max(...values)
		const delta = end - start
		const agg: StatAggregate = {
			start,
			end,
			delta,
			min,
			max,
			reset: delta < 0,
		}
		if (isPeakStat(id)) agg.peak = max
		aggregates[id] = agg
	}

	const core: Record<string, StatAggregate> = {}
	for (const id of CORE_STAT_IDS) {
		if (aggregates[id]) core[id] = aggregates[id]
	}

	const deltas: Record<string, number> = {}
	for (const [id, agg] of Object.entries(aggregates)) {
		deltas[id] = agg.delta
	}

	const daily: Array<Record<string, string | number>> = []
	const activeDayKeys: string[] = []
	let previous = baselineStats

	for (const d of parsedDays) {
		const point: Record<string, string | number> = { day: d.day }
		const pointDeltas: Record<string, number> = {}
		for (const id of DAILY_STAT_IDS) {
			const curr = d.stats.get(id)
			const prev = previous?.get(id)
			const delta =
				curr === undefined
					? 0
					: prev === undefined
						? 0
						: Math.max(0, curr - prev)
			pointDeltas[id] = delta
			point[id] = delta
		}
		if (ACTIVE_STAT_IDS.some((id) => (pointDeltas[id] ?? 0) > 0)) {
			activeDayKeys.push(d.day)
		}
		daily.push(point)
		previous = d.stats
	}

	const d = deltas
	const kills = d.kil ?? 0
	const deaths = d.dea ?? 0
	const assists = d.ast ?? 0
	const shots = d['sho-fir'] ?? 0
	const hits = d['sho-hit'] ?? 0
	const headshots = d['sho-hea'] ?? 0
	const playtimeMs = d['pla-tim'] ?? 0
	const daysWithData = parsedDays.length
	const activeDays = activeDayKeys.length

	let bestDay: {
		day: string
		playtime_ms: number
		kills: number
		deaths: number
	} | null = null
	for (const point of daily) {
		const day = String(point.day)
		const candidate = {
			day,
			playtime_ms: Number(point['pla-tim'] ?? 0),
			kills: Number(point.kil ?? 0),
			deaths: Number(point.dea ?? 0),
		}
		if (candidate.playtime_ms <= 0 && candidate.kills <= 0) continue
		if (
			!bestDay ||
			candidate.playtime_ms > bestDay.playtime_ms ||
			(candidate.playtime_ms === bestDay.playtime_ms &&
				candidate.kills > bestDay.kills)
		) {
			bestDay = candidate
		}
	}

	let bestKillsDay: { day: string; kills: number } | null = null
	for (const point of daily) {
		const killsValue = Number(point.kil ?? 0)
		if (killsValue <= 0) continue
		if (!bestKillsDay || killsValue > bestKillsDay.kills) {
			bestKillsDay = { day: String(point.day), kills: killsValue }
		}
	}

	const derived = {
		kd: round(kdOf(kills, deaths)),
		kda: round((kills + assists) / Math.max(1, deaths)),
		accuracy: round(shots > 0 ? hits / shots : 0, 6),
		hs_rate: round(hits > 0 ? headshots / hits : 0, 6),
		playtime_hours: round(playtimeMs / 3_600_000, 2),
		distance_km: round((d['dis-on-foo'] ?? 0) / DISTANCE_DIVISOR, 2),
		kills_per_day: round(daysWithData > 0 ? kills / daysWithData : 0, 2),
		deaths_per_day: round(daysWithData > 0 ? deaths / daysWithData : 0, 2),
		active_days: activeDays,
		avg_playtime_per_active_day:
			activeDays > 0
				? round(playtimeMs / activeDays / 3_600_000, 2)
				: 0,
	}

	const monthDays = daysInMonth(input.year, input.month)
	const firstDay = parsedDays[0].day
	const lastDay = parsedDays[parsedDays.length - 1].day
	const stages = input.stages ?? emptyStages()

	const data = {
		schema_version: MONTHLY_SCHEMA_VERSION,
		year: input.year,
		month: input.month,
		period_start: period.start.toISOString(),
		period_end: period.end.toISOString(),
		character: {
			name: input.characterName,
			region: input.region,
			uuid: input.characterUuid,
		},
		profile: parsedDays[parsedDays.length - 1].profile,
		coverage: {
			days_with_data: daysWithData,
			days_in_month: monthDays,
			first_day: firstDay,
			last_day: lastDay,
			missing_days: Math.max(0, monthDays - daysWithData),
		},
		core,
		derived,
		deltas,
		daily,
		highlights: {
			active_days: activeDays,
			longest_active_streak: activeStreak(activeDayKeys),
			best_day: bestDay,
			best_kills_day: bestKillsDay,
		},
		stages,
	}

	return {
		daysWithData,
		firstDay: days[0].day,
		lastDay: days[days.length - 1].day,
		data,
	}
}
