import { z } from 'zod'
import { env } from '@/env'
import { prisma } from '@/lib/prisma'

export const HOT_AUCTION_REGIONS = ['ru', 'eu'] as const
export type HotAuctionRegion = (typeof HOT_AUCTION_REGIONS)[number]

export const HOT_AUCTION_ITEM_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

export interface HotAuctionSettings {
	enabled: boolean
	ttl_ms: number
	jitter_min_ms: number
	jitter_max_ms: number
	max_items_per_conn: number
	max_conns_per_user: number
	max_connections: number
	max_channels: number
	allowed_regions: HotAuctionRegion[]
	allowed_items: string[]
	auth_required: boolean
}

export interface HotAuctionConfig extends HotAuctionSettings {
	updated_at: string | null
	updated_by: number | null
}

export type HotAuctionSettingsPatch = Partial<HotAuctionSettings>

export const DEFAULT_HOT_AUCTION_SETTINGS: Readonly<HotAuctionSettings> = {
	enabled: env.HOT_AUCTION_ENABLED,
	ttl_ms: env.HOT_AUCTION_TTL_MS,
	jitter_min_ms: env.HOT_AUCTION_JITTER_MIN_MS,
	jitter_max_ms: env.HOT_AUCTION_JITTER_MAX_MS,
	max_items_per_conn: env.HOT_AUCTION_MAX_ITEMS_PER_CONN,
	max_conns_per_user: env.HOT_AUCTION_MAX_CONNS_PER_USER,
	max_connections: env.HOT_AUCTION_MAX_CONNECTIONS,
	max_channels: env.HOT_AUCTION_MAX_CHANNELS,
	allowed_regions: [...HOT_AUCTION_REGIONS],
	allowed_items: [],
	auth_required: true,
}

const SETTINGS_CACHE_TTL_MS = 10_000
const SETTINGS_READ_TIMEOUT_MS = 2000
const CONFIG_ID = 1
const MAX_ALLOWED_ITEMS = 1000

export class HotAuctionSettingsError extends Error {
	constructor(
		readonly code: string,
		message: string
	) {
		super(message)
		this.name = 'HotAuctionSettingsError'
	}
}

const patchSchema = z.strictObject({
	enabled: z.boolean().optional(),
	ttl_ms: z.number().int().min(1000).max(120_000).optional(),
	jitter_min_ms: z.number().int().min(0).max(60_000).optional(),
	jitter_max_ms: z.number().int().min(0).max(60_000).optional(),
	max_items_per_conn: z.number().int().min(1).max(50).optional(),
	max_conns_per_user: z.number().int().min(0).max(10_000).optional(),
	max_connections: z.number().int().min(0).max(1_000_000).optional(),
	max_channels: z.number().int().min(0).max(100_000).optional(),
	allowed_regions: z
		.array(z.enum(HOT_AUCTION_REGIONS))
		.min(1)
		.max(HOT_AUCTION_REGIONS.length)
		.optional(),
	allowed_items: z
		.array(
			z
				.string()
				.transform((item) => item.trim())
				.refine(
					(item) =>
						item === '' || HOT_AUCTION_ITEM_ID_PATTERN.test(item),
					{
						message: 'items must match /^[A-Za-z0-9_-]{1,64}$/',
					}
				)
		)
		.max(MAX_ALLOWED_ITEMS)
		.optional(),
	auth_required: z.boolean().optional(),
})

// Read-only metadata returned by GET /config; clients may echo it back on PATCH.
const CONFIG_METADATA_KEYS = new Set(['id', 'updated_at', 'updated_by'])

export function cloneHotAuctionSettings(
	settings: HotAuctionSettings
): HotAuctionSettings {
	return {
		enabled: settings.enabled,
		ttl_ms: settings.ttl_ms,
		jitter_min_ms: settings.jitter_min_ms,
		jitter_max_ms: settings.jitter_max_ms,
		max_items_per_conn: settings.max_items_per_conn,
		max_conns_per_user: settings.max_conns_per_user,
		max_connections: settings.max_connections,
		max_channels: settings.max_channels,
		allowed_regions: [...settings.allowed_regions],
		allowed_items: [...settings.allowed_items],
		auth_required: settings.auth_required,
	}
}

/**
 * Effective runtime settings. `HOT_AUCTION_ENABLED=false` is an emergency
 * kill-switch: it disables the channel regardless of the persisted row.
 */
export function settingsFromConfig(
	config: HotAuctionConfig
): HotAuctionSettings {
	const settings = cloneHotAuctionSettings(config)
	settings.enabled = settings.enabled && env.HOT_AUCTION_ENABLED
	return settings
}

function uniqueRegions(regions: readonly string[]): HotAuctionRegion[] {
	const known = [
		...new Set(
			regions.filter((region): region is HotAuctionRegion =>
				(HOT_AUCTION_REGIONS as readonly string[]).includes(region)
			)
		),
	]
	// A row with only unknown regions must never leave the channel region-less.
	return known.length ? known : [...HOT_AUCTION_REGIONS]
}

function uniqueItems(items: readonly string[]): string[] {
	return [...new Set(items.map((item) => item.trim()).filter(Boolean))]
}

export function validateHotAuctionSettingsPatch(
	input: unknown
): HotAuctionSettingsPatch {
	if (input === null || typeof input !== 'object' || Array.isArray(input)) {
		throw new HotAuctionSettingsError(
			'invalid_body',
			'Config patch must be a JSON object'
		)
	}
	const sanitized = Object.fromEntries(
		Object.entries(input).filter(([key]) => !CONFIG_METADATA_KEYS.has(key))
	)
	const parsed = patchSchema.safeParse(sanitized)
	if (!parsed.success) throw patchError(parsed.error)
	return parsed.data
}

function patchError(error: z.ZodError): HotAuctionSettingsError {
	const issue = error.issues[0]
	const path = issue?.path.join('.') || 'body'
	return new HotAuctionSettingsError(
		'invalid_setting',
		`${path}: ${issue?.message ?? 'invalid value'}`
	)
}

export function mergeHotAuctionSettings(
	current: HotAuctionSettings,
	patch: unknown
): HotAuctionSettings {
	const parsed = validateHotAuctionSettingsPatch(patch)
	const merged: HotAuctionSettings = {
		...cloneHotAuctionSettings(current),
		...parsed,
	}
	merged.allowed_regions = uniqueRegions(merged.allowed_regions)
	merged.allowed_items = uniqueItems(merged.allowed_items)

	if (!merged.allowed_regions.length) {
		throw new HotAuctionSettingsError(
			'jitter_range',
			'allowed_regions cannot be empty'
		)
	}
	if (merged.jitter_min_ms > merged.jitter_max_ms) {
		throw new HotAuctionSettingsError(
			'jitter_range',
			'jitter_min_ms must be less than or equal to jitter_max_ms'
		)
	}
	return merged
}

function defaultConfig(): HotAuctionConfig {
	return {
		...cloneHotAuctionSettings(DEFAULT_HOT_AUCTION_SETTINGS),
		updated_at: null,
		updated_by: null,
	}
}

function configFromRow(row: {
	enabled: boolean
	ttl_ms: number
	jitter_min_ms: number
	jitter_max_ms: number
	max_items_per_conn: number
	max_conns_per_user: number
	max_connections: number
	max_channels: number
	allowed_regions: string[]
	allowed_items: string[]
	auth_required: boolean
	updated_at: Date
	updated_by: number | null
}): HotAuctionConfig {
	return {
		enabled: row.enabled,
		ttl_ms: row.ttl_ms,
		jitter_min_ms: row.jitter_min_ms,
		jitter_max_ms: row.jitter_max_ms,
		max_items_per_conn: row.max_items_per_conn,
		max_conns_per_user: row.max_conns_per_user,
		max_connections: row.max_connections,
		max_channels: row.max_channels,
		allowed_regions: uniqueRegions(row.allowed_regions),
		allowed_items: uniqueItems(row.allowed_items),
		auth_required: row.auth_required,
		updated_at: row.updated_at.toISOString(),
		updated_by: row.updated_by,
	}
}

let cache: { value: HotAuctionConfig; expires: number } | null = null
let inflight: Promise<HotAuctionConfig> | null = null
let generation = 0
let lastDbErrorAt = 0

const dbReadTimeout = (ms: number) =>
	new Promise<never>((_, reject) =>
		setTimeout(() => reject(new Error('settings read timeout')), ms).unref()
	)

async function queryConfig(): Promise<HotAuctionConfig> {
	const row = await prisma.hotAuctionConfig.findUnique({
		where: { id: CONFIG_ID },
	})
	return row ? configFromRow(row) : defaultConfig()
}

async function readConfig(): Promise<HotAuctionConfig> {
	try {
		return await Promise.race([
			queryConfig(),
			dbReadTimeout(SETTINGS_READ_TIMEOUT_MS),
		])
	} catch (err) {
		if (Date.now() - lastDbErrorAt > 60_000) {
			lastDbErrorAt = Date.now()
			console.warn(
				'[hot-auction] Failed to load settings, using env defaults:',
				err
			)
		}
		return defaultConfig()
	}
}

function cloneConfig(config: HotAuctionConfig): HotAuctionConfig {
	return {
		...cloneHotAuctionSettings(config),
		updated_at: config.updated_at,
		updated_by: config.updated_by,
	}
}

export async function getHotAuctionConfig(
	force = false
): Promise<HotAuctionConfig> {
	if (!force && cache && cache.expires > Date.now())
		return cloneConfig(cache.value)

	if (!inflight) {
		const startedAt = generation
		inflight = readConfig()
			.then((value) => {
				if (startedAt === generation)
					cache = {
						value,
						expires: Date.now() + SETTINGS_CACHE_TTL_MS,
					}
				return value
			})
			.finally(() => {
				inflight = null
			})
	}
	return cloneConfig(await inflight)
}

/** Admin read path: surfaces database failures instead of masking them with defaults. */
export async function loadHotAuctionConfig(): Promise<HotAuctionConfig> {
	return cloneConfig(await queryConfig())
}

export async function getHotAuctionSettings(): Promise<HotAuctionSettings> {
	return settingsFromConfig(await getHotAuctionConfig())
}

export function invalidateHotAuctionSettingsCache() {
	generation++
	cache = null
}

function remember(config: HotAuctionConfig) {
	invalidateHotAuctionSettingsCache()
	cache = {
		value: cloneConfig(config),
		expires: Date.now() + SETTINGS_CACHE_TTL_MS,
	}
}

export async function saveHotAuctionSettings(
	settings: HotAuctionSettings,
	actorId: number | null
): Promise<HotAuctionConfig> {
	const data = {
		enabled: settings.enabled,
		ttl_ms: settings.ttl_ms,
		jitter_min_ms: settings.jitter_min_ms,
		jitter_max_ms: settings.jitter_max_ms,
		max_items_per_conn: settings.max_items_per_conn,
		max_conns_per_user: settings.max_conns_per_user,
		max_connections: settings.max_connections,
		max_channels: settings.max_channels,
		allowed_regions: uniqueRegions(settings.allowed_regions),
		allowed_items: uniqueItems(settings.allowed_items),
		auth_required: settings.auth_required,
		updated_by: actorId,
	}
	const row = await prisma.hotAuctionConfig.upsert({
		where: { id: CONFIG_ID },
		create: { id: CONFIG_ID, ...data },
		update: data,
	})
	const config = configFromRow(row)
	remember(config)
	return config
}

// Concurrent PATCHes must not clobber each other: read-modify-write is serialized.
let writeQueue: Promise<unknown> = Promise.resolve()

export async function saveHotAuctionConfig(
	patch: unknown,
	actorId: number | null
): Promise<HotAuctionConfig> {
	const run = async () => {
		const current = await queryConfig()
		return saveHotAuctionSettings(
			mergeHotAuctionSettings(settingsFromConfig(current), patch),
			actorId
		)
	}
	const next = writeQueue.then(run, run)
	writeQueue = next.catch(() => undefined)
	return next
}
