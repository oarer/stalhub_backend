import { unoService } from '@/app/api/uno/service'

export const NEWYEAR_CACHE_TTL_MS = 5 * 60 * 1000
export const NEWYEAR_DEFAULT_LIMIT = 100
export const NEWYEAR_MAX_LIMIT = 100
export const NEWYEAR_MAX_OFFSET = 100_000

const NEWYEAR_UPSTREAM_LIMIT = 1001

const UPSTREAM_REGION_BY_CODE = {
	RU: 'ru',
	EU: 'eu',
} as const

export type NewYearRegion = keyof typeof UPSTREAM_REGION_BY_CODE

export interface NewYearEntry {
	position: number
	nickname: string
	score: number
	treeScore: number
	eventScore: number
	snowmanFeedRaw: number
}

export interface NewYearLeaderboard {
	region: NewYearRegion
	count: number
	players: NewYearEntry[]
	leagueThresholds: number[]
	metadataValue: number | null
	updatedAt: string | null
	observedAt: string | null
	error: string | null
}

type CacheEntry = {
	data: NewYearLeaderboard
	fetchedAt: number
}

const cache = new Map<NewYearRegion, CacheEntry>()
const inFlight = new Map<NewYearRegion, Promise<NewYearLeaderboard>>()

function asRecord(value: unknown): Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {}
}

function asString(value: unknown): string | null {
	return typeof value === 'string' && value !== '' ? value : null
}

function asNumber(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asTimestamp(value: unknown): string | null {
	const raw = asString(value)
	if (!raw) return null
	return raw.replace(/(\.\d{3})\d+/, '$1')
}

export function normalizeNewYear(
	region: NewYearRegion,
	raw: unknown
): NewYearLeaderboard {
	const body = asRecord(raw)
	const players: NewYearEntry[] = []
	const rawPlayers = Array.isArray(body.players) ? body.players : []
	for (const item of rawPlayers) {
		const record = asRecord(item)
		const nickname = asString(record.nickname)
		if (!nickname) continue
		players.push({
			position: asNumber(record.position) ?? players.length + 1,
			nickname,
			score: asNumber(record.score) ?? 0,
			treeScore: asNumber(record.tree_score) ?? 0,
			eventScore: asNumber(record.event_score) ?? 0,
			snowmanFeedRaw: asNumber(record.snowman_feed_raw) ?? 0,
		})
	}

	const thresholds = (Array.isArray(body.league_thresholds)
		? body.league_thresholds
		: []
	).filter((value): value is number => typeof value === 'number')

	return {
		region,
		count: asNumber(body.count) ?? players.length,
		players,
		leagueThresholds: thresholds,
		metadataValue: asNumber(body.metadata_value),
		updatedAt: asTimestamp(body.updated_at),
		observedAt: asTimestamp(body.observed_at),
		error: null,
	}
}

function unavailableNewYear(
	region: NewYearRegion,
	error: string
): NewYearLeaderboard {
	return {
		region,
		count: 0,
		players: [],
		leagueThresholds: [],
		metadataValue: null,
		updatedAt: null,
		observedAt: null,
		error,
	}
}

async function loadNewYear(
	code: NewYearRegion
): Promise<NewYearLeaderboard> {
	const raw = await unoService.request<unknown>(
		'/events/newyear/leaderboard',
		{
			region: UPSTREAM_REGION_BY_CODE[code],
			limit: NEWYEAR_UPSTREAM_LIMIT,
			offset: 0,
		}
	)
	return normalizeNewYear(code, raw)
}

async function refreshNewYear(
	code: NewYearRegion
): Promise<NewYearLeaderboard> {
	const running = inFlight.get(code)
	if (running) return running

	const task = loadNewYear(code)
		.then((data) => {
			cache.set(code, { data, fetchedAt: Date.now() })
			return data
		})
		.catch((error) => {
			console.error(
				`[ServerOnline] NewYear fetch failed for ${code}:`,
				error
			)
			const data = unavailableNewYear(code, 'UNO API unavailable')
			cache.set(code, { data, fetchedAt: Date.now() })
			return data
		})
		.finally(() => {
			inFlight.delete(code)
		})

	inFlight.set(code, task)
	return task
}

export async function refreshNewYearLeaderboard(): Promise<void> {
	await Promise.all([
		refreshNewYear('RU'),
		refreshNewYear('EU'),
	])
}

export async function getNewYearLeaderboard(
	region: NewYearRegion = 'RU',
	limit = NEWYEAR_DEFAULT_LIMIT,
	offset = 0
): Promise<NewYearLeaderboard> {
	const cached = cache.get(region)
	const data =
		cached && Date.now() - cached.fetchedAt < NEWYEAR_CACHE_TTL_MS
			? cached.data
			: await refreshNewYear(region)

	return {
		...data,
		players: data.players.slice(offset, offset + Math.max(1, limit)),
	}
}
