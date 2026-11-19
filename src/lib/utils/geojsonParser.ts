export interface GeoJsonSegment {
	index: number;
	id: number | string;
	mode: string;
	isCar: boolean;
	fromLat: number;
	fromLon: number;
	toLat: number;
	toLon: number;
	date: string;
	time: string;
	endTime: string;
	originalStartTime: string;
	distanceMeters: number;
	durationSeconds: number;
	geometry: any;
}

export interface ParsedGeoJsonTrip {
	fileName: string;
	segments: GeoJsonSegment[];
	totalRealDurationSeconds: number;
	totalRealDistanceMeters: number;
	realModes: string[];
	rawGeoJson: any;
}

function projectDateToCurrentWeek(startIso?: string): { date: string; time: string } {
	const isoMatch = typeof startIso === 'string'
		? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(startIso)
		: null;

	const originalDate = isoMatch
		? new Date(Date.UTC(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3])))
		: new Date();

	const now = new Date();
	const referenceUtc = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
	const dayDiff = originalDate.getUTCDay() - referenceUtc.getUTCDay();

	const projected = new Date(referenceUtc);
	projected.setUTCDate(projected.getUTCDate() + dayDiff);

	const date = [
		projected.getUTCFullYear(),
		String(projected.getUTCMonth() + 1).padStart(2, '0'),
		String(projected.getUTCDate()).padStart(2, '0')
	].join('-');

	const time = isoMatch ? `${isoMatch[4]}:${isoMatch[5]}` : '12:00';
	return { date, time };
}

export function parseGeoJSON(geojson: any, fallbackFileName = 'trajet.geojson'): ParsedGeoJsonTrip {
	const features = geojson?.features;
	if (!Array.isArray(features) || features.length === 0) {
		throw new Error('Le fichier GeoJSON ne contient aucun segment valide.');
	}

	const segments: GeoJsonSegment[] = features.map((f: any, idx: number) => {
		const coords = f?.geometry?.coordinates;
		if (!Array.isArray(coords) || coords.length < 2) {
			throw new Error(`Le segment #${idx + 1} ne contient pas assez de coordonnées.`);
		}

		const [fromLon, fromLat] = coords[0];
		const [toLon, toLat] = coords[coords.length - 1];
		const rawMode = String(f?.properties?.mode || 'inconnu');
		const { date, time } = projectDateToCurrentWeek(f?.properties?.startTime);
		const endTime = f?.properties?.endTime
			? projectDateToCurrentWeek(f.properties.endTime).time
			: '';

		return {
			index: idx,
			id: f?.properties?.id ?? idx + 1,
			mode: rawMode,
			isCar: rawMode.toLowerCase() === 'car',
			fromLat,
			fromLon,
			toLat,
			toLon,
			date,
			time,
			endTime,
			originalStartTime: String(f?.properties?.startTime || ''),
			distanceMeters: Number(f?.properties?.distanceMeters || 0),
			durationSeconds: Number(f?.properties?.durationSeconds || 0),
			geometry: f.geometry
		};
	});

	const totalRealDistanceMeters = segments.reduce((sum, s) => sum + s.distanceMeters, 0);
	const totalRealDurationSeconds = segments.reduce((sum, s) => sum + s.durationSeconds, 0);
	const realModes = [...new Set(segments.map((s) => s.mode))];

	return {
		fileName: geojson.properties?.fileName || fallbackFileName,
		segments,
		totalRealDurationSeconds,
		totalRealDistanceMeters,
		realModes,
		rawGeoJson: geojson
	};
}