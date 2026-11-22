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
	import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from '#lib/components/ui/tooltip';
	import BusFrontIcon from '@lucide/svelte/icons/bus-front';
	import BikeIcon from '@lucide/svelte/icons/bike';
	import TrainFrontIcon from '@lucide/svelte/icons/train-front';
	import FootprintsIcon from '@lucide/svelte/icons/footprints';
	import CarFrontIcon from '@lucide/svelte/icons/car-front';
	import MapPinIcon from '@lucide/svelte/icons/map-pin';
	import FileTextIcon from '@lucide/svelte/icons/file-text';
	import CircleCheckIcon from '@lucide/svelte/icons/circle-check';
	import ArrowRightIcon from '@lucide/svelte/icons/arrow-right';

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
		{ id: 'BUS_TRAM', label: 'Bus / Tram', icon: 'BUS', otpValue: 'TRANSIT' },
		{ id: 'BIKE', label: 'Vélo', icon: 'BIKE', otpValue: 'BICYCLE' },
		{ id: 'TRAIN', label: 'Train', icon: 'TRAIN', otpValue: 'RAIL' },
		{ id: 'WALK', label: 'Marche', icon: 'WALK', otpValue: 'WALK' }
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
		index: number;
		label: string;
		mode: string;
		start: number;
		duration: number;
		color: string;
	}

	function buildTimeline(rail: 'real' | 'alternative'): TimelineBlock[] {
		const blocks: TimelineBlock[] = [];
		let previousAlternativeEnd = 0;

		for (let index = 0; index < segmentResults.length; index++) {
			const row = segmentResults[index];
			if (rail === 'real') {
				const start = timeToMinutes(row.segment.time);
				blocks.push({
					index,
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
				const previousRow = segmentResults[index - 1].segment;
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
					index,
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
						index,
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

	function totalAlternativeDuration(): number {
		return segmentResults.reduce((sum, row) =>
			sum + (row.keptAsIs
				? row.segment.durationSeconds
				: row.itinerary?.duration ?? row.segment.durationSeconds), 0);
	}

	interface BudgetPart {
		label: string;
		mode: string;
		seconds: number;
		color: string;
	}

	function budgetParts(rail: 'real' | 'alternative'): BudgetPart[] {
		const totals = new Map<string, number>();
		for (const row of segmentResults) {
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
			mode,
			seconds,
			color: modeColor(mode)
		}));
	}

	function usedModes(): { label: string; icon: string; color: string }[] {
		const modes = new Map<string, { label: string; icon: string; color: string }>();
		for (const row of segmentResults) {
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
						<span class="inline-flex items-center gap-1.5">
							<FileTextIcon size={16} strokeWidth={1.8} />
							{parsedTrip.fileName} — {parsedTrip.segments.length} segments ({carSegmentsCount} en voiture à remplacer)
						</span>
					</span>
				{/if}
			</div>

			<Separator />

			<div class="space-y-3">
				<p class="text-sm font-medium">Modes autorisés pour remplacer la voiture :</p>
				<div class="flex flex-wrap gap-6">
					{#each MODE_OPTIONS as opt}
						{@const OptionIcon = modeIconComponent(opt.icon)}
						<label class="flex items-center gap-2 text-sm cursor-pointer">
							<Checkbox bind:checked={selectedModes[opt.id]} />
							<OptionIcon size={16} strokeWidth={1.8} />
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

			<Card>
				<CardHeader class="pb-3">
					<CardTitle class="text-lg">Budget-temps des déplacements</CardTitle>
					<CardDescription>Temps cumulé passé en transport, sans compter les temps d'arrêt</CardDescription>
				</CardHeader>
				<CardContent class="space-y-4">
					{@const realBudget = budgetParts('real')}
					{@const alternativeBudget = budgetParts('alternative')}
					{@const alternativeDuration = totalAlternativeDuration()}
					{@const durationDiff = alternativeDuration - parsedTrip.totalRealDurationSeconds}
					{@const budgetMax = Math.max(parsedTrip.totalRealDurationSeconds, alternativeDuration, 1)}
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
						{#each usedModes() as mode}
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
								<span class="font-bold">{formatDuration(parsedTrip.totalRealDurationSeconds)}</span>
							</div>
							<div class="h-9 rounded-md border bg-muted/40">
								<div
									class="flex h-full overflow-hidden rounded-md"
									style={`width:${parsedTrip.totalRealDurationSeconds / budgetMax * 100}%`}
								>
									{#each realBudget as part}
										<div
											class="flex items-center justify-center text-[11px] font-semibold text-white"
											style={`width:${parsedTrip.totalRealDurationSeconds ? part.seconds / parsedTrip.totalRealDurationSeconds * 100 : 0}%;background:${part.color}`}
											title={`${part.label} : ${formatDuration(part.seconds)}`}
										>
											{part.seconds / parsedTrip.totalRealDurationSeconds >= 0.12 ? formatDuration(part.seconds) : ''}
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

			{#if segmentResults.length > 0}
				<Card>
					<CardHeader class="pb-3">
						<CardTitle class="text-lg">Frise chronologique 24 h</CardTitle>
						<CardDescription>
							Journée réelle et journée recalculée sur le même axe horaire. Les temps d'activité entre deux trajets sont conservés.
						</CardDescription>
					</CardHeader>
					<TooltipProvider delayDuration={250}>
					<CardContent class="space-y-5">
						<div class="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border px-3 py-2 text-xs">
							<span class="font-medium text-muted-foreground">Légende :</span>
							{#each usedModes() as mode}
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
							{@const blocks = buildTimeline(rail as 'real' | 'alternative')}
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