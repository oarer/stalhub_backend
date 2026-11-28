/**
 * Create the "Мета года" (WEAPON) award category.
 *
 * Usage:
 *   bun run scripts/awards-seed-weapon-category.ts [campaignId|year]
 *
 * The category is upserted by campaign + slug, so it is safe to run twice.
 * Only weapons from the game catalog are accepted as nominees (UNO items are
 * excluded); players submit them through the suggestion flow.
 */

export {}

function normalizeDatabaseUrl(value: string) {
	let url = value.trim()
	if (
		(url.startsWith('"') && url.endsWith('"')) ||
		(url.startsWith("'") && url.endsWith("'"))
	) {
		url = url.slice(1, -1)
	}
	url = url.replace(/@postgres:/, '@localhost:')
	url = url.replace(
		/(postgres(?:ql)?:\/\/[^:@/]+:[^@/]+)(localhost:\d+)/,
		'$1@$2'
	)
	return url
}

process.env.DATABASE_URL = normalizeDatabaseUrl(
	process.env.DATABASE_URL ?? ''
)

const SLUG = 'meta-goda'
const TITLE = {
	ru: 'Мета года',
	en: 'Meta of the Year',
	es: 'Meta del año',
	fr: 'Méta de l’année',
	ko: '올해의 메타',
}
const DESCRIPTION = {
	ru: 'Лучшее оружие года. Предложить можно только оружие из каталога игры.',
	en: 'Best weapon of the year. Only weapons from the game catalog can be suggested.',
	es: 'Mejor arma del año. Solo se pueden sugerir armas del catálogo del juego.',
	fr: 'Meilleure arme de l’année. Seules les armes du catalogue du jeu peuvent être proposées.',
	ko: '올해 최고의 무기. 게임 카탈로그의 무기만 추천할 수 있습니다.',
}

const target = process.argv[2]
const { prisma } = await import('@/lib/prisma')

function fail(message: string): never {
	console.error(message)
	process.exit(1)
}

async function resolveCampaign() {
	if (target) {
		const byId = await prisma.awardCampaign.findUnique({
			where: { id: target },
			select: { id: true, year: true, title: true },
		})
		if (byId) return byId
		const year = Number(target)
		if (Number.isInteger(year)) {
			const byYear = await prisma.awardCampaign.findFirst({
				where: { year, is_test: false },
				select: { id: true, year: true, title: true },
			})
			if (byYear) return byYear
		}
		fail(`Campaign "${target}" not found. Pass a campaign id or year.`)
	}
	const latest = await prisma.awardCampaign.findFirst({
		where: { is_test: false },
		orderBy: { year: 'desc' },
		select: { id: true, year: true, title: true },
	})
	if (!latest) fail('No award campaigns found. Pass a year.')
	return latest
}

const campaign = await resolveCampaign()

try {
	const max = await prisma.awardCategory.aggregate({
		where: { campaign_id: campaign.id },
		_max: { position: true },
	})
	const category = await prisma.awardCategory.upsert({
		where: {
			campaign_id_slug: {
				campaign_id: campaign.id,
				slug: SLUG,
			},
		},
		create: {
			campaign_id: campaign.id,
			slug: SLUG,
			title_i18n: TITLE,
			description_i18n: DESCRIPTION,
			kind: 'WEAPON',
			position: (max._max.position ?? 0) + 1,
			allow_suggestions: true,
		},
		update: {
			title_i18n: TITLE,
			description_i18n: DESCRIPTION,
			kind: 'WEAPON',
			allow_suggestions: true,
		},
		select: { id: true, slug: true, position: true },
	})
	console.log(
		`Campaign: ${campaign.title} (${campaign.year}) [${campaign.id}]`
	)
	console.log(
		`Category ready: ${category.slug} (#${category.position}) [${category.id}]`
	)
} finally {
	await prisma.$disconnect()
}
