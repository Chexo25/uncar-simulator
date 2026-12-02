import * as XLSX from '@e965/xlsx';

const OUTPUT_HEADERS = [
	'Duree_sans_voiture_min',
	'Mode_sans_voiture',
	'Ecart_min',
	'Statut_simulation'
];

const REQUIRED_HEADERS = [
	'Date',
	'Heure_dep',
	'Duree',
	'Mode',
	'Dep_long',
	'Dep_lat',
	'Arr_long',
	'Arr_lat'
];

export interface WorkbookTrip {
	sheetRowIndex: number;
	mode: string;
	isCar: boolean;
	date: string | null;
	time: string | null;
	durationMinutes: number | null;
	fromLon: number | null;
	fromLat: number | null;
	toLon: number | null;
	toLat: number | null;
	validationError?: string;
}

export interface WorkbookTripResult {
	trip: WorkbookTrip;
	alternativeDurationMinutes: number | null;
	alternativeMode: string;
	durationDifferenceMinutes: number | null;
	status: string;
}

export interface ParsedTripWorkbook {
	workbook: XLSX.WorkBook;
	worksheet: XLSX.WorkSheet;
	headerRow: number;
	firstResultColumn: number;
	trips: WorkbookTrip[];
}

function getCellValue(worksheet: XLSX.WorkSheet, row: number, column: number): unknown {
	return worksheet[XLSX.utils.encode_cell({ r: row, c: column })]?.v;
}

function parseExcelDate(value: unknown): { year: number; month: number; day: number } | null {
	if (value instanceof Date && Number.isFinite(value.getTime())) {
		return { year: value.getFullYear(), month: value.getMonth() + 1, day: value.getDate() };
	}

	if (typeof value === 'number' && Number.isFinite(value)) {
		if (Number.isInteger(value) && value >= 10_000_101 && value <= 99_991_231) {
			const compact = String(value).padStart(8, '0');
			return (
				parseExcelDate(`${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`) ??
				parseExcelDate(`${compact.slice(0, 2)}/${compact.slice(2, 4)}/${compact.slice(4, 8)}`)
			);
		}
		const parsed = XLSX.SSF.parse_date_code(value);
		if (parsed) return { year: parsed.y, month: parsed.m, day: parsed.d };
		return null;
	}

	if (typeof value !== 'string' || value.trim() === '') return null;
	const text = value.trim().split(/[ T]/, 1)[0];
	if (/^\d{8}$/.test(text)) {
		return (
			parseExcelDate(`${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`) ??
			parseExcelDate(`${text.slice(0, 2)}/${text.slice(2, 4)}/${text.slice(4, 8)}`)
		);
	}
	const isoDate = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
	const frenchDate = /^(\d{1,2})[/. -](\d{1,2})[/. -](\d{4})$/.exec(text);
	const parts = isoDate
		? { year: Number(isoDate[1]), month: Number(isoDate[2]), day: Number(isoDate[3]) }
		: frenchDate
			? { year: Number(frenchDate[3]), month: Number(frenchDate[2]), day: Number(frenchDate[1]) }
			: null;

	if (
		!parts ||
		parts.month < 1 ||
		parts.month > 12 ||
		parts.day < 1 ||
		parts.day > 31
	) {
		return null;
	}
	const check = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
	return check.getUTCFullYear() === parts.year &&
		check.getUTCMonth() === parts.month - 1 &&
		check.getUTCDate() === parts.day
		? parts
		: null;
}

function projectDateToCurrentWeek(value: unknown): string | null {
	const parts = parseExcelDate(value);
	if (!parts) return null;

	const sourceDate = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
	const now = new Date();
	const referenceDate = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
	const dayDifference = sourceDate.getUTCDay() - referenceDate.getUTCDay();
	referenceDate.setUTCDate(referenceDate.getUTCDate() + dayDifference);

	return [
		referenceDate.getUTCFullYear(),
		String(referenceDate.getUTCMonth() + 1).padStart(2, '0'),
		String(referenceDate.getUTCDate()).padStart(2, '0')
	].join('-');
}

function parseTime(value: unknown): string | null {
	if (value instanceof Date && Number.isFinite(value.getTime())) {
		return `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}`;
	}

	if (typeof value === 'number' && Number.isFinite(value)) {
		if (Number.isInteger(value) && value >= 100) {
			const hours = Math.floor(value / 100);
			const minutes = value % 100;
			if (hours < 24 && minutes < 60) {
				return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
			}
			return null;
		}
		if (Number.isInteger(value) && value >= 0 && value < 24) {
			return `${String(value).padStart(2, '0')}:00`;
		}
		const minutes = Math.round((((value % 1) + 1) % 1) * 1440) % 1440;
		return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
	}

	if (typeof value !== 'string' || value.trim() === '') return null;
	const text = value.trim();
	const timeMatch = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(text);
	if (timeMatch) {
		const hours = Number(timeMatch[1]);
		const minutes = Number(timeMatch[2]);
		if (hours < 24 && minutes < 60) {
			return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
		}
		return null;
	}

	const numericValue = Number(text.replace(',', '.'));
	if (!Number.isFinite(numericValue)) return null;
	return parseTime(numericValue);
}

function parseNumber(value: unknown): number | null {
	if (typeof value === 'number') return Number.isFinite(value) ? value : null;
	if (typeof value !== 'string' || value.trim() === '') return null;
	const parsed = Number(value.trim().replace(',', '.'));
	return Number.isFinite(parsed) ? parsed : null;
}

function isCarMode(mode: string): boolean {
	const normalized = mode.trim().toLocaleLowerCase('fr');
	return normalized === 'car' || normalized.startsWith('voiture') || normalized.startsWith('automobile');
}

export function parseTripWorkbook(data: ArrayBuffer): ParsedTripWorkbook {
	const workbook = XLSX.read(data, { type: 'array', cellDates: true, cellStyles: true });
	const sheetName = workbook.SheetNames[0];
	if (!sheetName) throw new Error('Le classeur ne contient aucune feuille.');

	const worksheet = workbook.Sheets[sheetName];
	const worksheetRange = worksheet['!ref'];
	if (!worksheetRange) throw new Error('La première feuille du classeur est vide.');

	const range = XLSX.utils.decode_range(worksheetRange);
	let headerRow = -1;
	let headerValues: unknown[] = [];
	for (let row = range.s.r; row <= range.e.r; row++) {
		const values = Array.from({ length: range.e.c - range.s.c + 1 }, (_, index) =>
			getCellValue(worksheet, row, range.s.c + index)
		);
		if (values.some((value) => typeof value === 'string' && value.trim() !== '')) {
			headerRow = row;
			headerValues = values;
			break;
		}
	}
	if (headerRow < 0) throw new Error('La première feuille ne contient pas de ligne d’en-têtes.');

	const columns = new Map<string, number>();
	headerValues.forEach((value, index) => {
		if (typeof value === 'string') columns.set(value.trim().toLocaleLowerCase('fr'), range.s.c + index);
	});

	const missingHeaders = REQUIRED_HEADERS.filter(
		(header) => !columns.has(header.toLocaleLowerCase('fr'))
	);
	if (missingHeaders.length > 0) {
		throw new Error(`Colonnes manquantes dans le fichier : ${missingHeaders.join(', ')}.`);
	}

	const column = (header: string) => columns.get(header.toLocaleLowerCase('fr'))!;
	const trips: WorkbookTrip[] = [];

	for (let row = headerRow + 1; row <= range.e.r; row++) {
		const rowValues = Array.from({ length: range.e.c - range.s.c + 1 }, (_, index) =>
			getCellValue(worksheet, row, range.s.c + index)
		);
		if (rowValues.every((value) => value === undefined || value === null || value === '')) continue;

		const rawMode = getCellValue(worksheet, row, column('Mode'));
		const mode = rawMode === undefined || rawMode === null ? '' : String(rawMode).trim();
		const isCar = isCarMode(mode);
		const date = projectDateToCurrentWeek(getCellValue(worksheet, row, column('Date')));
		const time = parseTime(getCellValue(worksheet, row, column('Heure_dep')));
		const durationMinutes = parseNumber(getCellValue(worksheet, row, column('Duree')));
		const fromLon = parseNumber(getCellValue(worksheet, row, column('Dep_long')));
		const fromLat = parseNumber(getCellValue(worksheet, row, column('Dep_lat')));
		const toLon = parseNumber(getCellValue(worksheet, row, column('Arr_long')));
		const toLat = parseNumber(getCellValue(worksheet, row, column('Arr_lat')));

		const validationError = !mode
			? 'Mode de transport manquant.'
			: isCar && !date
				? 'Date invalide ou manquante.'
				: isCar && !time
					? 'Heure de départ invalide ou manquante.'
					: isCar &&
							(fromLon === null ||
								fromLon < -180 ||
								fromLon > 180 ||
								toLon === null ||
								toLon < -180 ||
								toLon > 180 ||
								fromLat === null ||
								fromLat < -90 ||
								fromLat > 90 ||
								toLat === null ||
								toLat < -90 ||
								toLat > 90)
						? 'Coordonnées invalides ou manquantes.'
						: undefined;

		trips.push({
			sheetRowIndex: row,
			mode,
			isCar,
			date,
			time,
			durationMinutes,
			fromLon,
			fromLat,
			toLon,
			toLat,
			validationError
		});
	}

	if (trips.length === 0) throw new Error('Le classeur ne contient aucun déplacement.');

	return {
		workbook,
		worksheet,
		headerRow,
		firstResultColumn: range.e.c + 1,
		trips
	};
}

export function appendTripWorkbookResults(
	parsed: ParsedTripWorkbook,
	results: WorkbookTripResult[]
): void {
	const { worksheet, headerRow, firstResultColumn } = parsed;
	OUTPUT_HEADERS.forEach((header, index) => {
		worksheet[XLSX.utils.encode_cell({ r: headerRow, c: firstResultColumn + index })] = {
			t: 's',
			v: header
		};
	});

	for (const result of results) {
		const values: (number | string | null)[] = [
			result.alternativeDurationMinutes,
			result.alternativeMode,
			result.durationDifferenceMinutes,
			result.status
		];
		values.forEach((value, index) => {
			const cell: XLSX.CellObject =
				typeof value === 'number' && Number.isFinite(value)
					? { t: 'n', v: value }
					: { t: 's', v: value ?? '' };
			worksheet[
				XLSX.utils.encode_cell({
					r: result.trip.sheetRowIndex,
					c: firstResultColumn + index
				})
			] = cell;
		});
	}

	const currentRange = worksheet['!ref'];
	if (currentRange) {
		const range = XLSX.utils.decode_range(currentRange);
		range.e.c = firstResultColumn + OUTPUT_HEADERS.length - 1;
		worksheet['!ref'] = XLSX.utils.encode_range(range);
	}
}

export function downloadTripWorkbook(
	parsed: ParsedTripWorkbook,
	results: WorkbookTripResult[],
	fileName: string
): void {
	appendTripWorkbookResults(parsed, results);
	XLSX.writeFile(parsed.workbook, fileName, { bookType: 'xlsx', cellStyles: true });
}
