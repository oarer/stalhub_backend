export const MSK_OFFSET_MS = 3 * 60 * 60 * 1000

export function mskDate(d: Date = new Date()): string {
	return new Date(d.getTime() + MSK_OFFSET_MS).toISOString().slice(0, 10)
}

export function mskNow(): Date {
	return new Date(Date.now() + MSK_OFFSET_MS)
}

export function mskHour(): number {
	return mskNow().getUTCHours()
}

export function isBeforeMskHour(hour: number): boolean {
	return mskHour() < hour
}

export function mskYear(d: Date = new Date()): number {
	return Number(mskDate(d).slice(0, 4))
}

export function mskYearPeriod(year: number): {
	start: Date
	end: Date
} {
	return {
		start: new Date(Date.UTC(year, 0, 1) - MSK_OFFSET_MS),
		end: new Date(Date.UTC(year + 1, 0, 1) - MSK_OFFSET_MS),
	}
}

export function mskMonthPeriod(
	year: number,
	month: number
): { start: Date; end: Date } {
	return {
		start: new Date(Date.UTC(year, month - 1, 1) - MSK_OFFSET_MS),
		end: new Date(Date.UTC(year, month, 1) - MSK_OFFSET_MS),
	}
}

export function mskDay(d: Date = new Date()): Date {
	return new Date(`${mskDate(d)}T00:00:00.000Z`)
}

export function mskDayKey(d: Date): string {
	return d.toISOString().slice(0, 10)
}
