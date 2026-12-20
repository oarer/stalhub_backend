import { unoService } from '@/app/api/uno/service'

const STORM_REGIONS = [
	{ upstream: 'ru', code: 'RU' },
	{ upstream: 'eu', code: 'EU' },
] as const

export const STORM_CACHE_TTL_MS = 5 * 60 * 1000

type StormCache = {
	data: StormInfo[]
	fetchedAt: number
}

let cache: StormCache | null = null
let inFlight: Promise<StormInfo[]> | null = null

export type StormState = 'PREPARATION' | 'ACTIVE' | 'ENDING' | null

export interface StormInfo {
	region: string
	supported: boolean
	available: boolean
	online: boolean
	stale: boolean
	state: StormState
	stateChangeTime: string | null
	startTime: string | null
	nextStartAt: string | null
	secondsUntilStart: number | null
	scheduleExpired: boolean
	observedAt: string | null
	ageSeconds: number | null
	freshnessReason: string | null
	error: string | null
}

const STATES = new Set(['PREPARATION', 'ACTIVE', 'ENDING'])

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

function asState(value: unknown): StormState {
	if (typeof value !== 'string') return null
	const upper = value.toUpperCase()
	return STATES.has(upper) ? (upper as StormState) : null
}

export function normalizeWeather(
	region: string,
	raw: unknown
): StormInfo {
	const body = asRecord(raw)
	const events = asRecord(body.events)
	const snowstorm = asRecord(events.snowstorm)
	const firstState = asRecord(snowstorm.first_state)

	return {
		region: region.toUpperCase(),
		supported: body.supported === true,
		available: body.available === true && snowstorm.available !== false,
		online: body.online === true,
		stale: body.stale === true || snowstorm.stale === true,
		state: asState(firstState.state),
		stateChangeTime: asString(firstState.state_change_time),
		startTime: asString(firstState.start_time),
		nextStartAt:
			asString(snowstorm.next_start_at) ??
			asString(firstState.scheduled_start_time),
		secondsUntilStart: asNumber(snowstorm.seconds_until_start),
		scheduleExpired: snowstorm.schedule_expired === true,
		observedAt:
			asString(snowstorm.observed_at) ?? asString(body.as_of),
		ageSeconds: asNumber(snowstorm.age_seconds),
		freshnessReason: asString(snowstorm.freshness_reason),
		error: asString(body.last_error),
	}
}

function unavailableStorm(region: string, error: string): StormInfo {
	return {
		region,
		supported: false,
		available: false,
		online: false,
		stale: true,
		state: null,
		stateChangeTime: null,
		startTime: null,
		nextStartAt: null,
		secondsUntilStart: null,
		scheduleExpired: false,
		observedAt: null,
		ageSeconds: null,
		freshnessReason: null,
		error,
	}
}

async function loadStorms(): Promise<StormInfo[]> {
	const settled = await Promise.allSettled(
		STORM_REGIONS.map(async ({ upstream, code }) => {
			const raw = await unoService.request<unknown>('/weather', {
				region: upstream,
			})
			return normalizeWeather(code, raw)
		})
	)

	return settled.map((result, index) => {
		const { code } = STORM_REGIONS[index]
		if (result.status === 'fulfilled') return result.value
		console.error(
			`[ServerOnline] Storm fetch failed for ${code}:`,
			result.reason
		)
		return unavailableStorm(code, 'UNO API unavailable')
	})
}

export async function refreshStorms(): Promise<StormInfo[]> {
	if (inFlight) return inFlight

	inFlight = loadStorms()
		.then((data) => {
			cache = { data, fetchedAt: Date.now() }
			return data
		})
		.finally(() => {
			inFlight = null
		})

	return inFlight
}

export async function getStorms(): Promise<StormInfo[]> {
	if (cache && Date.now() - cache.fetchedAt < STORM_CACHE_TTL_MS) {
		return cache.data
	}
	return refreshStorms()
}
