export interface OtpLocation {
	name: string;
	lat: number;
	lon: number;
}

export interface Leg {
	mode: string; // 'WALK' | 'BIKE' | 'BUS_TRAM' | 'RAIL'
	startTime: number;
	endTime: number;
	duration: number; // en secondes
	distance: number; // en mètres
	from: OtpLocation;
	to: OtpLocation;
	route?: string;
	routeShortName?: string;
	routeLongName?: string;
	legGeometry?: {
		points: string;
		length: number;
	};
}

export interface Itinerary {
	duration: number; // en secondes
	startTime: number;
	endTime: number;
	walkTime: number;
	transitTime: number;
	walkDistance: number;
	transfers: number;
	legs: Leg[];
}

export interface OtpPlanResponse {
	plan?: {
		date: number;
		from: OtpLocation;
		to: OtpLocation;
		itineraries: Itinerary[];
	};
	error?: {
		id: number;
		msg: string;
		message: string;
	};
}