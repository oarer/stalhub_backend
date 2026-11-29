import { describe, expect, test } from 'bun:test'
import {
	DEFAULT_HOT_AUCTION_SETTINGS,
	getHotAuctionSettings,
	type HotAuctionConfig,
	type HotAuctionSettings,
	HotAuctionSettingsError,
	mergeHotAuctionSettings,
	settingsFromConfig,
	validateHotAuctionSettingsPatch,
} from '@/app/api/hot-auction/settings'
import { env } from '@/env'

const base: HotAuctionSettings = {
	enabled: true,
	ttl_ms: 15_000,
	jitter_min_ms: 500,
	jitter_max_ms: 2500,
	max_items_per_conn: 2,
	max_conns_per_user: 0,
	max_connections: 0,
	max_channels: 500,
	allowed_regions: ['ru', 'eu'],
	allowed_items: [],
	auth_required: true,
}

const configWith = (
	settings: HotAuctionSettings,
	overrides: Partial<HotAuctionSettings> = {}
): HotAuctionConfig => ({
	...settings,
	...overrides,
	updated_at: '2026-11-29T00:00:00.000Z',
	updated_by: null,
})

describe('hot auction settings defaults', () => {
	test('defaults mirror the environment fallbacks', () => {
		expect(DEFAULT_HOT_AUCTION_SETTINGS).toEqual({
			enabled: env.HOT_AUCTION_ENABLED,
			ttl_ms: env.HOT_AUCTION_TTL_MS,
			jitter_min_ms: env.HOT_AUCTION_JITTER_MIN_MS,
			jitter_max_ms: env.HOT_AUCTION_JITTER_MAX_MS,
			max_items_per_conn: env.HOT_AUCTION_MAX_ITEMS_PER_CONN,
			max_conns_per_user: env.HOT_AUCTION_MAX_CONNS_PER_USER,
			max_connections: env.HOT_AUCTION_MAX_CONNECTIONS,
			max_channels: env.HOT_AUCTION_MAX_CHANNELS,
			allowed_regions: ['ru', 'eu'],
			allowed_items: [],
			auth_required: true,
		})
	})

	test('exports the documented default values', () => {
		expect(DEFAULT_HOT_AUCTION_SETTINGS.ttl_ms).toBe(15_000)
		expect(DEFAULT_HOT_AUCTION_SETTINGS.jitter_min_ms).toBe(500)
		expect(DEFAULT_HOT_AUCTION_SETTINGS.jitter_max_ms).toBe(2500)
		expect(DEFAULT_HOT_AUCTION_SETTINGS.max_items_per_conn).toBe(2)
	})

	test('getHotAuctionSettings returns isolated copies', async () => {
		const first = await getHotAuctionSettings()
		const expected = [...first.allowed_regions]
		first.allowed_regions.length = 0
		first.allowed_items.push('mutated')
		const second = await getHotAuctionSettings()
		expect(second.allowed_regions).toEqual(expected)
		expect(second.allowed_items).not.toContain('mutated')
	})
})

describe('hot auction settings validation', () => {
	test('rejects out-of-range numbers', () => {
		for (const patch of [
			{ ttl_ms: 999 },
			{ ttl_ms: 120_001 },
			{ max_items_per_conn: 0 },
			{ max_items_per_conn: 51 },
			{ jitter_min_ms: -1 },
			{ max_conns_per_user: -1 },
			{ max_connections: -1 },
			{ max_channels: -1 },
			{ ttl_ms: 1500.5 },
		]) {
			expect(() => validateHotAuctionSettingsPatch(patch)).toThrow(
				HotAuctionSettingsError
			)
		}
	})

	test('rejects unknown keys and non-object payloads', () => {
		expect(() => validateHotAuctionSettingsPatch({ foo: 1 })).toThrow(
			HotAuctionSettingsError
		)
		expect(() => validateHotAuctionSettingsPatch(null)).toThrow(
			HotAuctionSettingsError
		)
		expect(() => validateHotAuctionSettingsPatch([])).toThrow(
			HotAuctionSettingsError
		)
		expect(() => validateHotAuctionSettingsPatch('ttl_ms=5')).toThrow(
			HotAuctionSettingsError
		)
	})

	test('rejects unsupported regions and empty region lists', () => {
		expect(() =>
			validateHotAuctionSettingsPatch({ allowed_regions: ['us'] })
		).toThrow(HotAuctionSettingsError)
		expect(() =>
			validateHotAuctionSettingsPatch({ allowed_regions: [] })
		).toThrow(HotAuctionSettingsError)
	})

	test('rejects malformed item allowlists', () => {
		expect(() =>
			validateHotAuctionSettingsPatch({ allowed_items: ['has space'] })
		).toThrow(HotAuctionSettingsError)
		expect(() =>
			validateHotAuctionSettingsPatch({
				allowed_items: ['a'.repeat(65)],
			})
		).toThrow(HotAuctionSettingsError)
	})

	test('accepts a valid partial patch', () => {
		expect(
			validateHotAuctionSettingsPatch({
				enabled: false,
				ttl_ms: 30_000,
				allowed_items: ['11205', 'item_2'],
			})
		).toEqual({
			enabled: false,
			ttl_ms: 30_000,
			allowed_items: ['11205', 'item_2'],
		})
	})

	test('ignores read-only metadata echoed back from GET', () => {
		expect(
			validateHotAuctionSettingsPatch({
				id: 1,
				updated_at: '2026-11-29T00:00:00.000Z',
				updated_by: 4,
				ttl_ms: 30_000,
			})
		).toEqual({ ttl_ms: 30_000 })
	})

	test('merge refuses jitter_min above jitter_max', () => {
		expect(() =>
			mergeHotAuctionSettings(base, {
				jitter_min_ms: 4000,
				jitter_max_ms: 1000,
			})
		).toThrow(HotAuctionSettingsError)
		expect(() =>
			mergeHotAuctionSettings(base, { jitter_min_ms: 6000 })
		).toThrow(HotAuctionSettingsError)
	})

	test('merge dedupes allowlists and trims item ids', () => {
		const merged = mergeHotAuctionSettings(base, {
			allowed_items: [' 11205 ', '11205', '', 'item_2'],
			allowed_regions: ['ru', 'ru'],
		})
		expect(merged.allowed_items).toEqual(['11205', 'item_2'])
		expect(merged.allowed_regions).toEqual(['ru'])
	})

	test('merge keeps untouched fields intact', () => {
		const merged = mergeHotAuctionSettings(base, { ttl_ms: 20_000 })
		expect(merged).toEqual({ ...base, ttl_ms: 20_000 })
		expect(base.ttl_ms).toBe(15_000)
	})

	test('empty allowed_items means every item is allowed', () => {
		expect(mergeHotAuctionSettings(base, {}).allowed_items).toEqual([])
	})

	test('settingsFromConfig strips metadata fields', () => {
		const settings = settingsFromConfig({
			...base,
			updated_at: '2026-11-29T00:00:00.000Z',
			updated_by: 7,
		})
		expect(settings).toEqual(base)
		expect('updated_at' in settings).toBe(false)
	})

	test('HOT_AUCTION_ENABLED=false overrides a persisted enabled row', () => {
		const original = env.HOT_AUCTION_ENABLED
		try {
			env.HOT_AUCTION_ENABLED = false
			expect(
				settingsFromConfig(configWith(base, { enabled: true })).enabled
			).toBe(false)
			env.HOT_AUCTION_ENABLED = true
			expect(
				settingsFromConfig(configWith(base, { enabled: false })).enabled
			).toBe(false)
		} finally {
			env.HOT_AUCTION_ENABLED = original
		}
	})
})
