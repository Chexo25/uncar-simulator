import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
	try {
		const body = await request.json();
		const { fromLat, fromLon, toLat, toLon, date, time, mode } = body;
		const coordinates = [fromLat, fromLon, toLat, toLon].map(Number);

		if (coordinates.some((value) => !Number.isFinite(value))) {
			return json({ error: { msg: 'Coordonnées de départ ou d’arrivée invalides.' } }, { status: 400 });
		}

		const [fromLatNumber, fromLonNumber, toLatNumber, toLonNumber] = coordinates;
		const params = new URLSearchParams({
			fromPlace: `${fromLatNumber},${fromLonNumber}`,
			toPlace: `${toLatNumber},${toLonNumber}`,
			mode: mode || 'TRANSIT,WALK',
			numItineraries: '3',
			arriveBy: 'false',
			maxWalkDistance: '3000'
		});

		if (typeof date === 'string') {
			const isoDateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
			if (isoDateMatch) {
				const [, year, month, day] = isoDateMatch;
				params.set('date', `${month}-${day}-${year}`);
			}
		}
		if (typeof time === 'string') {
			params.set('time', time.trim());
		}

		const otpBaseUrl = 'http://127.0.0.1:8080';
		const otpUrl = `${otpBaseUrl}/otp/routers/default/plan?${params.toString()}`;
		const response = await fetch(otpUrl);
		const data = await response.json().catch(() => null);

		if (!response.ok) {
			return json(
				{ error: { msg: `Erreur serveur OTP (${response.status}).`, message: 'OTP_REQUEST_FAILED' } },
				{ status: response.status }
			);
		}

		return json(data);
	} catch (err) {
		console.error('Erreur proxy OTP :', err);
		return json(
			{ error: { msg: 'Impossible de joindre le serveur OTP local sur le port 8080.', message: 'OTP_UNREACHABLE' } },
			{ status: 502 }
		);
	}
};