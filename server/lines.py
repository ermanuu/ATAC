"""Direction-specific line boards, using the existing GTFS database."""
from collections import defaultdict
from datetime import datetime, timedelta
import hashlib
import json
import math
import os
import time

from google.transit import gtfs_realtime_pb2 as pb
from . import transit as t
from .cache import SharedCache


# The weight is the number of cached stop-time rows, rather than just routes.
# Large lines cannot make the static cache grow without a bound.
_patterns = SharedCache(max_entries=128, max_weight=int(os.getenv('PATTERN_CACHE_ROWS', '200000')),
                        weight=lambda value: sum(map(len, value[1].values())))
DEPARTURE_WINDOW_SECONDS = 90 * 60


def variant_id(direction, headsign, stop_ids):
    key = (direction, headsign, tuple(stop_ids))
    return hashlib.sha256(json.dumps(key, ensure_ascii=False).encode()).hexdigest()[:16]


def patterns(db, route_id, now, horizon=DEPARTURE_WINDOW_SECONDS):
    windows = list(t.service_windows(db, now, horizon))
    services = set().union(*(active for _, active in windows))
    groups, sequences = cached_patterns(db, route_id, services)
    return groups, sequences, windows


def cached_patterns(db, route_id, services):
    key = (db.generation, route_id, frozenset(services))
    return _patterns.get(key, lambda: load_patterns(db, route_id, services), ttl=3600)


def catalogue_patterns(db, route_id):
    services = {row['service_id'] for row in db.execute(
        'SELECT DISTINCT service_id FROM trips WHERE route_id=?', (route_id,))}
    return cached_patterns(db, route_id, services)


def load_patterns(db, route_id, services):
    trips = {r['trip_id']: dict(r) for r in db.execute(
        'SELECT * FROM trips WHERE route_id=? ORDER BY trip_id', (route_id,)) if r['service_id'] in services}
    sequences = defaultdict(list)
    if not trips:
        return [], sequences
    metadata = t.stop_metadata(db)
    placeholders = ','.join('?' for _ in services)
    for row in db.execute(f'''SELECT ti.trip_id,ti.stop_id,ti.sequence,ti.arrival,ti.departure,ti.pickup FROM times ti
                             JOIN trips tr ON tr.trip_id=ti.trip_id
                             WHERE tr.route_id=? AND tr.service_id IN ({placeholders})''', (route_id, *services)):
        sequences[row['trip_id']].append(dict(row) | metadata[row['stop_id']])
    for stops in sequences.values():
        stops.sort(key=lambda stop: stop['sequence'])
    groups = {}
    for trip_id, trip in trips.items():
        stops = sequences[trip_id]
        if not stops:
            continue
        key = (trip['direction'], trip['headsign'], tuple(s['stop_id'] for s in stops))
        if key not in groups:
            identifier = variant_id(*key)
            groups[key] = {'id': identifier, 'direction': trip['direction'], 'headsign': trip['headsign'] or stops[-1]['name'],
                           'fromName': stops[0]['name'], 'toName': stops[-1]['name'], 'stopCount': len(stops),
                           'stops': stops, 'trips': {}}
        groups[key]['trips'][trip_id] = trip
    return sorted(groups.values(), key=lambda g: (g['direction'], g['headsign'], g['fromName'], g['id'])), sequences


def summary(group):
    return {k: v for k, v in group.items() if k not in ('stops', 'trips')}


def terminal_departures(group, sequences, windows, now, live, start=None, end=None):
    start = now - 300 if start is None else start
    end = now + DEPARTURE_WINDOW_SECONDS if end is None else end
    updates = {}
    if live['available']:
        for entity in live['feed'].entity:
            if not entity.is_deleted and entity.HasField('trip_update'):
                update = entity.trip_update
                if not update.timestamp or 0 <= now - update.timestamp <= 180:
                    updates[(update.trip.trip_id, update.trip.start_date)] = update
    result = []
    for epoch, active in windows:
        service_date = datetime.fromtimestamp(epoch + 43200, t.ROME).strftime('%Y%m%d')
        for trip_id, trip in group['trips'].items():
            first = sequences[trip_id][0]
            if trip['service_id'] not in active or first['pickup'] == 1:
                continue
            scheduled = int(epoch + first['departure'])
            item = {'tripId': trip_id, 'serviceDate': service_date, 'scheduledTime': scheduled,
                    'time': scheduled, 'kind': 'scheduled'}
            update = updates.get((trip_id, service_date))
            if update is None:
                update = updates.get((trip_id, ''))
            skipped = False
            if update is not None:
                if update.trip.schedule_relationship in (pb.TripDescriptor.CANCELED,):
                    continue
                for event in update.stop_time_update:
                    # Match the first occurrence, including loop routes with a repeated terminus.
                    if event.HasField('stop_sequence'):
                        matches = event.stop_sequence == first['sequence']
                    else:
                        matches = event.stop_id == first['stop_id']
                    if not matches:
                        continue
                    if event.schedule_relationship == pb.TripUpdate.StopTimeUpdate.SKIPPED:
                        skipped = True
                    elif event.schedule_relationship != pb.TripUpdate.StopTimeUpdate.NO_DATA and event.HasField('departure'):
                        prediction = event.departure
                        if prediction.HasField('time'):
                            item.update(time=int(prediction.time), kind='live')
                        elif prediction.HasField('delay'):
                            item.update(time=scheduled + prediction.delay, kind='live')
                    break
            if not skipped and start <= item['time'] <= end:
                result.append(item)
    return sorted(result, key=lambda i: (i['time'], i['tripId']))


def departure_positions(departures, stops):
    """Keep a bus still at the origin from being called departed by the clock."""
    observations = defaultdict(list)
    for index, stop in enumerate(stops):
        for vehicle in (*stop['vehiclesAt'], *stop['vehiclesBefore']):
            if not vehicle['retained']:
                observations[vehicle['tripId']].append((index, vehicle))
    for departure in departures:
        matching = [(index, vehicle) for index, vehicle in observations[departure['tripId']]
                    if not vehicle['serviceDate'] or vehicle['serviceDate'] == departure['serviceDate']]
        if matching:
            departure['atTerminus'] = all(index == 0 and vehicle['status'] == 'STOPPED_AT' and
                                          vehicle['placement'] == 'at' for index, vehicle in matching)
            departure['departed'] = all(index > 0 for index, _ in matching)
            departure['positionTimestamp'] = min(vehicle['timestamp'] for _, vehicle in matching)
    return departures


def order_terminal_vehicles(stops, departures, now):
    """Order origin icons by the trip's departure, also for retained positions."""
    by_trip = defaultdict(list)
    for departure in departures:
        by_trip[departure['tripId']].append(departure)
    for vehicle in stops[0]['vehiclesAt']:
        vehicle.pop('departureTime', None)
        vehicle.pop('departureKind', None)
        candidates = [d for d in by_trip[vehicle['tripId']]
                      if not vehicle['serviceDate'] or d['serviceDate'] == vehicle['serviceDate']]
        if candidates:
            departure = min(candidates, key=lambda d: abs(d['scheduledTime']-now))
            vehicle.update(departureTime=departure['time'], departureKind=departure['kind'])
    # Unknown trip assignments keep their original relative order, after timed buses.
    stops[0]['vehiclesAt'].sort(key=lambda v: v.get('departureTime', float('inf')))


def timetable_window(route, now, date=None):
    """A Rome calendar day, plus only 00:00–02:59 of the following day."""
    night = route['name'].strip().lower().startswith('n')
    local = datetime.fromtimestamp(now, t.ROME)
    if date:
        try:
            day = datetime.strptime(date, '%Y-%m-%d').date()
            if day.isoformat() != date:
                raise ValueError()
        except ValueError:
            raise ValueError('Data non valida: usa il formato AAAA-MM-GG.') from None
    else:
        day = local.date()
    start = int(datetime.combine(day, datetime.min.time(), t.ROME).timestamp())
    end_time = datetime.min.time().replace(hour=3)
    end = int(datetime.combine(day + timedelta(days=1), end_time, t.ROME).timestamp())
    return day, start, end, night


def daily_departures(route_id, variant, now=None, refresh=False, date=None):
    """Timetable only: calendar exceptions and GTFS >24:00 times, without realtime."""
    now = int(time.time()) if now is None else now
    with t.connect() as db:
        route = db.execute('SELECT * FROM routes WHERE route_id=? AND type=3', (route_id,)).fetchone()
        if not route:
            raise ValueError('Linea autobus non trovata')
        day, start, end, night = timetable_window(route, now, date)
        groups, sequences = catalogue_patterns(db, route_id)
        selected = next((g for g in groups if g['id'] == variant), None)
        if selected is None:
            raise ValueError('Direzione non disponibile: torna alla scelta della direzione')
        windows = list(t.service_windows(db, start, end-start-1))
        # A timetable belongs to one ordered stop sequence. Shared termini do
        # not make ordinary, school and holiday paths interchangeable.
        departures = terminal_departures(selected, sequences, windows, now,
                                         {'available': False}, start, end-1)
        from .variant_types import variant_summaries
        selected_summary = next(v for v in variant_summaries(route['name'], groups, sequences) if v['id'] == variant)
    return {'route': dict(route), 'selectedVariant': selected_summary, 'date': day.isoformat(),
            'window': {'from': start, 'to': end}, 'nightService': night,
            'scheduleOnly': True, 'departures': departures}


def stop_distance(lat, lon, stop):
    # Local equirectangular distance is sufficient for the 500 m fallback threshold.
    return math.hypot((lat - stop['lat']) * 111320,
                      (lon - stop['lon']) * 111320 * math.cos(math.radians(lat)))


def gps_segment(lat, lon, stops, preferred=None):
    """Project GPS onto stop-to-stop segments; loops/crossings stay ambiguous."""
    scale = math.cos(math.radians(lat))
    candidates = []
    for end in range(1, len(stops)):
        a, b = stops[end-1], stops[end]
        ax, ay = (a['lon']-lon)*111320*scale, (a['lat']-lat)*111320
        bx, by = (b['lon']-lon)*111320*scale, (b['lat']-lat)*111320
        dx, dy = bx-ax, by-ay
        length = dx*dx+dy*dy
        if length < 1:
            continue
        fraction = max(0.0, min(1.0, -(ax*dx+ay*dy)/length))
        distance = math.hypot(ax+fraction*dx, ay+fraction*dy)
        candidates.append((distance, end, fraction))
    candidates.sort()
    if not candidates or candidates[0][0] > 150:
        return None
    best = candidates[0]
    # Preserve a credible declared segment at crossings or on a return leg.
    if preferred is not None:
        declared = next((c for c in candidates if c[1] == preferred), None)
        if declared and declared[0] <= best[0] + 40:
            return declared
    if len(candidates) > 1 and candidates[1][0] <= best[0] + 20:
        # Adjacent segments meeting at the same stop are not a loop ambiguity.
        other = candidates[1]
        if abs(other[1]-best[1]) != 1:
            return None
    return best


def place_vehicles(group, groups, sequences, now, live, updates=None, windows=()):
    from .progress import has_newer_assignment, next_arrival
    stops = [{k: v for k, v in s.items() if k not in ('trip_id', 'departure', 'pickup')} |
             {'vehiclesAt': [], 'vehiclesBefore': []} for s in group['stops']]
    if not live.get('feed'):
        return stops, 0
    unplaced = 0
    selected_ids = tuple(s['stop_id'] for s in stops)
    route_id = next(iter(group['trips'].values()))['route_id']
    entities = (live['byRoute'].get(route_id, []) + live['byRoute'].get('', [])
                if 'byRoute' in live else live['feed'].entity)
    for entity in entities:
        if entity.is_deleted or not entity.HasField('vehicle'):
            continue
        vehicle = entity.vehicle
        timestamp = int(vehicle.timestamp or live['timestamp'])
        if not 0 <= now - timestamp <= 180:
            continue
        if vehicle.trip.HasField('direction_id') and group['direction'] and str(vehicle.trip.direction_id) != group['direction']:
            continue
        trip_id = vehicle.trip.trip_id
        if trip_id not in group['trips']:
            if vehicle.trip.route_id != next(iter(group['trips'].values()))['route_id']:
                continue
            # With a known trip, never mix another direction or variant into this board.
            if trip_id in sequences:
                continue
            if not vehicle.trip.HasField('direction_id') or str(vehicle.trip.direction_id) != group['direction']:
                continue
            # Resolve an unknown trip only when direction + stop identify one pattern.
            candidates = [g for g in groups if g['direction'] == group['direction'] and
                          any(s['stop_id'] == vehicle.stop_id for s in g['stops'])]
            if len(candidates) != 1 or candidates[0]['id'] != group['id']:
                continue
        actual_route = vehicle.trip.route_id
        if actual_route and actual_route != group['trips'][next(iter(group['trips']))]['route_id']:
            continue
        if vehicle.trip.schedule_relationship in (pb.TripDescriptor.CANCELED,):
            continue
        if has_newer_assignment(vehicle, timestamp, now, updates):
            continue
        index = None
        estimated = False
        actual_stops = sequences.get(trip_id)
        sequence_index = None
        if actual_stops and vehicle.HasField('current_stop_sequence'):
            sequence_index = next((i for i, s in enumerate(actual_stops) if s['sequence'] == vehicle.current_stop_sequence), None)
        matches = [i for i, stop_id in enumerate(selected_ids) if vehicle.stop_id and stop_id == vehicle.stop_id]
        # stop_id names the stop; a sequence counter can be stale or use another
        # numbering convention. On loops, use sequence only to disambiguate it.
        if len(matches) == 1:
            index = matches[0]
        elif sequence_index is not None and (not vehicle.stop_id or sequence_index in matches):
            index = sequence_index
        source = 'stop_id' if index is not None and matches else 'stop_sequence'
        reference_index = index
        placement_override = None
        if vehicle.HasField('position'):
            lat, lon = vehicle.position.latitude, vehicle.position.longitude
            if math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180:
                projected = gps_segment(lat, lon, stops, index)
                stopped = vehicle.current_status == pb.VehiclePosition.STOPPED_AT
                # A stale stop_sequence must not pin a bus to a stop it has passed.
                inconsistent = index is None or (stopped and stop_distance(lat, lon, stops[index]) > 100)
                if projected is not None and index is not None and not stopped and projected[1] > index:
                    inconsistent = True
                if projected is not None and inconsistent and (index is None or projected[1] > index):
                    _, end, fraction = projected
                    if fraction >= 0.95 and stop_distance(lat, lon, stops[end]) <= 50:
                        index, placement_override = end, 'at'
                    elif fraction <= 0.05 and stop_distance(lat, lon, stops[end-1]) <= 50:
                        index, placement_override = end-1, 'at'
                    else:
                        index, placement_override = end, 'before'
                    estimated = True
                    source = 'gps'
                elif projected is None and inconsistent and stopped and index is not None and stop_distance(lat, lon, stops[index]) > 500:
                    # GPS far off the route contradicts the stop reference: do not pin it there.
                    index = None
        if index is None and vehicle.HasField('position'):
            lat, lon = vehicle.position.latitude, vehicle.position.longitude
            distances = [stop_distance(lat, lon, s) for s in stops]
            nearest = min(range(len(stops)), key=lambda i: distances[i])
            if distances[nearest] <= 500 and selected_ids.count(selected_ids[nearest]) == 1:
                index = nearest
                estimated = True
                source = 'gps'
        forecast = None
        if live['available'] and entity.id not in live.get('retained', ()):
            forecast = next_arrival(vehicle, group['trips'].get(trip_id), actual_stops or [], reference_index, now, updates, windows)
        prediction_timestamp = None
        if forecast and forecast.index is not None and (index is None or forecast.index > index):
            index, prediction_timestamp = forecast.index, forecast.timestamp
            placement_override, source = 'before', 'predictions'
            estimated = True
        if forecast and forecast.upcoming is not None and (index is None or index > forecast.upcoming):
            index, prediction_timestamp = forecast.upcoming, forecast.timestamp
            placement_override, source = 'before', 'predictions'
            estimated = True
        stopped = vehicle.current_status == pb.VehiclePosition.STOPPED_AT
        placement = placement_override or ('at' if stopped or estimated else 'before')
        item = {'tripId': trip_id, 'serviceDate': vehicle.trip.start_date, 'id': vehicle.vehicle.id or entity.id, 'vehicleId': vehicle.vehicle.label.strip() or None, 'timestamp': timestamp,
                'status': pb.VehiclePosition.VehicleStopStatus.Name(vehicle.current_status),
                'occupancyStatus': pb.VehiclePosition.OccupancyStatus.Name(vehicle.occupancy_status)
                if vehicle.HasField('occupancy_status') else None,
                'occupancyPercentage': vehicle.occupancy_percentage if vehicle.HasField('occupancy_percentage') else None,
                'estimated': estimated, 'placement': placement, 'positionSource': source,
                'predictionTimestamp': prediction_timestamp, 'referenceStopId': vehicle.stop_id or None,
                'referenceStopIndex': reference_index,
                'upcomingStopIndex': forecast.upcoming if forecast else None,
                'upcomingTimestamp': forecast.timestamp if forecast and forecast.upcoming is not None else None,
                'retained': entity.id in live.get('retained', ()) or now - timestamp > 90 or not live['available'],
                'timestampSource': 'vehicle' if vehicle.timestamp and entity.id not in live.get('feedTimestamps', ()) else 'feed',
                'lat': vehicle.position.latitude if vehicle.HasField('position') else None,
                'lon': vehicle.position.longitude if vehicle.HasField('position') else None}
        located = t.realtime.markers.resolve(
            (next(iter(group['trips'].values()))['route_id'], group['id']),
            (trip_id, vehicle.trip.start_date, vehicle.trip.start_time), index, item, now)
        if located is None:
            unplaced += 1
            continue
        index, item = located
        placement = item['placement']
        stops[index]['vehiclesAt' if placement == 'at' else 'vehiclesBefore'].append(item)
    return stops, unplaced


def running_vehicle_counts(route_id, groups, now, live):
    if not live['available'] or live.get('feed') is None:
        return {}
    trips = {trip_id: group for group in groups for trip_id in group['trips']}
    retained = set(live.get('retained', ()))
    entities = (live['byRoute'].get(route_id, []) + live['byRoute'].get('', [])
                if 'byRoute' in live else live['feed'].entity)
    assignments = {}
    for entity in entities:
        if entity.is_deleted or entity.id in retained or not entity.HasField('vehicle'):
            continue
        vehicle = entity.vehicle
        trip = vehicle.trip
        if (trip.route_id and trip.route_id != route_id) or trip.trip_id not in trips:
            continue
        stamp = vehicle.timestamp or live.get('timestamp') or 0
        if not 0 <= now - stamp <= 90:
            continue
        key = vehicle.vehicle.id or entity.id
        if key not in assignments or stamp > assignments[key][0]:
            group = trips[trip.trip_id]
            valid = (trip.schedule_relationship != pb.TripDescriptor.CANCELED and
                     (not group['direction'] or not trip.HasField('direction_id') or
                      str(trip.direction_id) == group['direction']))
            assignments[key] = (stamp, group['id'] if valid else None)
    counts = dict.fromkeys((group['id'] for group in groups), 0)
    for _, variant in assignments.values():
        if variant is not None:
            counts[variant] += 1
    return counts


def line_detail(route_id, variant=None, now=None, refresh=False):
    use_current_clock = now is None
    now = int(time.time()) if now is None else now
    with t.connect() as db:
        route = db.execute('SELECT * FROM routes WHERE route_id=? AND type=3', (route_id,)).fetchone()
        if not route:
            raise ValueError('Linea autobus non trovata')
        groups, sequences, windows = patterns(db, route_id, now)
        active_groups = [g for g in groups if any(
            trip['service_id'] in active and
            epoch + sequences[trip_id][0]['departure'] <= now + DEPARTURE_WINDOW_SECONDS and
            epoch + sequences[trip_id][-1]['arrival'] >= now
            for epoch, active in windows for trip_id, trip in g['trips'].items())]
        result = {'route': dict(route), 'variants': [summary(g) for g in active_groups]}
        if not variant:
            from .variant_types import variant_summaries
            catalogue, catalogue_sequences = catalogue_patterns(db, route_id)
            choices = variant_summaries(route['name'], catalogue, catalogue_sequences)
            active_ids = {g['id'] for g in active_groups}
            descriptions = {v['id']: v for v in choices}
            result['variants'] = [descriptions[g['id']].copy() for g in active_groups]
            result['timetableVariants'] = choices
            result['inactiveVariants'] = [v for v in choices if v['id'] not in active_ids]
    if not variant:
        hour = int(datetime.fromtimestamp(now, t.ROME).replace(minute=0, second=0, microsecond=0).timestamp())
        if active_groups:
            vehicles = t.read_live('vehicles', refresh)
            observed_at = int(time.time()) if use_current_clock else now
            counts = running_vehicle_counts(route_id, catalogue, observed_at, vehicles)
            for choice, group in zip(result['variants'], active_groups, strict=True):
                choice['vehicleCount'] = counts.get(group['id'])
                choice['hourDepartureCount'] = len(terminal_departures(
                    group, sequences, windows, now, {'available': False}, hour, hour + 3599))
        return result
    selected = next((g for g in groups if g['id'] == variant), None)
    if selected is None:
        raise ValueError('Direzione non disponibile: torna alla scelta della direzione')
    vehicles = t.read_live('vehicles', refresh)
    updates = t.read_live('updates', refresh)
    if use_current_clock:
        # Fetching may take seconds: evaluate freshness after the feed arrives.
        now = int(time.time())
    positioned_stops, unplaced = place_vehicles(selected, groups, sequences, now, vehicles, updates, windows)
    all_departures = terminal_departures(selected, sequences, windows, now, updates, float('-inf'), float('inf'))
    order_terminal_vehicles(positioned_stops, all_departures, now)
    departures = [d for d in all_departures if now-300 <= d['time'] <= now+DEPARTURE_WINDOW_SECONDS]
    result.update(selectedVariant=summary(selected), stops=positioned_stops,
                  departures=departure_positions(departures, positioned_stops),
                  window={'from': now - 300, 'to': now + DEPARTURE_WINDOW_SECONDS},
                  liveAvailable=vehicles['available'], timestamp=vehicles['timestamp'],
                  departureLiveAvailable=updates['available'], departureTimestamp=updates['timestamp'],
                  unplacedVehicleCount=unplaced)
    return result
