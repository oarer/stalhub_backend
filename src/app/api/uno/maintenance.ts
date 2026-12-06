import { redis } from 'bun'

export const UNO_MAINTENANCE_KEY = 'uno:maintenance'

const MAINTENANCE_CACHE_TTL_MS = 5_000

export interface UnoMaintenanceState {
	enabled: boolean
	message: string
	updated_at: string | null
	updated_by: number | null
}

export const DEFAULT_UNO_MAINTENANCE: Readonly<UnoMaintenanceState> = {
	enabled: false,
	message: '',
	updated_at: null,
	updated_by: null,
}

let cache: { value: UnoMaintenanceState; expires: number } | null = null

function cloneState(state: UnoMaintenanceState): UnoMaintenanceState {
	return {
		enabled: state.enabled,
		message: state.message,
		updated_at: state.updated_at,
		updated_by: state.updated_by,
	}
}

function parseState(raw: string | null): UnoMaintenanceState {
	if (!raw) return cloneState(DEFAULT_UNO_MAINTENANCE)
	try {
		const parsed = JSON.parse(raw) as Partial<UnoMaintenanceState>
		return {
			enabled: parsed.enabled === true,
			message: typeof parsed.message === 'string' ? parsed.message : '',
			updated_at:
				typeof parsed.updated_at === 'string'
					? parsed.updated_at
					: null,
			updated_by:
				typeof parsed.updated_by === 'number'
					? parsed.updated_by
					: null,
		}
	} catch {
		return cloneState(DEFAULT_UNO_MAINTENANCE)
	}
}

export async function getUnoMaintenance(
	force = false
): Promise<UnoMaintenanceState> {
	if (!force && cache && cache.expires > Date.now()) {
		return cloneState(cache.value)
	}
	try {
		const state = parseState(await redis.get(UNO_MAINTENANCE_KEY))
		cache = {
			value: state,
			expires: Date.now() + MAINTENANCE_CACHE_TTL_MS,
		}
		return cloneState(state)
	} catch (err) {
		console.error('[uno] failed to read maintenance state:', err)
		return cloneState(DEFAULT_UNO_MAINTENANCE)
	}
}

export async function isUnoMaintenanceEnabled(): Promise<boolean> {
	return (await getUnoMaintenance()).enabled
}

export async function setUnoMaintenance(
	patch: { enabled: boolean; message?: string },
	actorId: number | null
): Promise<UnoMaintenanceState> {
	const current = await getUnoMaintenance(true)
	const state: UnoMaintenanceState = {
		enabled: patch.enabled,
		message:
			patch.message === undefined
				? current.message
				: patch.message.trim().slice(0, 500),
		updated_at: new Date().toISOString(),
		updated_by: actorId,
	}
	await redis.set(UNO_MAINTENANCE_KEY, JSON.stringify(state))
	cache = {
		value: state,
		expires: Date.now() + MAINTENANCE_CACHE_TTL_MS,
	}
	return cloneState(state)
}

export function invalidateUnoMaintenanceCache(): void {
	cache = null
}
