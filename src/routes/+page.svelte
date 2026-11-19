<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { parseGeoJSON, type ParsedGeoJsonTrip, type GeoJsonSegment } from '#lib/utils/geojsonParser';
	import type { Itinerary, OtpPlanResponse } from '#lib/types/otp';
	import polyline from '@mapbox/polyline';

	import { Button } from '#lib/components/ui/button';
	import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '#lib/components/ui/card';
	import { Checkbox } from '#lib/components/ui/checkbox';
	import { Badge } from '#lib/components/ui/badge';
	import { Separator } from '#lib/components/ui/separator';

	interface SegmentRow {
		segment: GeoJsonSegment;
		keptAsIs: boolean;
		itinerary: Itinerary | null;
		error?: string;
		showReal: boolean;
		showAlternative: boolean;
	}

	let parsedTrip = $state<ParsedGeoJsonTrip | null>(null);
	let segmentResults = $state<SegmentRow[]>([]);
	let isLoading = $state<boolean>(false);
	let error = $state<string>('');

	let selectedModes = $state<Record<string, boolean>>({
		BUS_TRAM: true,
		BIKE: true,
		TRAIN: true,
		WALK: true
	});

	const MODE_OPTIONS = [
		{ id: 'BUS_TRAM', label: '🚌 Bus / Tram', otpValue: 'TRANSIT' },
		{ id: 'BIKE', label: '🚲 Vélo', otpValue: 'BICYCLE' },
		{ id: 'TRAIN', label: '🚆 Train', otpValue: 'RAIL' },
		{ id: 'WALK', label: '🚶 Marche', otpValue: 'WALK' }
	];

	let carSegmentsCount = $derived(
		parsedTrip ? parsedTrip.segments.filter((s) => s.isCar).length : 0
	);

	let mapContainer = $state<HTMLElement | null>(null);
	let L: any = null;
	let map: any = null;
	let realLayer: any = null;
	let otpLayer: any = null;

	onMount(async () => {
		L = await import('leaflet');
		await import('leaflet/dist/leaflet.css');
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
		if (!map || !L) return;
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

		const boundsLayers: any[] = [];

		for (const row of segmentResults) {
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

		if (boundsLayers.length > 0) {
			const group = L.featureGroup(boundsLayers);
			map.fitBounds(group.getBounds(), { padding: [30, 30] });
		}
	}

	function handleGeoJsonUpload(event: Event) {
		const input = event.target as HTMLInputElement;
		if (!input.files || input.files.length === 0) return;

		const file = input.files[0];
		error = '';
		segmentResults = [];

		const reader = new FileReader();
		reader.onload = (e) => {
			try {
				const raw = JSON.parse(e.target?.result as string);
				parsedTrip = parseGeoJSON(raw, file.name);
				segmentResults = parsedTrip.segments.map((seg) => ({
					segment: seg,
					keptAsIs: !seg.isCar,
					itinerary: null,
					showReal: true,
					showAlternative: false
				}));

				setTimeout(() => {
					initMapIfNeeded();
					syncMapLayers();
				}, 0);
			} catch (err) {
				error = err instanceof Error ? err.message : 'Fichier GeoJSON invalide.';
				parsedTrip = null;
			}
		};
		reader.readAsText(file);
	}

	async function computeAlternatives() {
		if (!parsedTrip) return;

		const otpModes = MODE_OPTIONS.filter((m) => selectedModes[m.id]).map((m) => m.otpValue);
		if (otpModes.length === 0) {
			error = 'Sélectionne au moins un mode de transport sans voiture.';
			return;
		}

		isLoading = true;
		error = '';

		try {
			const updatedRows: SegmentRow[] = [];

			for (const row of segmentResults) {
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

				const res = await fetch('/api/route', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						fromLat: seg.fromLat,
						fromLon: seg.fromLon,
						toLat: seg.toLat,
						toLon: seg.toLon,
						date: seg.date,
						time: seg.time,
						mode: otpModes.join(',')
					})
				});

				const data: OtpPlanResponse = await res.json();

				if (!res.ok || data.error) {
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
					const shortest = found.length > 0
						? [...found].sort((a, b) => a.duration - b.duration)[0]
						: null;

					updatedRows.push({
						...row,
						keptAsIs: false,
						itinerary: shortest,
						error: !shortest ? 'Aucune alternative trouvée à cet horaire.' : undefined,
						showReal: false,
						showAlternative: Boolean(shortest)
					});
				}
			}

			segmentResults = updatedRows;
			syncMapLayers();
		} catch {
			error = 'Erreur réseau lors de l’appel à OTP.';
		} finally {
			isLoading = false;
		}
	}

	function normalizeDisplayMode(rawMode: string): { label: string; emoji: string } {
		const m = rawMode.toUpperCase();
		if (m === 'WALK') return { label: 'Marche', emoji: '🚶' };
		if (m === 'BICYCLE' || m === 'BIKE') return { label: 'Vélo', emoji: '🚲' };
		if (m === 'BUS' || m === 'TRAM' || m === 'TRANSIT' || m === 'BUS_TRAM') {
			return { label: 'Bus / Tram', emoji: '🚌' };
		}
		if (m === 'RAIL' || m === 'TRAIN') return { label: 'Train', emoji: '🚆' };
		if (m === 'CAR') return { label: 'Voiture', emoji: '🚗' };
		return { label: rawMode, emoji: '📍' };
	}

	function formatDuration(seconds: number): string {
		const totalMin = Math.round(seconds / 60);
		const h = Math.floor(totalMin / 60);
		const m = totalMin % 60;
		return h > 0 ? `${h}h ${m}m` : `${m} min`;
	}

	function formatTimeDiff(otpSeconds: number, realSeconds: number): string {
		const diffMin = Math.round((otpSeconds - realSeconds) / 60);
		if (diffMin === 0) return 'Même durée';
		return diffMin > 0 ? `+${diffMin} min par rapport à la voiture` : `${diffMin} min par rapport à la voiture`;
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
			<div class="flex flex-wrap items-center gap-4">
				<input
					type="file"
					accept=".geojson,.json"
					onchange={handleGeoJsonUpload}
					id="geojsonInput"
					class="hidden"
				/>
				<Button variant="outline" onclick={() => document.getElementById('geojsonInput')?.click()}>
					Importer un fichier GeoJSON
				</Button>

				{#if parsedTrip}
					<span class="text-sm font-medium">
						📄 {parsedTrip.fileName} — {parsedTrip.segments.length} segments ({carSegmentsCount} en voiture à remplacer)
					</span>
				{/if}
			</div>

			<Separator />

			<div class="space-y-3">
				<p class="text-sm font-medium">Modes autorisés pour remplacer la voiture :</p>
				<div class="flex flex-wrap gap-6">
					{#each MODE_OPTIONS as opt}
						<label class="flex items-center gap-2 text-sm cursor-pointer">
							<Checkbox bind:checked={selectedModes[opt.id]} />
							<span>{opt.label}</span>
						</label>
					{/each}
				</div>
			</div>

			<div>
				<Button disabled={!parsedTrip || isLoading} onclick={computeAlternatives}>
					{isLoading ? 'Calcul OTP par segment en cours...' : 'Remplacer les trajets en voiture'}
				</Button>
			</div>

			{#if error}
				<p class="text-sm text-destructive font-medium">{error}</p>
			{/if}
		</CardContent>
	</Card>

	{#if parsedTrip}
		<div class="space-y-4">
			<Card class="bg-muted/40">
				<CardHeader class="pb-3">
					<CardDescription>Journée réelle enregistrée</CardDescription>
					<CardTitle class="text-xl">
						{formatDuration(parsedTrip.totalRealDurationSeconds)} • {(parsedTrip.totalRealDistanceMeters / 1000).toFixed(2)} km
					</CardTitle>
				</CardHeader>
			</Card>

			{#if segmentResults.length > 0}
				<Card>
			<CardHeader class="pb-3 flex flex-row items-center justify-between">
				<div>
					<CardTitle class="text-lg">Segments détectés ({segmentResults.length})</CardTitle>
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
									Trajet de base (Réel)
								</th>
								<th class="py-3 px-4 text-left">
									Alternative sans voiture (Remplacement)
								</th>
							</tr>
						</thead>
						<tbody class="divide-y">
							{#each segmentResults as row, idx}
								{@const realInfo = normalizeDisplayMode(row.segment.mode)}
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
													{realInfo.emoji} {realInfo.label}
												</Badge>
											</label>

											<div class="grid grid-cols-2 gap-x-3 gap-y-1 text-right text-xs text-muted-foreground tabular-nums">
												<span class="col-span-2">
													{row.segment.time}{row.segment.endTime ? ` → ${row.segment.endTime}` : ''}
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
													<span class="text-xs font-medium text-teal-700">
														✓ Conservé ({realInfo.label})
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
														<Badge variant="outline" class="text-xs py-1 px-2">
															{legInfo.emoji} {legInfo.label}
															{#if leg.routeShortName}
																<strong class="ml-1">{leg.routeShortName}</strong>
															{/if}
															<span class="ml-1 opacity-70">{formatDuration(leg.duration)}</span>
														</Badge>
														{#if legIdx < it.legs.length - 1}
															<span class="text-muted-foreground text-xs">→</span>
														{/if}
													{/each}
												</div>

												<div class="text-xs text-muted-foreground">
													Distance : {(it.walkDistance / 1000).toFixed(2)} km
													<span class="mx-1">•</span>
													{it.transfers} correspondance{it.transfers === 1 ? '' : 's'}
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
	{/if}

	{#if parsedTrip}
		<Card>
			<CardHeader class="pb-2">
				<CardTitle class="text-base">Visualisation cartographique</CardTitle>
				<CardDescription>
					Pointillés : trajet réel (rouge = voiture, gris = sans voiture) • Trait plein : journée sans voiture simulée
				</CardDescription>
			</CardHeader>
			<CardContent>
				<div bind:this={mapContainer} class="h-[420px] w-full rounded-md border z-0"></div>
			</CardContent>
		</Card>
	{/if}
</main>