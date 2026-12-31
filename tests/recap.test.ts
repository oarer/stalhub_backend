import { describe, expect, test } from 'bun:test'
import {
	buildPersonalYearSection,
	computeRanks,
	sanitizeRecapData,
} from '../src/app/api/recap/aggregate'
import { RECAP_MIN_YEAR } from '../src/app/api/recap/constants'
import { mskMonthPeriod, mskYearPeriod } from '../src/lib/msk'

describe('msk periods', () => {
	test('year period uses Moscow calendar boundaries', () => {
		const period = mskYearPeriod(2027)
		expect(period.start.toISOString()).toBe('2026-12-31T21:00:00.000Z')
		expect(period.end.toISOString()).toBe('2027-12-31T21:00:00.000Z')
	})

	test('month period uses Moscow calendar boundaries', () => {
		const period = mskMonthPeriod(2027, 3)
		expect(period.start.toISOString()).toBe('2027-02-28T21:00:00.000Z')
		expect(period.end.toISOString()).toBe('2027-03-31T21:00:00.000Z')
	})

	test('recap starts from 2027', () => {
		expect(RECAP_MIN_YEAR).toBe(2027)
	})
})

describe('recap ranks', () => {
	test('computes competition ranks, percentiles and ignores zero scores', () => {
		const ranks = computeRanks([
			{ user_id: 1, score: 10 },
			{ user_id: 2, score: 10 },
			{ user_id: 3, score: 5 },
			{ user_id: 4, score: 0 },
		])
		expect(ranks.get(1)).toEqual({
			rank: 1,
			percentile: 66.67,
			users_ranked: 4,
		})
		expect(ranks.get(2)?.rank).toBe(1)
		expect(ranks.get(3)).toEqual({
			rank: 3,
			percentile: 33.33,
			users_ranked: 4,
		})
		expect(ranks.get(4)).toEqual({
			rank: null,
			percentile: 0,
			users_ranked: 4,
		})
	})
})

describe('personal year section', () => {
	test('sums monthly snapshots and finds best month', () => {
		const section = buildPersonalYearSection([
			{
				month: 1,
				region: 'RU',
				character_name: 'Stalker',
				character_uuid: 'uuid-1',
				data: {
					character: {
						name: 'Stalker',
						region: 'RU',
						uuid: 'uuid-1',
					},
					coverage: { days_with_data: 10 },
					derived: { active_days: 3 },
					deltas: {
						kil: 10,
						dea: 5,
						ast: 2,
						'sho-fir': 100,
						'sho-hit': 50,
						'sho-hea': 10,
						'pla-tim': 3_600_000,
						'dis-on-foo': 100_000,
						'que-fin': 2,
					},
				},
			},
			{
				month: 2,
				region: 'RU',
				character_name: 'Stalker',
				character_uuid: 'uuid-1',
				data: {
					character: {
						name: 'Stalker',
						region: 'RU',
						uuid: 'uuid-1',
					},
					coverage: { days_with_data: 12 },
					derived: { active_days: 4 },
					deltas: {
						kil: 6,
						dea: 5,
						'pla-tim': 7_200_000,
					},
				},
			},
		])

		expect(section).not.toBeNull()
		expect(section?.coverage).toEqual({
			months_with_data: 2,
			days_with_data: 22,
			active_days: 7,
		})
		expect(section?.best_month).toEqual({
			month: 2,
			playtime_hours: 2,
			kills: 6,
		})
		expect(section?.totals.derived).toMatchObject({
			kills: 16,
			deaths: 10,
			assists: 2,
			kd: 1.6,
			playtime_hours: 3,
			distance_km: 1,
			active_days: 7,
			quests: 2,
		})
		expect(section?.months).toHaveLength(2)
		expect(section?.character).toEqual({
			name: 'Stalker',
			region: 'RU',
			uuid: 'uuid-1',
		})
	})

	test('returns null without months', () => {
		expect(buildPersonalYearSection([])).toBeNull()
	})
})

describe('recap privacy sanitizing', () => {
	const data = {
		summary: { total_events: 1 },
		personal: { totals: { derived: { kills: 10 } } },
	}

	test('strips personal section when profile is private', () => {
		expect(sanitizeRecapData(data, false)).toEqual({
			summary: { total_events: 1 },
		})
	})

	test('keeps personal section when profile is public', () => {
		expect(sanitizeRecapData(data, true)).toEqual(data)
	})
})
