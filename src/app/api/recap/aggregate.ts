export const DISTANCE_DIVISOR = 100_000

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? (value as JsonRecord)
		: {}
}

function num(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function round(value: number, digits = 4): number {
	const factor = 10 ** digits
	return Math.round(value * factor) / factor
}

export interface PersonalYearMonthRow {
	month: number
	region: string
	character_name: string
	character_uuid: string | null
	data: unknown
}

export function buildPersonalYearSection(rows: PersonalYearMonthRow[]) {
	if (rows.length === 0) return null
	const sorted = [...rows].sort((a, b) => a.month - b.month)
	const totalDeltas: Record<string, number> = {}
	const months: Array<Record<string, string | number | null>> = []
	let totalActiveDays = 0
	let totalDaysWithData = 0
	const totals = {
		kills: 0,
		deaths: 0,
		assists: 0,
		shots: 0,
		hits: 0,
		headshots: 0,
		playtimeMs: 0,
		distanceRaw: 0,
		quests: 0,
		dailyQuests: 0,
		dungeons: 0,
		operations: 0,
		artifacts: 0,
		mutants: 0,
	}

	let bestMonth: {
		month: number
		playtime_hours: number
		kills: number
	} | null = null
	let lastCharacter: {
		name: string
		region: string
		uuid: string | null
	} | null = null

	for (const row of sorted) {
		const data = asRecord(row.data)
		const deltas = asRecord(data.deltas)
		const derived = asRecord(data.derived)
		const coverage = asRecord(data.coverage)
		const character = asRecord(data.character)

		for (const [id, value] of Object.entries(deltas)) {
			if (typeof value === 'number' && Number.isFinite(value)) {
				totalDeltas[id] = (totalDeltas[id] ?? 0) + value
			}
		}

		const kills = num(deltas.kil)
		const deaths = num(deltas.dea)
		const assists = num(deltas.ast)
		const shots = num(deltas['sho-fir'])
		const hits = num(deltas['sho-hit'])
		const headshots = num(deltas['sho-hea'])
		const playtimeMs = num(deltas['pla-tim'])
		const distanceRaw = num(deltas['dis-on-foo'])
		const activeDays = num(derived.active_days)
		const daysWithData = num(coverage.days_with_data)
		const playtimeHours = round(playtimeMs / 3_600_000, 2)

		totals.kills += kills
		totals.deaths += deaths
		totals.assists += assists
		totals.shots += shots
		totals.hits += hits
		totals.headshots += headshots
		totals.playtimeMs += playtimeMs
		totals.distanceRaw += distanceRaw
		totals.quests += num(deltas['que-fin'])
		totals.dailyQuests += num(deltas['dai-que-fin'])
		totals.dungeons += num(deltas['dun-pas'])
		totals.operations += num(deltas['completed-ops'])
		totals.artifacts += num(deltas['art-col'])
		totals.mutants += num(deltas['mut-kil'])
		totalActiveDays += activeDays
		totalDaysWithData += daysWithData

		months.push({
			month: row.month,
			days_with_data: daysWithData,
			active_days: activeDays,
			kills,
			deaths,
			assists,
			shots,
			hits,
			headshots,
			playtime_ms: playtimeMs,
			playtime_hours: playtimeHours,
			distance_km: round(distanceRaw / DISTANCE_DIVISOR, 2),
			quests: num(deltas['que-fin']),
			kd: round(deaths > 0 ? kills / deaths : kills),
			accuracy: round(shots > 0 ? hits / shots : 0, 6),
			hs_rate: round(hits > 0 ? headshots / hits : 0, 6),
		})

		if (
			!bestMonth ||
			playtimeHours > bestMonth.playtime_hours ||
			(playtimeHours === bestMonth.playtime_hours &&
				kills > bestMonth.kills)
		) {
			bestMonth = { month: row.month, playtime_hours: playtimeHours, kills }
		}

		lastCharacter = {
			name:
				typeof character.name === 'string' && character.name
					? character.name
					: row.character_name,
			region:
				typeof character.region === 'string' && character.region
					? character.region
					: row.region,
			uuid:
				typeof character.uuid === 'string'
					? character.uuid
					: row.character_uuid,
		}
	}

	const derivedTotals = {
		kills: totals.kills,
		deaths: totals.deaths,
		assists: totals.assists,
		kd: round(totals.deaths > 0 ? totals.kills / totals.deaths : totals.kills),
		kda: round(
			(totals.kills + totals.assists) / Math.max(1, totals.deaths)
		),
		accuracy: round(
			totals.shots > 0 ? totals.hits / totals.shots : 0,
			6
		),
		hs_rate: round(totals.hits > 0 ? totals.headshots / totals.hits : 0, 6),
		playtime_hours: round(totals.playtimeMs / 3_600_000, 2),
		distance_km: round(totals.distanceRaw / DISTANCE_DIVISOR, 2),
		active_days: totalActiveDays,
		days_with_data: totalDaysWithData,
		quests: totals.quests,
		daily_quests: totals.dailyQuests,
		dungeons: totals.dungeons,
		operations: totals.operations,
		artifacts: totals.artifacts,
		mutants: totals.mutants,
	}

	return {
		character: lastCharacter,
		coverage: {
			months_with_data: sorted.length,
			days_with_data: totalDaysWithData,
			active_days: totalActiveDays,
		},
		months,
		totals: {
			deltas: totalDeltas,
			derived: derivedTotals,
		},
		best_month: bestMonth,
	}
}

export function computeRanks(
	entries: Array<{ user_id: number; score: number }>
): Map<number, { rank: number | null; percentile: number; users_ranked: number }> {
	const sorted = [...entries].sort(
		(a, b) => b.score - a.score || a.user_id - b.user_id
	)
	const total = sorted.length
	const out = new Map<
		number,
		{ rank: number | null; percentile: number; users_ranked: number }
	>()
	const positiveEntries = sorted.filter((e) => e.score > 0)
	let i = 0
	while (i < positiveEntries.length) {
		const score = positiveEntries[i].score
		let j = i
		while (j < positiveEntries.length && positiveEntries[j].score === score)
			j++
		const lowerCount = total - j
		const percentile =
			total > 1 ? round((lowerCount / (total - 1)) * 100, 2) : 0
		for (let k = i; k < j; k++) {
			out.set(positiveEntries[k].user_id, {
				rank: i + 1,
				percentile,
				users_ranked: total,
			})
		}
		i = j
	}
	for (const entry of sorted) {
		if (entry.score > 0) continue
		out.set(entry.user_id, {
			rank: null,
			percentile: 0,
			users_ranked: total,
		})
	}
	return out
}

export function sanitizeRecapData(
	data: unknown,
	allowPersonal: boolean
): unknown {
	if (allowPersonal) return data
	const record = asRecord(data)
	const { personal: _personal, ...rest } = record
	return rest
}
