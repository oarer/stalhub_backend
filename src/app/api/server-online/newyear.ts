import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { unoService } from '@/app/api/uno/service'

export const NEWYEAR_CACHE_TTL_MS = 5 * 60 * 1000
export const NEWYEAR_METRICS_CACHE_TTL_MS = 60 * 1000
export const NEWYEAR_DEFAULT_LIMIT = 100
export const NEWYEAR_MAX_LIMIT = 100
export const NEWYEAR_MAX_OFFSET = 100_000
export const NEWYEAR_METRICS_PERIODS = ['1m', '5m', '10m', '1h'] as const

export type NewYearMetricsPeriod = (typeof NEWYEAR_METRICS_PERIODS)[number]

export const NEWYEAR_METRICS_PERIOD_MS: Record<NewYearMetricsPeriod, number> =
	{
		'1m': 60 * 1000,
		'5m': 5 * 60 * 1000,
		'10m': 10 * 60 * 1000,
		'1h': 60 * 60 * 1000,
	}

const NEWYEAR_UPSTREAM_LIMIT = 1001
const NEWYEAR_METRICS_HISTORY_MAX_AGE_MS = 62 * 60 * 1000
const NEWYEAR_METRICS_HISTORY_MAX_ENTRIES = 62
const NEWYEAR_METRICS_BASELINE_TOLERANCE_MS = 90 * 1000
const NEWYEAR_METRICS_HISTORY_PATH = resolve(
	process.cwd(),
	'runtime/newyear/metrics-history.json'
)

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

export type NewYearGrowthMetrics = Record<
	NewYearMetricsPeriod,
	number | null
>

export type NewYearComparedAt = Record<
	NewYearMetricsPeriod,
	string | null
>

export interface NewYearTopMetric {
	position: number
	nickname: string
	score: number
	growth: NewYearGrowthMetrics
}

export interface NewYearCohortMetric {
	size: number
	minScore: number | null
	topScore: number | null
	minGrowth: NewYearGrowthMetrics
	topGrowth: NewYearGrowthMetrics
}

export interface NewYearMetrics {
	region: NewYearRegion
	top: NewYearTopMetric | null
	top250: NewYearCohortMetric
	top1000: NewYearCohortMetric
	updatedAt: string | null
	observedAt: string | null
	comparedAt: NewYearComparedAt
	error: string | null
}

type MetricsSnapshot = {
	players: NewYearHistoryPlayer[]
	top: NewYearEntry | null
	top250: NewYearCohortSnapshot
	top1000: NewYearCohortSnapshot
	fetchedAt: number
}

type NewYearHistoryPlayer = {
	position: number
	nickname: string
	score: number
}

type NewYearCohortSnapshot = {
	minScore: number | null
	topScore: number | null
}

type MetricsHistoryEntry = {
	fetchedAt: number
	players: NewYearHistoryPlayer[]
}

type MetricsHistoryFile = {
	regions?: Partial<Record<NewYearRegion, MetricsHistoryEntry[]>>
}

type CacheEntry = {
	data: NewYearLeaderboard
	fetchedAt: number
}

type MetricsCacheEntry = {
	data: NewYearMetrics
	fetchedAt: number
}

const cache = new Map<NewYearRegion, CacheEntry>()
const inFlight = new Map<NewYearRegion, Promise<NewYearLeaderboard>>()
const metricsCache = new Map<NewYearRegion, MetricsCacheEntry>()
const metricsInFlight = new Map<NewYearRegion, Promise<NewYearMetrics>>()
const metricsHistory = new Map<NewYearRegion, MetricsHistoryEntry[]>()
let metricsHistoryLoaded = false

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

function summarizeCohort(
	players: Array<Pick<NewYearEntry, 'position' | 'score'>>,
	size: number
): NewYearCohortSnapshot {
	const cohort = players
		.filter((player) => player.position >= 1 && player.position <= size)
		.sort((a, b) => a.position - b.position)
	if (cohort.length === 0) {
		return { minScore: null, topScore: null }
	}

	return {
		minScore: cohort[cohort.length - 1].score,
		topScore: cohort[0].score,
	}
}

function createMetricsSnapshot(players: NewYearEntry[]): MetricsSnapshot {
	const sorted = [...players]
		.filter((player) => player.position >= 1 && player.position <= 1000)
		.sort((a, b) => a.position - b.position)
	const historyPlayers = sorted.map(({ position, nickname, score }) => ({
		position,
		nickname,
		score,
	}))
	return {
		players: historyPlayers,
		top: sorted[0] ?? null,
		top250: summarizeCohort(sorted, 250),
		top1000: summarizeCohort(sorted, 1000),
		fetchedAt: Date.now(),
	}
}

function delta(
	current: number | null,
	previous: number | null | undefined
): number | null {
	if (current === null || previous === null || previous === undefined) {
		return null
	}
	return current - previous
}

function emptyGrowthMetrics(): NewYearGrowthMetrics {
	return {
		'1m': null,
		'5m': null,
		'10m': null,
		'1h': null,
	}
}

function emptyComparedAt(): NewYearComparedAt {
	return {
		'1m': null,
		'5m': null,
		'10m': null,
		'1h': null,
	}
}

function parseHistoryEntry(value: unknown): MetricsHistoryEntry | null {
	const record = asRecord(value)
	const fetchedAt = asNumber(record.fetchedAt)
	if (fetchedAt === null || !Array.isArray(record.players)) return null
	const players = record.players
		.map((value) => {
			const player = asRecord(value)
			const position = asNumber(player.position)
			const nickname = asString(player.nickname)
			const score = asNumber(player.score)
			if (position === null || nickname === null || score === null) {
				return null
			}
			return { position, nickname, score }
		})
		.filter((player): player is NewYearHistoryPlayer => player !== null)
		.filter((player) => player.position >= 1 && player.position <= 1000)
		.sort((a, b) => a.position - b.position)
	return {
		fetchedAt,
		players,
	}
}

function loadMetricsHistory(): void {
	if (metricsHistoryLoaded) return
	metricsHistoryLoaded = true
	for (const region of Object.keys(
		UPSTREAM_REGION_BY_CODE
	) as NewYearRegion[]) {
		metricsHistory.set(region, [])
	}

	let parsed: MetricsHistoryFile
	try {
		parsed = asRecord(
			JSON.parse(readFileSync(NEWYEAR_METRICS_HISTORY_PATH, 'utf-8'))
		) as MetricsHistoryFile
	} catch {
		return
	}

	const cutoff = Date.now() - NEWYEAR_METRICS_HISTORY_MAX_AGE_MS
	for (const region of Object.keys(
		UPSTREAM_REGION_BY_CODE
	) as NewYearRegion[]) {
		const rawEntries = parsed.regions?.[region]
		if (!Array.isArray(rawEntries)) continue
		const entries = rawEntries
			.map(parseHistoryEntry)
			.filter(
				(entry): entry is MetricsHistoryEntry =>
					entry !== null && entry.fetchedAt >= cutoff
			)
			.sort((a, b) => a.fetchedAt - b.fetchedAt)
		metricsHistory.set(
			region,
			entries.slice(-NEWYEAR_METRICS_HISTORY_MAX_ENTRIES)
		)
	}
}

function saveMetricsHistory(): void {
	const regions: Partial<
		Record<NewYearRegion, MetricsHistoryEntry[]>
	> = {}
	for (const region of Object.keys(
		UPSTREAM_REGION_BY_CODE
	) as NewYearRegion[]) {
		const entries = metricsHistory.get(region)
		if (entries && entries.length > 0) regions[region] = entries
	}

	try {
		mkdirSync(dirname(NEWYEAR_METRICS_HISTORY_PATH), {
			recursive: true,
		})
		writeFileSync(
			NEWYEAR_METRICS_HISTORY_PATH,
			JSON.stringify({ regions }),
			'utf-8'
		)
	} catch (error) {
		console.error(
			'[ServerOnline] Failed to save NewYear metrics history:',
			error
		)
	}
}

function recordMetricsHistory(
	region: NewYearRegion,
	snapshot: MetricsSnapshot
): void {
	loadMetricsHistory()
	const entries = metricsHistory.get(region) ?? []
	const entry: MetricsHistoryEntry = {
		fetchedAt: snapshot.fetchedAt,
		players: snapshot.players,
	}
	const bucket = Math.floor(entry.fetchedAt / 60_000)
	const last = entries[entries.length - 1]
	if (last && Math.floor(last.fetchedAt / 60_000) === bucket) {
		entries[entries.length - 1] = entry
	} else {
		entries.push(entry)
	}

	const cutoff = entry.fetchedAt - NEWYEAR_METRICS_HISTORY_MAX_AGE_MS
	const trimmed = entries
		.filter((item) => item.fetchedAt >= cutoff)
		.slice(-NEWYEAR_METRICS_HISTORY_MAX_ENTRIES)
	metricsHistory.set(region, trimmed)
	saveMetricsHistory()
}

function findMetricsBaseline(
	history: MetricsHistoryEntry[],
	fetchedAt: number,
	periodMs: number
): MetricsHistoryEntry | null {
	const target = fetchedAt - periodMs
	let baseline: MetricsHistoryEntry | null = null
	for (const entry of history) {
		if (entry.fetchedAt > target || entry.fetchedAt >= fetchedAt) {
			continue
		}
		if (!baseline || entry.fetchedAt > baseline.fetchedAt) {
			baseline = entry
		}
	}
	if (!baseline) return null
	if (target - baseline.fetchedAt > NEWYEAR_METRICS_BASELINE_TOLERANCE_MS) {
		return null
	}
	return baseline
}

function buildNewYearMetrics(
	region: NewYearRegion,
	data: NewYearLeaderboard,
	snapshot: MetricsSnapshot,
	history: MetricsHistoryEntry[]
): NewYearMetrics {
	const topGrowth = emptyGrowthMetrics()
	const top250MinGrowth = emptyGrowthMetrics()
	const top250TopGrowth = emptyGrowthMetrics()
	const top1000MinGrowth = emptyGrowthMetrics()
	const top1000TopGrowth = emptyGrowthMetrics()
	const comparedAt = emptyComparedAt()

	for (const period of NEWYEAR_METRICS_PERIODS) {
		const baseline = findMetricsBaseline(
			history,
			snapshot.fetchedAt,
			NEWYEAR_METRICS_PERIOD_MS[period]
		)
		comparedAt[period] = baseline
			? new Date(baseline.fetchedAt).toISOString()
			: null
		const baselineTop = baseline
			? summarizeCohort(baseline.players, 1)
			: null
		const baseline250 = baseline
			? summarizeCohort(baseline.players, 250)
			: null
		const baseline1000 = baseline
			? summarizeCohort(baseline.players, 1000)
			: null
		topGrowth[period] = delta(
			snapshot.top?.score ?? null,
			baselineTop?.topScore ?? null
		)
		top250MinGrowth[period] = delta(
			snapshot.top250.minScore,
			baseline250?.minScore ?? null
		)
		top250TopGrowth[period] = delta(
			snapshot.top250.topScore,
			baseline250?.topScore ?? null
		)
		top1000MinGrowth[period] = delta(
			snapshot.top1000.minScore,
			baseline1000?.minScore ?? null
		)
		top1000TopGrowth[period] = delta(
			snapshot.top1000.topScore,
			baseline1000?.topScore ?? null
		)
	}

	return {
		region,
		top: snapshot.top
			? {
					position: snapshot.top.position,
					nickname: snapshot.top.nickname,
					score: snapshot.top.score,
					growth: topGrowth,
				}
			: null,
		top250: {
			size: 250,
			...snapshot.top250,
			minGrowth: top250MinGrowth,
			topGrowth: top250TopGrowth,
		},
		top1000: {
			size: 1000,
			...snapshot.top1000,
			minGrowth: top1000MinGrowth,
			topGrowth: top1000TopGrowth,
		},
		updatedAt: data.updatedAt,
		observedAt: data.observedAt,
		comparedAt,
		error: null,
	}
}

function unavailableCohort(size: number): NewYearCohortMetric {
	return {
		size,
		minScore: null,
		topScore: null,
		minGrowth: emptyGrowthMetrics(),
		topGrowth: emptyGrowthMetrics(),
	}
}

function unavailableMetrics(
	region: NewYearRegion,
	error: string
): NewYearMetrics {
	return {
		region,
		top: null,
		top250: unavailableCohort(250),
		top1000: unavailableCohort(1000),
		updatedAt: null,
		observedAt: null,
		comparedAt: emptyComparedAt(),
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

async function refreshMetrics(
	code: NewYearRegion
): Promise<NewYearMetrics> {
	const running = metricsInFlight.get(code)
	if (running) return running

	const task = loadNewYear(code)
		.then((data) => {
			const snapshot = createMetricsSnapshot(data.players)
			loadMetricsHistory()
			const history = metricsHistory.get(code) ?? []
			const metrics = buildNewYearMetrics(
				code,
				data,
				snapshot,
				history
			)
			recordMetricsHistory(code, snapshot)
			metricsCache.set(code, {
				data: metrics,
				fetchedAt: snapshot.fetchedAt,
			})
			return metrics
		})
		.catch((error) => {
			console.error(
				`[ServerOnline] NewYear metrics fetch failed for ${code}:`,
				error
			)
			const data = unavailableMetrics(code, 'UNO API unavailable')
			metricsCache.set(code, { data, fetchedAt: Date.now() })
			return data
		})
		.finally(() => {
			metricsInFlight.delete(code)
		})

	metricsInFlight.set(code, task)
	return task
}

export async function refreshNewYearMetrics(): Promise<void> {
	await Promise.all([refreshMetrics('RU'), refreshMetrics('EU')])
}

export async function getNewYearMetrics(
	region: NewYearRegion = 'RU'
): Promise<NewYearMetrics> {
	const cached = metricsCache.get(region)
	if (
		cached &&
		Date.now() - cached.fetchedAt < NEWYEAR_METRICS_CACHE_TTL_MS
	) {
		return cached.data
	}
	return refreshMetrics(region)
}

export async function getNewYearLeaderboard(
	region: NewYearRegion = 'RU',
	limit = NEWYEAR_DEFAULT_LIMIT,
	offset = 0,
	search = ''
): Promise<NewYearLeaderboard> {
	const cached = cache.get(region)
	const data =
		cached && Date.now() - cached.fetchedAt < NEWYEAR_CACHE_TTL_MS
			? cached.data
			: await refreshNewYear(region)

	const query = search.trim().toLowerCase()
	const players = query
		? data.players.filter((player) =>
				player.nickname.toLowerCase().includes(query)
			)
		: data.players

	return {
		...data,
		count: query ? players.length : data.count,
		players: players.slice(offset, offset + Math.max(1, limit)),
	}
}
