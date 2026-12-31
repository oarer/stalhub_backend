import { describe, expect, test } from 'bun:test'
import { buildMonthlyData } from '../src/app/api/personal/monthly'

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)

describe('personal monthly snapshot aggregation', () => {
	test('aggregates counters against previous month baseline', () => {
		const built = buildMonthlyData({
			year: 2027,
			month: 3,
			region: 'RU',
			characterName: 'Stalker',
			characterUuid: 'uuid-1',
			baseline: {
				day: day('2027-02-28'),
				stats: [
					{ id: 'kil', value: 9 },
					{ id: 'dea', value: 4 },
					{ id: 'sho-fir', value: 100 },
					{ id: 'sho-hit', value: 50 },
					{ id: 'sho-hea', value: 10 },
					{ id: 'pla-tim', value: 1000 },
					{ id: 'dis-on-foo', value: 100000 },
					{ id: 'reg-tim', value: 100 },
					{ id: 'max-kil-ser', value: 3 },
					{ id: 'que-fin', value: 0 },
				],
			},
			days: [
				{
					day: day('2027-03-01'),
					profile: { alliance: 'stalkers' },
					stats: [
						{ id: 'kil', value: 12 },
						{ id: 'dea', value: 6 },
						{ id: 'sho-fir', value: 120 },
						{ id: 'sho-hit', value: 65 },
						{ id: 'sho-hea', value: 15 },
						{ id: 'pla-tim', value: 3_601_000 },
						{ id: 'dis-on-foo', value: 300000 },
						{ id: 'reg-tim', value: 100 },
						{ id: 'max-kil-ser', value: 5 },
						{ id: 'que-fin', value: 2 },
					],
				},
				{
					day: day('2027-03-02'),
					profile: { alliance: 'stalkers' },
					stats: [
						{ id: 'kil', value: 15 },
						{ id: 'dea', value: 7 },
						{ id: 'sho-fir', value: 150 },
						{ id: 'sho-hit', value: 80 },
						{ id: 'sho-hea', value: 20 },
						{ id: 'pla-tim', value: 7_201_000 },
						{ id: 'dis-on-foo', value: 400000 },
						{ id: 'reg-tim', value: 100 },
						{ id: 'max-kil-ser', value: 6 },
						{ id: 'que-fin', value: 3 },
					],
				},
			],
		})

		expect(built.daysWithData).toBe(2)
		expect(built.data.year).toBe(2027)
		expect(built.data.month).toBe(3)
		expect(built.data.coverage).toEqual({
			days_with_data: 2,
			days_in_month: 31,
			first_day: '2027-03-01',
			last_day: '2027-03-02',
			missing_days: 29,
		})
		expect(built.data.core.kil).toMatchObject({
			start: 9,
			end: 15,
			delta: 6,
			min: 12,
			max: 15,
			reset: false,
		})
		expect(built.data.core['max-kil-ser']?.peak).toBe(6)
		expect(built.data.deltas['reg-tim']).toBeUndefined()
		expect(built.data.deltas['que-fin']).toBe(3)
		expect(built.data.derived).toMatchObject({
			kd: 2,
			accuracy: 0.6,
			hs_rate: 0.333333,
			playtime_hours: 2,
			distance_km: 3,
			active_days: 2,
			avg_playtime_per_active_day: 1,
		})
		expect(built.data.daily).toHaveLength(2)
		expect(built.data.daily[0]).toMatchObject({
			day: '2027-03-01',
			kil: 3,
			dea: 2,
			'pla-tim': 3_600_000,
		})
		expect(built.data.highlights.active_days).toBe(2)
		expect(built.data.highlights.longest_active_streak).toBe(2)
		expect(built.data.highlights.best_day?.day).toBe('2027-03-01')
		expect(built.data.stages).toMatchObject({
			sessions: 0,
			kills: 0,
			kd: 0,
		})
	})

	test('flags counter resets and clamps negative daily deltas', () => {
		const built = buildMonthlyData({
			year: 2027,
			month: 4,
			region: 'RU',
			characterName: 'Stalker',
			characterUuid: null,
			baseline: {
				day: day('2027-03-31'),
				stats: [{ id: 'kil', value: 100 }],
			},
			days: [
				{
					day: day('2027-04-01'),
					stats: [{ id: 'kil', value: 20 }],
				},
			],
		})

		expect(built.data.core.kil).toMatchObject({
			start: 100,
			end: 20,
			delta: -80,
			reset: true,
		})
		expect(built.data.daily[0]?.kil).toBe(0)
		expect(built.data.highlights.active_days).toBe(0)
	})

	test('uses first snapshot as baseline when previous month is missing', () => {
		const built = buildMonthlyData({
			year: 2027,
			month: 5,
			region: 'EU',
			characterName: 'Nomad',
			characterUuid: 'u2',
			days: [
				{ day: day('2027-05-03'), stats: [{ id: 'kil', value: 5 }] },
				{ day: day('2027-05-05'), stats: [{ id: 'kil', value: 8 }] },
			],
		})
		expect(built.data.core.kil).toMatchObject({
			start: 5,
			end: 8,
			delta: 3,
		})
		expect(built.data.coverage.days_with_data).toBe(2)
		expect(built.data.highlights.best_day?.day).toBe('2027-05-05')
		expect(built.data.highlights.best_day?.kills).toBe(3)
	})
})
