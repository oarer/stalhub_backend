import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

const enabled = process.env.STALHUB_RECAP_TEST === '1'

if (!enabled) {
	test.skip('Recap integration tests require STALHUB_RECAP_TEST=1')
} else {
	const databaseUrl = new URL(process.env.DATABASE_URL ?? '')
	if (
		!['localhost', '127.0.0.1'].includes(databaseUrl.hostname) ||
		!databaseUrl.pathname.endsWith('_recap_test')
	) {
		test.skip('Recap tests require a disposable *_recap_test database')
	} else {
		describe('Recap integration contract', () => {
			let db: typeof import('../src/lib/prisma').prisma
			let generator: typeof import('../src/app/api/recap/generator')
			let personalService: typeof import('../src/app/api/personal/service').personalService
			let recapService: typeof import('../src/app/api/recap/service')
			let userId = 0
			let username = ''
			const year = 2027

			beforeAll(async () => {
				db = (await import('../src/lib/prisma')).prisma
				generator = await import('../src/app/api/recap/generator')
				personalService = (
					await import('../src/app/api/personal/service')
				).personalService
				recapService = await import('../src/app/api/recap/service')
				username = `recap_${Date.now()}`
				const user = await db.user.create({
					data: {
						username,
						name: 'Recap Tester',
						joined_at: new Date('2026-06-01T00:00:00.000Z'),
						user_settings: {
							create: { public_profile: true },
						},
					},
				})
				userId = user.id

				await db.build.create({
					data: {
						external_id: `b_${username}`,
						title: 'Test build',
						data: '{}',
						author_id: userId,
						created_at: new Date('2027-02-01T12:00:00.000Z'),
					},
				})
				await db.post.create({
					data: {
						external_id: `p_${username}`,
						title: 'Test post',
						content: 'hello',
						author_id: userId,
						created_at: new Date('2027-03-01T12:00:00.000Z'),
					},
				})
				await db.personalProfile.create({
					data: {
						user_id: userId,
						region: 'RU',
						character_name: 'RecapChar',
						character_uuid: 'recap-uuid',
					},
				})
				await db.personalDailySnapshot.createMany({
					data: [
						{
							user_id: userId,
							day: new Date('2027-01-10T00:00:00.000Z'),
							region: 'RU',
							character_name: 'RecapChar',
							character_uuid: 'recap-uuid',
							stats: [
								{ id: 'kil', value: 10 },
								{ id: 'pla-tim', value: 1000 },
							] as never,
						},
						{
							user_id: userId,
							day: new Date('2027-01-11T00:00:00.000Z'),
							region: 'RU',
							character_name: 'RecapChar',
							character_uuid: 'recap-uuid',
							stats: [
								{ id: 'kil', value: 17 },
								{ id: 'pla-tim', value: 3_600_000 },
							] as never,
						},
					],
				})
			})

			afterAll(async () => {
				if (!db) return
				await db.recapYear.deleteMany({ where: { year } })
				if (userId)
					await db.user.delete({ where: { id: userId } }).catch(() => undefined)
			})

			test('personal monthly aggregation builds a monthly snapshot', async () => {
				const monthly = await personalService.aggregateMonthForUser(
					userId,
					year,
					1
				)
				expect(monthly).not.toBeNull()
				expect(monthly?.days_with_data).toBe(2)
				const data = monthly?.data as {
					deltas: Record<string, number>
					derived: Record<string, number>
					coverage: Record<string, number>
				}
				expect(data.deltas.kil).toBe(7)
				expect(data.derived.kd).toBe(7)
				expect(data.coverage.missing_days).toBe(29)
			})

			test('year recap generator collects site activity and personal section', async () => {
				const result = await generator.buildRecapsForYear(year)
				const row = result.rows.find((r) => r.user_id === userId)
				expect(row).toBeDefined()
				const data = row?.data as {
					content: {
						builds: { created: number }
						posts: { created: number }
					}
					summary: { total_events: number; rank: number | null }
					personal: { totals: { derived: { kills: number } } } | null
				}
				expect(data.content.builds.created).toBe(1)
				expect(data.content.posts.created).toBe(1)
				expect(data.summary.total_events).toBe(2)
				expect(data.summary.rank).toBe(1)
				expect(data.personal?.totals.derived.kills).toBe(7)
				expect(row?.activity_score).toBe(2)
			})

			test('public recap respects publication and personal privacy', async () => {
				const result = await generator.buildRecapsForYear(year)
				const row = result.rows.find((r) => r.user_id === userId)
				if (!row) throw new Error('recap row missing')
				await db.recapYear.upsert({
					where: { year },
					create: {
						year,
						status: 'PUBLISHED',
						period_start: new Date('2026-12-31T21:00:00.000Z'),
						period_end: new Date('2027-12-31T21:00:00.000Z'),
						users_count: result.usersCount,
						approved_at: new Date(),
					},
					update: {
						status: 'PUBLISHED',
						approved_at: new Date(),
						users_count: result.usersCount,
					},
				})
				await db.userRecap.upsert({
					where: { year_user_id: { year, user_id: userId } },
					create: {
						year,
						user_id: userId,
						data: row.data as never,
						activity_score: row.activity_score,
					},
					update: {
						data: row.data as never,
						activity_score: row.activity_score,
					},
				})

				const priv = await recapService.getPublicRecap(username, year)
				expect((priv.data as Record<string, unknown>).personal).toBeUndefined()

				await db.personalProfile.update({
					where: { user_id: userId },
					data: { is_public: true },
				})
				const pub = await recapService.getPublicRecap(username, year)
				expect((pub.data as Record<string, unknown>).personal).toBeDefined()

				const mine = await recapService.getMyRecap(userId, year)
				expect((mine.data as Record<string, unknown>).personal).toBeDefined()

				const years = await recapService.listPublishedYears()
				expect(years.some((y: { year: number }) => y.year === year)).toBe(true)
			})
		})
	}
}
