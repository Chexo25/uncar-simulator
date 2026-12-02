<script lang="ts">
	import { onMount, onDestroy, tick } from 'svelte';
	import { parseGeoJSON, type ParsedGeoJsonTrip, type GeoJsonSegment } from '#lib/utils/geojsonParser';
	import type { Itinerary, OtpPlanResponse } from '#lib/types/otp';
	import polyline from '@mapbox/polyline';

	import { Button } from '#lib/components/ui/button';
	import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '#lib/components/ui/card';
	import { Checkbox } from '#lib/components/ui/checkbox';
	import { Badge } from '#lib/components/ui/badge';
	import { Separator } from '#lib/components/ui/separator';
	import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from '#lib/components/ui/tooltip';
	import type * as Leaflet from 'leaflet';
	import type { WorkbookTripResult } from '#lib/utils/tripWorkbook';
	import BusFrontIcon from '@lucide/svelte/icons/bus-front';
	import BikeIcon from '@lucide/svelte/icons/bike';
	import TrainFrontIcon from '@lucide/svelte/icons/train-front';
	import FootprintsIcon from '@lucide/svelte/icons/footprints';
	import CarFrontIcon from '@lucide/svelte/icons/car-front';
	import MapPinIcon from '@lucide/svelte/icons/map-pin';
	import FileTextIcon from '@lucide/svelte/icons/file-text';
	import CircleCheckIcon from '@lucide/svelte/icons/circle-check';
	import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
	import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
	import ArrowRightIcon from '@lucide/svelte/icons/arrow-right';
	import LoaderCircleIcon from '@lucide/svelte/icons/loader-circle';

	interface SegmentRow {
		segment: GeoJsonSegment;
		keptAsIs: boolean;
		itinerary: Itinerary | null;
		error?: string;
		showReal: boolean;
		showAlternative: boolean;
	}

	interface TripDay {
		id: number;
		trip: ParsedGeoJsonTrip;
		rows: SegmentRow[];
	}

	let tripDays = $state<TripDay[]>([]);
	let pendingTripDayIds = $state<number[]>([]);
	let nextTripDayId = 0;
	let isLoading = $state<boolean>(false);
	let error = $state<string>('');
	let hasPendingTripDayOrder = $derived(
		tripDays.length !== pendingTripDayIds.length ||
			tripDays.some((day, index) => pendingTripDayIds[index] !== day.id)
	);

	let selectedModes = $state<Record<string, boolean>>({
		BUS_TRAM: true,
		BIKE: true,
		TRAIN: true,
		WALK: true
	});
	let minBikeDistanceKm = $state<number | null>(1);
	let maxBikeDistanceKm = $state<number | null>(10);

	const MODE_OPTIONS = [
		{ id: 'BUS_TRAM', label: 'Bus / Tram', icon: 'BUS', otpValue: 'TRANSIT' },
		{ id: 'BIKE', label: 'Vélo', icon: 'BIKE', otpValue: 'BICYCLE' },
		{ id: 'TRAIN', label: 'Train', icon: 'TRAIN', otpValue: 'RAIL' },
		{ id: 'WALK', label: 'Marche', icon: 'WALK', otpValue: 'WALK' }
	];

	let mapContainer = $state<HTMLElement | null>(null);
	let mapDialog = $state<HTMLDialogElement | null>(null);
	let L: typeof Leaflet | null = null;
	let map: Leaflet.Map | null = null;
	let realLayer: Leaflet.LayerGroup | null = null;
	let otpLayer: Leaflet.LayerGroup | null = null;

	onMount(async () => {
		L = await import('leaflet');
		await import('leaflet/dist/leaflet.css');
		if (mapDialog?.open) {
			initMapIfNeeded();
			map?.invalidateSize();
			syncMapLayers();
		}
	});

	onDestroy(() => {
		if (map) map.remove();
	});

	function initMapIfNeeded() {
		if (!L || !mapContainer || map) return;
		map = L.map(mapContainer).setView([47.39, 0.69], 13);
		L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
			attribution: '&copy; OpenStreetMap contributors'
		}).addTo(map);
	}

	function syncMapLayers() {
		if (!map || !L || !mapDialog?.open) return;
		if (realLayer) realLayer.remove();
		if (otpLayer) otpLayer.remove();

		realLayer = L.layerGroup().addTo(map);
		otpLayer = L.layerGroup().addTo(map);

		const modeColors: Record<string, string> = {
			WALK: '#16a34a',
			BICYCLE: '#2563eb',
			BUS: '#ea580c',
			TRAM: '#9333ea',
			RAIL: '#0284c7'
		};

		const boundsLayers: Leaflet.Layer[] = [];

		for (const day of tripDays) {
			for (const row of day.rows) {
				if (row.showReal) {
					const layer = L.geoJSON(row.segment.geometry, {
						style: {
							color: row.segment.isCar ? '#dc2626' : '#64748b',
							weight: 4,
							opacity: 0.75,
							dashArray: '6, 6'
						}
					}).addTo(realLayer);
					boundsLayers.push(layer);
				}

				if (row.showAlternative) {
					if (row.keptAsIs) {
						const layer = L.geoJSON(row.segment.geometry, {
							style: { color: '#0d9488', weight: 5, opacity: 0.9 }
						}).addTo(otpLayer);
						boundsLayers.push(layer);
					} else if (row.itinerary) {
						for (const leg of row.itinerary.legs) {
							if (!leg.legGeometry?.points) continue;
							const coords = polyline.decode(leg.legGeometry.points, 5);
							const color = modeColors[leg.mode.toUpperCase()] || '#2563eb';
							const line = L.polyline(coords, { color, weight: 5, opacity: 0.95 }).addTo(otpLayer);
							boundsLayers.push(line);
						}
					}
				}
			}
		}

		if (boundsLayers.length > 0) {
			const group = L.featureGroup(boundsLayers);
			map.fitBounds(group.getBounds(), { padding: [30, 30] });
		}
	}

	async function openMap() {
		if (!mapDialog || mapDialog.open) return;
		mapDialog.showModal();
		await tick();
		initMapIfNeeded();
		requestAnimationFrame(() => {
			if (!mapDialog?.open) return;
			map?.invalidateSize();
			syncMapLayers();
		});
	}

	function closeMap() {
		mapDialog?.close();
	}

	async function handleGeoJsonUpload(event: Event) {
		const input = event.target as HTMLInputElement;
		const files = Array.from(input.files ?? []);
		input.value = '';
		if (files.length === 0) return;
		error = '';

		const loadedDays: TripDay[] = [];
		const fileErrors: string[] = [];
		for (const file of files) {
			try {
				const parsedTrip = parseGeoJSON(JSON.parse(await file.text()), file.name);
				loadedDays.push({
					id: nextTripDayId++,
					trip: parsedTrip,
					rows: parsedTrip.segments.map((segment) => ({
						segment,
						keptAsIs: !segment.isCar,
						itinerary: null,
						showReal: true,
						showAlternative: false
					}))
				});
			} catch (err) {
				const message = err instanceof Error ? err.message : 'Fichier GeoJSON invalide.';
				fileErrors.push(`${file.name} : ${message}`);
			}
		}

		if (loadedDays.length > 0) {
			tripDays = [...tripDays, ...loadedDays];
			pendingTripDayIds = [...pendingTripDayIds, ...loadedDays.map((day) => day.id)];
			syncMapLayers();
		}
		error = fileErrors.join('\n');
	}

	async function handleWorkbookUpload(event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;

		if (
			selectedModes.BIKE &&
			(minBikeDistanceKm === null ||
				!Number.isFinite(minBikeDistanceKm) ||
				minBikeDistanceKm <= 0 ||
				maxBikeDistanceKm === null ||
				!Number.isFinite(maxBikeDistanceKm) ||
				maxBikeDistanceKm <= 0 ||
				minBikeDistanceKm > maxBikeDistanceKm)
		) {
			error = 'Indique une plage de distance vélo valide avant de lancer le calcul.';
			return;
		}

		isLoading = true;
		error = '';

		try {
			const { downloadTripWorkbook, parseTripWorkbook } = await import('#lib/utils/tripWorkbook');
			const parsed = parseTripWorkbook(await file.arrayBuffer());
			const selectedOtpModes = MODE_OPTIONS.filter((mode) => selectedModes[mode.id]);
			const otpModes = selectedOtpModes.map((mode) => mode.otpValue);
			const maxBikeDistance =
				selectedModes.BIKE && maxBikeDistanceKm !== null ? maxBikeDistanceKm * 1000 : undefined;
			const minBikeDistance =
				selectedModes.BIKE && minBikeDistanceKm !== null ? minBikeDistanceKm * 1000 : undefined;
			const results: WorkbookTripResult[] = [];
			let failedTrips = 0;
			let otpUnavailable = false;

			for (const trip of parsed.trips) {
				if (trip.validationError) {
					results.push({
						trip,
						alternativeDurationMinutes: null,
						alternativeMode: '',
						durationDifferenceMinutes: null,
						status: trip.validationError
					});
					failedTrips++;
					continue;
				}

				if (!trip.isCar) {
					results.push({
						trip,
						alternativeDurationMinutes: trip.durationMinutes,
						alternativeMode: trip.mode,
						durationDifferenceMinutes: trip.durationMinutes === null ? null : 0,
						status: 'Conservé (trajet non voiture)'
					});
					continue;
				}

				const { fromLat, fromLon, toLat, toLon, date, time } = trip;
				if (
					fromLat === null ||
					fromLon === null ||
					toLat === null ||
					toLon === null ||
					date === null ||
					time === null
				) {
					results.push({
						trip,
						alternativeDurationMinutes: null,
						alternativeMode: '',
						durationDifferenceMinutes: null,
						status: 'Données de routage incomplètes.'
					});
					failedTrips++;
					continue;
				}

				if (otpUnavailable) {
					results.push({
						trip,
						alternativeDurationMinutes: null,
						alternativeMode: '',
						durationDifferenceMinutes: null,
						status: 'OTP indisponible — non calculé.'
					});
					failedTrips++;
					continue;
				}

				if (otpModes.length === 0) {
					results.push({
						trip,
						alternativeDurationMinutes: null,
						alternativeMode: '',
						durationDifferenceMinutes: null,
						status: 'Aucun mode de remplacement sélectionné.'
					});
					failedTrips++;
					continue;
				}

				try {
					const { response, data } = await requestOtpRoute(
						fromLat,
						fromLon,
						toLat,
						toLon,
						date,
						time,
						otpModes,
						maxBikeDistance
					);

					if (!response.ok) {
						if (data.error?.message === 'OTP_UNREACHABLE') otpUnavailable = true;
						results.push({
							trip,
							alternativeDurationMinutes: null,
							alternativeMode: '',
							durationDifferenceMinutes: null,
							status: data.error?.msg || data.error?.message || 'Erreur lors du calcul.'
						});
						failedTrips++;
						continue;
					}

					const itineraries = data.plan?.itineraries ?? [];
					let shortest = selectShortestEligibleItinerary(
						itineraries,
						minBikeDistance,
						maxBikeDistance
					);
					let fallbackError: string | undefined;
					let fallbackAttempted = false;
					if (!shortest && selectedModes.BIKE) {
						const nonBikeModes = selectedOtpModes
							.filter((mode) => mode.id !== 'BIKE')
							.map((mode) => mode.otpValue);
						if (nonBikeModes.length > 0) {
							fallbackAttempted = true;
							const fallback = await requestOtpRoute(
								fromLat,
								fromLon,
								toLat,
								toLon,
								date,
								time,
								nonBikeModes
							);
							if (!fallback.response.ok || fallback.data.error) {
								if (fallback.data.error?.message === 'OTP_UNREACHABLE') otpUnavailable = true;
								fallbackError =
									fallback.data.error?.msg ||
									fallback.data.error?.message ||
									'Erreur lors du calcul sans vélo.';
							} else {
								shortest = selectShortestEligibleItinerary(
									fallback.data.plan?.itineraries ?? []
								);
							}
						}
					}

					if (!shortest) {
						results.push({
							trip,
							alternativeDurationMinutes: null,
							alternativeMode: '',
							durationDifferenceMinutes: null,
							status:
								fallbackError ??
								(fallbackAttempted
									? 'Aucun itinéraire trouvé, même sans vélo.'
									: data.error?.msg ||
										data.error?.message ||
										(itineraries.length > 0
											? 'Aucun des itinéraires proposés ne respecte la plage vélo sélectionnée.'
											: 'Aucun itinéraire trouvé à cet horaire.'))
						});
						failedTrips++;
						continue;
					}

					const alternativeDurationMinutes = Math.round(shortest.duration / 60);
					results.push({
						trip,
						alternativeDurationMinutes,
						alternativeMode: shortest.legs
							.map((leg) => normalizeDisplayMode(leg.mode).label)
							.join(' + '),
						durationDifferenceMinutes:
							trip.durationMinutes === null
								? null
								: alternativeDurationMinutes - trip.durationMinutes,
						status: 'Calculé'
					});
				} catch (routeError) {
					otpUnavailable = true;
					results.push({
						trip,
						alternativeDurationMinutes: null,
						alternativeMode: '',
						durationDifferenceMinutes: null,
						status:
							routeError instanceof Error
								? `Erreur réseau : ${routeError.message}`
								: 'Erreur réseau lors du calcul.'
					});
					failedTrips++;
				}
			}

			const outputName = `${file.name.replace(/\.[^.]+$/, '')}_sans_voiture.xlsx`;
			downloadTripWorkbook(parsed, results, outputName);
			if (failedTrips > 0) {
				error = `Export terminé avec ${failedTrips} déplacement(s) non calculé(s) ou à vérifier. Consulte la colonne Statut_simulation.`;
			}
		} catch (err) {
			error =
				err instanceof Error
					? `Impossible de traiter le classeur : ${err.message}`
					: 'Impossible de traiter ce classeur XLSX.';
		} finally {
			isLoading = false;
		}
	}

	function movePendingTripDay(index: number, offset: -1 | 1) {
		const targetIndex = index + offset;
		if (targetIndex < 0 || targetIndex >= pendingTripDayIds.length) return;

		const reorderedIds = [...pendingTripDayIds];
		[reorderedIds[index], reorderedIds[targetIndex]] = [
			reorderedIds[targetIndex],
			reorderedIds[index]
		];
		pendingTripDayIds = reorderedIds;
	}

	function applyPendingTripDayOrder() {
		const daysById = new Map(tripDays.map((day) => [day.id, day]));
		const reorderedDays = pendingTripDayIds.flatMap((id) => {
			const day = daysById.get(id);
			return day ? [day] : [];
		});

		if (reorderedDays.length !== tripDays.length) {
			error = "Impossible d'appliquer l'ordre des journées.";
			return;
		}

		tripDays = reorderedDays;
		syncMapLayers();
	}

	function toggleAllReal(day: TripDay) {
		const checked = !day.rows.every((row) => row.showReal);
		day.rows.forEach((row) => (row.showReal = checked));
		syncMapLayers();
	}

	function toggleAllAlternatives(day: TripDay) {
		const rowsWithAlternatives = day.rows.filter((row) => row.keptAsIs || row.itinerary);
		const checked = !rowsWithAlternatives.every((row) => row.showAlternative);
		rowsWithAlternatives.forEach((row) => (row.showAlternative = checked));
		syncMapLayers();
	}

	async function requestOtpRoute(
		fromLat: number,
		fromLon: number,
		toLat: number,
		toLon: number,
		date: string,
		time: string,
		modes: string[],
		maxBikeDistance?: number
	): Promise<{ response: Response; data: OtpPlanResponse }> {
		const response = await fetch('/api/route', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				fromLat,
				fromLon,
				toLat,
				toLon,
				date,
				time,
				mode: modes.join(','),
				maxBikeDistance
			})
		});
		const data: OtpPlanResponse = await response.json();
		return { response, data };
	}

	function selectShortestEligibleItinerary(
		itineraries: Itinerary[],
		minBikeDistance?: number,
		maxBikeDistance?: number
	): Itinerary | null {
		const eligible = itineraries.filter((itinerary) => {
			const bikeLegs = itinerary.legs.filter((leg) =>
				['BIKE', 'BICYCLE'].includes(leg.mode.toUpperCase())
			);
			if (bikeLegs.length === 0) return true;
			if (minBikeDistance === undefined || maxBikeDistance === undefined) return false;

			const bikeDistance = bikeLegs.reduce((sum, leg) => sum + leg.distance, 0);
			return (
				Number.isFinite(bikeDistance) &&
				bikeDistance >= minBikeDistance &&
				bikeDistance <= maxBikeDistance
			);
		});

		return eligible.length > 0
			? [...eligible].sort((a, b) => a.duration - b.duration)[0]
			: null;
	}

	async function computeAlternatives() {
		if (tripDays.length === 0) return;

		const selectedOtpModes = MODE_OPTIONS.filter((m) => selectedModes[m.id]);
		if (selectedOtpModes.length === 0) {
			error = 'Sélectionne au moins un mode de transport sans voiture.';
			return;
		}
		const bikeDistanceMinKm = minBikeDistanceKm;
		const bikeDistanceLimitKm = maxBikeDistanceKm;
		if (
			selectedModes.BIKE &&
			(bikeDistanceMinKm === null ||
				!Number.isFinite(bikeDistanceMinKm) ||
				bikeDistanceMinKm <= 0 ||
				bikeDistanceLimitKm === null ||
				!Number.isFinite(bikeDistanceLimitKm) ||
				bikeDistanceLimitKm <= 0 ||
				bikeDistanceMinKm > bikeDistanceLimitKm)
		) {
			error = 'Indique une plage de distance vélo valide, avec un minimum supérieur à 0 km et inférieur ou égal au maximum.';
			return;
		}
		const maxBikeDistance =
			selectedModes.BIKE && bikeDistanceLimitKm !== null ? bikeDistanceLimitKm * 1000 : undefined;
		const minBikeDistance =
			selectedModes.BIKE && bikeDistanceMinKm !== null ? bikeDistanceMinKm * 1000 : undefined;

		isLoading = true;
		error = '';

		try {
			const updatedDays: TripDay[] = [];

			for (const day of tripDays) {
				const updatedRows: SegmentRow[] = [];
				for (const row of day.rows) {
					const seg = row.segment;
					if (!seg.isCar) {
						updatedRows.push({
							...row,
							keptAsIs: true,
							itinerary: null,
							showReal: false,
							showAlternative: true
						});
						continue;
					}

					const otpModes = selectedOtpModes.map((mode) => mode.otpValue);

					const { response: res, data } = await requestOtpRoute(
						seg.fromLat,
						seg.fromLon,
						seg.toLat,
						seg.toLon,
						seg.date,
						seg.time,
						otpModes,
						maxBikeDistance
					);

					if (!res.ok) {
						updatedRows.push({
							...row,
							keptAsIs: false,
							itinerary: null,
							error: data.error?.msg || data.error?.message || 'Aucun itinéraire trouvé.',
							showReal: true,
							showAlternative: false
						});
					} else {
						const found = data.plan?.itineraries || [];
						let shortest = selectShortestEligibleItinerary(
							found,
							minBikeDistance,
							maxBikeDistance
						);
						let fallbackError: string | undefined;
						let fallbackAttempted = false;
						if (!shortest && selectedModes.BIKE) {
							const nonBikeModes = selectedOtpModes
								.filter((mode) => mode.id !== 'BIKE')
								.map((mode) => mode.otpValue);
							if (nonBikeModes.length > 0) {
								fallbackAttempted = true;
								const fallback = await requestOtpRoute(
									seg.fromLat,
									seg.fromLon,
									seg.toLat,
									seg.toLon,
									seg.date,
									seg.time,
									nonBikeModes
								);
								if (!fallback.response.ok || fallback.data.error) {
									fallbackError =
										fallback.data.error?.msg ||
										fallback.data.error?.message ||
										'Erreur lors du calcul sans vélo.';
								} else {
									shortest = selectShortestEligibleItinerary(
										fallback.data.plan?.itineraries ?? []
									);
								}
							}
						}

						updatedRows.push({
							...row,
							keptAsIs: false,
							itinerary: shortest,
							error: !shortest
								? fallbackError ??
									(fallbackAttempted
										? 'Aucun itinéraire trouvé, même sans vélo.'
										: data.error?.msg ||
											data.error?.message ||
											(found.length > 0
												? 'Aucun des itinéraires proposés ne respecte la plage vélo sélectionnée.'
												: 'Aucune alternative trouvée à cet horaire.'))
								: undefined,
							showReal: false,
							showAlternative: Boolean(shortest)
						});
					}
				}

				updatedDays.push({ ...day, rows: updatedRows });
			}

			tripDays = updatedDays;
			syncMapLayers();
		} catch {
			error = 'Erreur réseau lors de l’appel à OTP.';
		} finally {
			isLoading = false;
		}
	}

	function normalizeDisplayMode(rawMode: string): { label: string; icon: string } {
		const m = rawMode.toUpperCase();
		if (m === 'WALK') return { label: 'Marche', icon: 'WALK' };
		if (m === 'BICYCLE' || m === 'BIKE') return { label: 'Vélo', icon: 'BIKE' };
		if (m === 'BUS' || m === 'TRAM' || m === 'TRANSIT' || m === 'BUS_TRAM') {
			return { label: 'Bus / Tram', icon: 'BUS' };
		}
		if (m === 'RAIL' || m === 'TRAIN') return { label: 'Train', icon: 'TRAIN' };
		if (m === 'CAR') return { label: 'Voiture', icon: 'CAR' };
		return { label: rawMode, icon: 'UNKNOWN' };
	}

	function modeIconComponent(icon: string) {
		if (icon === 'WALK') return FootprintsIcon;
		if (icon === 'BIKE') return BikeIcon;
		if (icon === 'BUS') return BusFrontIcon;
		if (icon === 'TRAIN') return TrainFrontIcon;
		if (icon === 'CAR') return CarFrontIcon;
		return MapPinIcon;
	}

	function formatDuration(seconds: number): string {
		const totalMin = Math.round(seconds / 60);
		const h = Math.floor(totalMin / 60);
		const m = totalMin % 60;
		return h > 0 ? `${h}h ${m}m` : `${m} min`;
	}

	function formatTripDate(date: string | null): string {
		if (!date) return 'Date non indiquée';
		const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
		return match ? `${match[3]}/${match[2]}/${match[1]}` : date;
	}

	function formatTimeDiff(otpSeconds: number, realSeconds: number): string {
		const diffMin = Math.round((otpSeconds - realSeconds) / 60);
		if (diffMin === 0) return 'Même durée';
		return diffMin > 0 ? `+${diffMin} min par rapport à la voiture` : `${diffMin} min par rapport à la voiture`;
	}

	function timeToMinutes(time: string): number {
		const match = /^(\d{1,2}):(\d{2})/.exec(time || '');
		return match ? Number(match[1]) * 60 + Number(match[2]) : 0;
	}

	function modeColor(mode: string): string {
		const m = mode.toUpperCase();
		if (m === 'CAR') return '#dc2626';
		if (m === 'WALK') return '#16a34a';
		if (m === 'BICYCLE' || m === 'BIKE') return '#2563eb';
		if (m === 'BUS' || m === 'TRAM' || m === 'TRANSIT' || m === 'BUS_TRAM') return '#ea580c';
		if (m === 'RAIL' || m === 'TRAIN') return '#0284c7';
		return '#64748b';
	}

	interface TimelineBlock {
		label: string;
		mode: string;
		start: number;
		duration: number;
		color: string;
	}

	function buildTimeline(rows: SegmentRow[], rail: 'real' | 'alternative'): TimelineBlock[] {
		const blocks: TimelineBlock[] = [];
		let previousAlternativeEnd = 0;

		for (let index = 0; index < rows.length; index++) {
			const row = rows[index];
			if (rail === 'real') {
				const start = timeToMinutes(row.segment.time);
				blocks.push({
					label: normalizeDisplayMode(row.segment.mode).label,
					mode: row.segment.mode,
					start,
					duration: Math.max(1, Math.round(row.segment.durationSeconds / 60)),
					color: modeColor(row.segment.mode)
				});
				continue;
			}

			const realStart = timeToMinutes(row.segment.time);
			let alternativeStart: number;
			if (index === 0) {
				alternativeStart = realStart;
			} else {
				const previousRow = rows[index - 1].segment;
				const previousRealStart = timeToMinutes(previousRow.time);
				const previousRealEnd = timeToMinutes(previousRow.endTime);
				const resolvedPreviousRealEnd = previousRow.endTime
					? (previousRealEnd >= previousRealStart ? previousRealEnd : previousRealEnd + 1440)
					: previousRealStart + Math.round(previousRow.durationSeconds / 60);
				let fixedGap = realStart - resolvedPreviousRealEnd;
				if (fixedGap < 0) fixedGap += 1440;
				alternativeStart = previousAlternativeEnd + fixedGap;
			}

			if (row.keptAsIs) {
				const duration = Math.max(1, Math.round(row.segment.durationSeconds / 60));
				blocks.push({
					label: normalizeDisplayMode(row.segment.mode).label,
					mode: row.segment.mode,
					start: alternativeStart,
					duration,
					color: modeColor(row.segment.mode)
				});
				previousAlternativeEnd = alternativeStart + duration;
			} else if (row.itinerary) {
				let legStart = alternativeStart;
				for (const leg of row.itinerary.legs) {
					const duration = Math.max(1, Math.round(leg.duration / 60));
					blocks.push({
						label: normalizeDisplayMode(leg.mode).label,
						mode: leg.mode,
						start: legStart,
						duration,
						color: modeColor(leg.mode)
					});
					legStart += duration;
				}
				previousAlternativeEnd = legStart;
			} else {
				const fallbackDuration = Math.max(1, Math.round(row.segment.durationSeconds / 60));
				previousAlternativeEnd = alternativeStart + fallbackDuration;
			}
		}
		return blocks;
	}

	function totalAlternativeDuration(rows: SegmentRow[]): number {
		return rows.reduce((sum, row) =>
			sum + (row.keptAsIs
				? row.segment.durationSeconds
				: row.itinerary?.duration ?? row.segment.durationSeconds), 0);
	}

	interface BudgetPart {
		label: string;
		seconds: number;
		color: string;
	}

	function budgetParts(rows: SegmentRow[], rail: 'real' | 'alternative'): BudgetPart[] {
		const totals = new Map<string, number>();
		for (const row of rows) {
			if (rail === 'real') {
				const mode = row.segment.mode.toUpperCase();
				totals.set(mode, (totals.get(mode) ?? 0) + row.segment.durationSeconds);
			} else if (row.keptAsIs) {
				const mode = row.segment.mode.toUpperCase();
				totals.set(mode, (totals.get(mode) ?? 0) + row.segment.durationSeconds);
			} else if (row.itinerary) {
				for (const leg of row.itinerary.legs) {
					const mode = leg.mode.toUpperCase();
					totals.set(mode, (totals.get(mode) ?? 0) + leg.duration);
				}
			}
		}
		return [...totals.entries()].map(([mode, seconds]) => ({
			label: normalizeDisplayMode(mode).label,
			seconds,
			color: modeColor(mode)
		}));
	}

	function usedModes(rows: SegmentRow[]): { label: string; icon: string; color: string }[] {
		const modes = new Map<string, { label: string; icon: string; color: string }>();
		for (const row of rows) {
			const realMode = normalizeDisplayMode(row.segment.mode);
			modes.set(realMode.icon, {
				label: realMode.label,
				icon: realMode.icon,
				color: modeColor(row.segment.mode)
			});
			if (row.keptAsIs) continue;
			for (const leg of row.itinerary?.legs ?? []) {
				const mode = normalizeDisplayMode(leg.mode);
				modes.set(mode.icon, {
					label: mode.label,
					icon: mode.icon,
					color: modeColor(leg.mode)
				});
			}
		}
		return [...modes.values()];
	}
</script>

<main class="max-w-7xl mx-auto p-6 space-y-6">
	<div class="text-center py-2">
		<h1 class="text-3xl font-bold tracking-tight">Uncar — Simulateur sans voiture</h1>
		<p class="text-sm text-muted-foreground mt-1">
			Remplacement des trajets en voiture par des alternatives sans voiture segment par segment
		</p>
	</div>

	<Card>
		<CardHeader>
			<CardTitle>Paramètres de simulation</CardTitle>
			<CardDescription>
				Les trajets déjà effectués sans voiture sont conservés ; seuls les segments en voiture sont recalculés via OTP
			</CardDescription>
		</CardHeader>
		<CardContent class="space-y-6">
			<div class="space-y-4">
				<div class="flex flex-wrap items-center gap-4">
					<input
						type="file"
						accept=".geojson,.json"
						onchange={handleGeoJsonUpload}
						id="geojsonInput"
						multiple
						disabled={isLoading}
						class="hidden"
					/>
					<Button
						variant="outline"
						disabled={isLoading}
						onclick={() => document.getElementById('geojsonInput')?.click()}
					>
						Importer un ou plusieurs GeoJSON
					</Button>
					<input
						type="file"
						accept=".xlsx"
						onchange={handleWorkbookUpload}
						id="workbookInput"
						disabled={isLoading}
						class="hidden"
					/>
					<Button
						variant="outline"
						disabled={isLoading}
						onclick={() => document.getElementById('workbookInput')?.click()}
					>
						{#if isLoading}
							<LoaderCircleIcon size={16} class="animate-spin" />
							Import et recalcul en cours...
						{:else}
							Importer, recalculer et exporter un XLSX
						{/if}
					</Button>
					{#if tripDays.length > 0}
						<Button
							variant="outline"
							disabled={isLoading}
							onclick={() => document.getElementById('geojsonInput')?.click()}
						>
							Ajouter d'autres fichiers
						</Button>
					{/if}
				</div>

				{#if tripDays.length > 0}
					<div class="space-y-2">
						<p class="text-sm font-medium">Ordre des journées (appliqué après validation) :</p>
						{#each pendingTripDayIds as id, dayIndex (id)}
							{@const day = tripDays.find((tripDay) => tripDay.id === id)}
							{#if day}
								<div class="flex items-center justify-between gap-3 rounded-md border p-3">
									<span class="inline-flex min-w-0 items-center gap-2 text-sm">
										<FileTextIcon size={16} strokeWidth={1.8} />
										<span class="truncate">
											Jour {dayIndex + 1} · {formatTripDate(day.trip.sourceDate)} · {day.trip.fileName}
										</span>
									</span>
									<div class="flex shrink-0 gap-2">
										<Button
											variant="outline"
											disabled={isLoading || dayIndex === 0}
											aria-label={`Déplacer le jour ${dayIndex + 1} vers le haut`}
											onclick={() => movePendingTripDay(dayIndex, -1)}
										>
											<ArrowUpIcon size={16} strokeWidth={1.8} />
										</Button>
										<Button
											variant="outline"
											disabled={isLoading || dayIndex === pendingTripDayIds.length - 1}
											aria-label={`Déplacer le jour ${dayIndex + 1} vers le bas`}
											onclick={() => movePendingTripDay(dayIndex, 1)}
										>
											<ArrowDownIcon size={16} strokeWidth={1.8} />
										</Button>
									</div>
								</div>
							{/if}
						{/each}
						<Button
							disabled={!hasPendingTripDayOrder || isLoading}
							onclick={applyPendingTripDayOrder}
						>
							Valider l'ordre
						</Button>
					</div>
				{/if}
			</div>

			<Separator />

			<div class="space-y-3">
				<p class="text-sm font-medium">Modes autorisés pour remplacer la voiture :</p>
				<div class="flex flex-wrap items-start gap-6">
					{#each MODE_OPTIONS.filter((opt) => opt.id !== 'BIKE') as opt}
						{@const OptionIcon = modeIconComponent(opt.icon)}
						<label class="flex items-center gap-2 text-sm cursor-pointer">
							<Checkbox bind:checked={selectedModes[opt.id]} />
							<OptionIcon size={16} strokeWidth={1.8} />
							<span>{opt.label}</span>
						</label>
					{/each}
					<div class="space-y-2">
						<label class="flex items-center gap-2 text-sm cursor-pointer">
							<Checkbox bind:checked={selectedModes.BIKE} />
							<BikeIcon size={16} strokeWidth={1.8} />
							<span>Vélo</span>
						</label>
						{#if selectedModes.BIKE}
							<div class="ml-6 flex items-center gap-2 text-xs text-muted-foreground">
								<label class="flex items-center gap-1">
									Entre
									<input
										type="number"
										min="0.1"
										step="0.5"
										bind:value={minBikeDistanceKm}
										class="w-16 rounded-md border bg-background px-2 py-1 text-sm text-foreground"
									/>
								</label>
								<label class="flex items-center gap-1">
									et
									<input
										type="number"
										min="0.1"
										step="0.5"
										bind:value={maxBikeDistanceKm}
										class="w-16 rounded-md border bg-background px-2 py-1 text-sm text-foreground"
									/>
									km
								</label>
							</div>
						{/if}
					</div>
				</div>
			</div>

			<div>
				<Button disabled={tripDays.length === 0 || isLoading} onclick={computeAlternatives}>
					{#if isLoading}
						<LoaderCircleIcon size={16} class="animate-spin" />
						Calcul OTP par segment en cours...
					{:else}
						Remplacer les trajets en voiture
					{/if}
				</Button>
			</div>

			{#if error}
				<p class="whitespace-pre-line text-sm text-destructive font-medium">{error}</p>
			{/if}
		</CardContent>
	</Card>

	{#each tripDays as day, dayIndex (day.id)}
		{@const allChecked = day.rows.every((row) => row.showReal)}
		{@const someChecked = day.rows.some((row) => row.showReal)}
		{@const rowsWithAlternatives = day.rows.filter((row) => row.keptAsIs || row.itinerary)}
		{@const allAlternativesChecked =
			rowsWithAlternatives.length > 0 && rowsWithAlternatives.every((row) => row.showAlternative)}
		{@const someAlternativesChecked =
			rowsWithAlternatives.some((row) => row.showAlternative)}
		<div class="space-y-4">
			<Card class="bg-muted/40">
				<CardHeader class="pb-3">
					<CardDescription>Jour {dayIndex + 1} · {formatTripDate(day.trip.sourceDate)}</CardDescription>
					<CardTitle class="text-base">{day.trip.fileName}</CardTitle>
					<CardTitle class="text-xl">
						{formatDuration(day.trip.totalRealDurationSeconds)} • {(day.trip.totalRealDistanceMeters / 1000).toFixed(2)} km
					</CardTitle>
				</CardHeader>
			</Card>

			<Card>
				<CardHeader class="pb-3">
					<CardTitle class="text-lg">Budget-temps des déplacements — {formatTripDate(day.trip.sourceDate)}</CardTitle>
					<CardDescription>Temps cumulé passé en transport, sans compter les temps d'arrêt</CardDescription>
				</CardHeader>
				<CardContent class="space-y-4">
					{@const realBudget = budgetParts(day.rows, 'real')}
					{@const alternativeBudget = budgetParts(day.rows, 'alternative')}
					{@const alternativeDuration = totalAlternativeDuration(day.rows)}
					{@const durationDiff = alternativeDuration - day.trip.totalRealDurationSeconds}
					{@const budgetMax = Math.max(day.trip.totalRealDurationSeconds, alternativeDuration, 1)}
					<div class="grid gap-3 sm:grid-cols-1">
						<div class="rounded-md border p-3">
							<p class="text-xs text-muted-foreground">Temps supplémentaire total</p>
							<p class={`mt-1 text-lg font-bold ${durationDiff > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
								{durationDiff > 0 ? '+' : ''}{Math.round(durationDiff / 60)} min
							</p>
						</div>
					</div>

					<div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
						<span class="font-medium text-muted-foreground">Légende :</span>
						{#each usedModes(day.rows) as mode}
							{@const LegendIcon = modeIconComponent(mode.icon)}
							<span class="flex items-center gap-1.5">
								<span class="h-3 w-3 rounded-sm" style={`background:${mode.color}`}></span>
								<LegendIcon size={14} strokeWidth={1.8} />
								<span>{mode.label}</span>
							</span>
						{/each}
					</div>

					<div class="space-y-3">
						<div>
							<div class="mb-1 flex items-center justify-between text-xs">
								<span class="font-medium">Réel</span>
								<span class="font-bold">{formatDuration(day.trip.totalRealDurationSeconds)}</span>
							</div>
							<div class="h-9 rounded-md border bg-muted/40">
								<div
									class="flex h-full overflow-hidden rounded-md"
									style={`width:${day.trip.totalRealDurationSeconds / budgetMax * 100}%`}
								>
									{#each realBudget as part}
										<div
											class="flex items-center justify-center text-[11px] font-semibold text-white"
											style={`width:${day.trip.totalRealDurationSeconds ? part.seconds / day.trip.totalRealDurationSeconds * 100 : 0}%;background:${part.color}`}
											title={`${part.label} : ${formatDuration(part.seconds)}`}
										>
											{part.seconds / day.trip.totalRealDurationSeconds >= 0.12 ? formatDuration(part.seconds) : ''}
										</div>
									{/each}
								</div>
							</div>
						</div>
						<div>
							<div class="mb-1 flex items-center justify-between text-xs">
								<span class="font-medium">Sans voiture</span>
								<span class="font-bold">{formatDuration(alternativeDuration)}</span>
							</div>
							<div class="h-9 rounded-md border bg-muted/40">
								<div
									class="flex h-full overflow-hidden rounded-md"
									style={`width:${alternativeDuration / budgetMax * 100}%`}
								>
									{#each alternativeBudget as part}
										<div
											class="flex items-center justify-center text-[11px] font-semibold text-white"
											style={`width:${alternativeDuration ? part.seconds / alternativeDuration * 100 : 0}%;background:${part.color}`}
											title={`${part.label} : ${formatDuration(part.seconds)}`}
										>
											{alternativeDuration && part.seconds / alternativeDuration >= 0.12 ? formatDuration(part.seconds) : ''}
										</div>
									{/each}
								</div>
							</div>
						</div>
					</div>
				</CardContent>
			</Card>

			{#if day.rows.length > 0}
				<Card>
					<CardHeader class="pb-3">
						<CardTitle class="text-lg">Frise chronologique — {formatTripDate(day.trip.sourceDate)}</CardTitle>
						<CardDescription>
							Journée réelle et journée recalculée sur le même axe horaire. Les temps d'activité entre deux trajets sont conservés.
						</CardDescription>
					</CardHeader>
					<TooltipProvider delayDuration={250}>
					<CardContent class="space-y-5">
						<div class="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border px-3 py-2 text-xs">
							<span class="font-medium text-muted-foreground">Légende :</span>
							{#each usedModes(day.rows) as mode}
								{@const FriseLegendIcon = modeIconComponent(mode.icon)}
								<span class="flex items-center gap-1.5">
									<span class="h-3 w-3 rounded-sm" style={`background:${mode.color}`}></span>
									<FriseLegendIcon size={14} strokeWidth={1.8} />
									<span>{mode.label}</span>
								</span>
							{/each}
						</div>
						<div class="relative mb-1 h-5">
							{#each [0, 360, 720, 1080, 1440] as minute}
								<span
									class="absolute -translate-x-1/2 text-[10px] text-muted-foreground"
									style={`left:${minute / 1440 * 100}%`}
								>
									{String(Math.floor(minute / 60)).padStart(2, '0')}h
								</span>
							{/each}
						</div>

						{#each ['real', 'alternative'] as rail}
							{@const blocks = buildTimeline(day.rows, rail as 'real' | 'alternative')}
							<div>
								<div class="mb-1 text-xs font-medium">
									{rail === 'real' ? 'Journée réelle' : 'Journée sans voiture'}
								</div>
								<div class="relative h-12 overflow-hidden rounded-md border bg-muted/40">
									{#each [6, 12, 18] as hour}
										<div class="absolute top-0 h-full border-l border-border/70" style={`left:${hour / 24 * 100}%`}></div>
									{/each}
									{#each blocks as block}
										<Tooltip>
											<TooltipTrigger>
												{#snippet child({ props })}
													<button
														type="button"
														{...props}
														class="absolute top-1 h-10 overflow-hidden rounded px-1 text-[10px] font-semibold text-white hover:z-10"
														style={`left:${block.start / 1440 * 100}%;width:${Math.max(block.duration / 1440 * 100, 0.8)}%;background:${block.color}`}
													>
														{block.duration >= 20 ? block.label : ''}
													</button>
												{/snippet}
											</TooltipTrigger>
											<TooltipContent side="top" sideOffset={6}>
												{block.label} · {formatDuration(block.duration * 60)}
											</TooltipContent>
										</Tooltip>
									{/each}
								</div>
							</div>
						{/each}
					</CardContent>
					</TooltipProvider>
				</Card>
			{/if}

			{#if day.rows.length > 0}
				<Card>
			<CardHeader class="pb-3 flex flex-row items-center justify-between">
				<div>
					<CardTitle class="text-lg">Segments détectés — {formatTripDate(day.trip.sourceDate)} ({day.rows.length})</CardTitle>
					<CardDescription>
						Coche les segments à gauche (réels) ou à droite (remplacements) pour les afficher sur la carte
					</CardDescription>
				</div>
			</CardHeader>

			<CardContent class="p-0">
				<div>
					<table class="w-full table-fixed text-sm border-collapse">
						<colgroup>
							<col class="w-16" />
							<col class="w-[42%]" />
							<col class="w-auto" />
						</colgroup>
						<thead>
							<tr class="border-y bg-muted/50 text-muted-foreground text-xs uppercase">
								<th class="py-3 px-4 text-left w-16">#</th>
								<th class="py-3 px-4 text-left border-r">
									<div class="flex items-center gap-2">
										<Checkbox
											checked={allChecked}
											indeterminate={someChecked && !allChecked}
											onCheckedChange={() => toggleAllReal(day)}
										/>
										Trajet de base (Réel)
									</div>
								</th>
								<th class="py-3 px-4 text-left">
									<div class="flex items-center gap-2">
										<Checkbox
											checked={allAlternativesChecked}
											indeterminate={someAlternativesChecked && !allAlternativesChecked}
											disabled={rowsWithAlternatives.length === 0}
											onCheckedChange={() => toggleAllAlternatives(day)}
										/>
										Alternative sans voiture (Remplacement)
									</div>
								</th>
							</tr>
						</thead>
						<tbody class="divide-y">
							{#each day.rows as row, idx}
								{@const realInfo = normalizeDisplayMode(row.segment.mode)}
								{@const RealModeIcon = modeIconComponent(realInfo.icon)}
								<tr class="hover:bg-muted/20 transition-colors">
									<td class="py-3.5 px-4 font-semibold text-muted-foreground align-middle">
										#{idx + 1}
									</td>

									<td class="py-3.5 px-4 border-r align-middle">
										<div class="flex items-start justify-between gap-3">
											<label class="flex items-center gap-3 cursor-pointer">
												<Checkbox
													bind:checked={row.showReal}
													onCheckedChange={syncMapLayers}
												/>
												<Badge variant={row.segment.isCar ? 'destructive' : 'secondary'}>
													<RealModeIcon size={14} strokeWidth={1.8} />
													{realInfo.label}
												</Badge>
											</label>

											<div class="grid grid-cols-2 gap-x-3 gap-y-1 text-right text-xs text-muted-foreground tabular-nums">
												<span class="col-span-2">
													<span class="inline-flex items-center justify-end gap-1">
														{row.segment.time}
														{#if row.segment.endTime}
															<ArrowRightIcon size={12} strokeWidth={1.8} />
															{row.segment.endTime}
														{/if}
													</span>
												</span>
												<span>{(row.segment.distanceMeters / 1000).toFixed(2)} km</span>
												<span class="font-medium text-foreground">
													{formatDuration(row.segment.durationSeconds)}
												</span>
											</div>
										</div>
									</td>

									<td class="py-3.5 px-4 align-middle">
										{#if row.keptAsIs}
											<div class="flex items-center justify-between gap-4">
												<label class="flex items-center gap-3 cursor-pointer">
													<Checkbox
														bind:checked={row.showAlternative}
														onCheckedChange={syncMapLayers}
													/>
													<span class="inline-flex items-center gap-1 text-xs font-medium text-teal-700">
														<CircleCheckIcon size={14} strokeWidth={1.8} />
														Conservé ({realInfo.label})
													</span>
												</label>
												<span class="text-xs font-medium tabular-nums">
													{formatDuration(row.segment.durationSeconds)}
												</span>
											</div>
										{:else if row.error}
											<span class="text-xs text-destructive">{row.error}</span>
										{:else if row.itinerary}
											{@const it = row.itinerary}
											<div class="space-y-2.5">
												<div class="flex items-center justify-between gap-3">
													<label class="flex items-center gap-3 cursor-pointer">
														<Checkbox
															bind:checked={row.showAlternative}
															onCheckedChange={syncMapLayers}
														/>
														<span class="font-bold text-primary">
															{formatDuration(it.duration)}
														</span>
													</label>
													<Badge variant="secondary" class="text-xs whitespace-nowrap">
														{formatTimeDiff(it.duration, row.segment.durationSeconds)}
													</Badge>
												</div>

												<div class="flex flex-wrap items-center gap-1.5">
													{#each it.legs as leg, legIdx}
														{@const legInfo = normalizeDisplayMode(leg.mode)}
														{@const LegIcon = modeIconComponent(legInfo.icon)}
														<Badge variant="outline" class="text-xs py-1 px-2">
															<LegIcon size={14} strokeWidth={1.8} />
															{legInfo.label}
															{#if leg.routeShortName}
																<strong class="ml-1">{leg.routeShortName}</strong>
															{/if}
															<span class="ml-1 opacity-70">{formatDuration(leg.duration)}</span>
														</Badge>
														{#if legIdx < it.legs.length - 1}
															<ArrowRightIcon size={12} strokeWidth={1.8} class="text-muted-foreground" />
														{/if}
													{/each}
												</div>

												<div class="text-xs text-muted-foreground">
													Distance : {(it.walkDistance / 1000).toFixed(2)} km
												</div>
											</div>
										{:else}
											<span class="text-xs text-muted-foreground italic">
												En attente de simulation...
											</span>
										{/if}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</CardContent>
				</Card>
			{/if}
		</div>
	{/each}

	{#if tripDays.length > 0}
		<Button
			class="fixed bottom-6 right-6 z-40 shadow-lg"
			aria-haspopup="dialog"
			onclick={openMap}
		>
			<MapPinIcon size={16} strokeWidth={1.8} />
			Carte
		</Button>

		<dialog
			bind:this={mapDialog}
			aria-label="Carte des trajets"
			class="m-auto max-h-[90vh] w-[min(96vw,1200px)] max-w-none overflow-hidden rounded-xl border-0 bg-transparent p-0 backdrop:bg-black/50"
		>
			<Card class="border-0 shadow-xl">
				<CardHeader class="flex flex-row items-start justify-between gap-4">
					<div>
						<CardTitle class="text-base">Carte des trajets</CardTitle>
						<CardDescription>
							Pointillés : trajets réels • Traits pleins : trajets simulés sans voiture
						</CardDescription>
					</div>
					<Button
						variant="outline"
						aria-label="Fermer la carte"
						onclick={closeMap}
					>
						Fermer
					</Button>
				</CardHeader>
				<CardContent>
					<div
						bind:this={mapContainer}
						class="z-0 h-[70vh] min-h-[320px] max-h-[720px] w-full rounded-md border"
					></div>
				</CardContent>
			</Card>
		</dialog>
	{/if}
</main>