"""Atomic public Metro snapshots shared by the browser collector and the API."""
from datetime import datetime
import json
import math
import os
from pathlib import Path
import re
import tempfile
import time
from urllib.parse import urljoin
from zoneinfo import ZoneInfo


SOURCE = 'https://www.atac.roma.it/'
MAX_SIZE = 4 * 1024 * 1024
UNAVAILABLE = 'Fonte Metro temporaneamente non verificabile. Riprova tra poco.'


VALID_TIME = 'Service/WebService.asmx/GetCurrentValidTime'


def valid_time(value):
    """Normalize an explicitly published date or wall-clock time."""
    if isinstance(value, dict):
        value = next((value[key] for key in ('d', 'CurrentValidTime', 'ValidTime', 'DateTime')
                      if key in value), None)
        if isinstance(value, dict):
            return valid_time(value)
    if not isinstance(value, str):
        return None
    value = re.sub(r'^aggiornat[oa] alle\s+', '', value.strip(), flags=re.I)
    if re.fullmatch(r'(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?', value):
        hour, minute, *_ = value.split(':')
        return f'{int(hour):02}:{minute}'
    try:
        milliseconds = re.fullmatch(r'/Date\((-?\d{1,15})(?:[+-]\d{4})?\)/', value)
        if milliseconds:
            date = datetime.fromtimestamp(int(milliseconds[1]) / 1000, ZoneInfo('Europe/Rome'))
        elif re.search(r'\d:\d{2}', value):
            try:
                date = datetime.fromisoformat(value)
            except ValueError:
                local = value.replace(' alle ', ' ')
                clock = '%H:%M:%S' if local.count(':') == 2 else '%H:%M'
                date = datetime.strptime(local, f'%d/%m/%Y {clock}')
        else:
            return None
        if date.tzinfo is not None:
            date = date.astimezone(ZoneInfo('Europe/Rome'))
        return date.strftime('%d/%m/%Y alle %H:%M')
    except (ValueError, OverflowError, OSError):
        return None


def service_last_update(value):
    """Use the declared update, with ValidTime supplying its calendar year."""
    if not isinstance(value, dict):
        return None
    update = value.get('ServiceLastUpdateTime')
    if not isinstance(update, str):
        return None
    dated = valid_time(update)
    if dated and ' alle ' in dated:
        return dated
    match = re.fullmatch(r'(\d{1,2})\s+([a-z]+)\s*-\s*(\d{1,2}:[0-5]\d)', update.strip(), re.I)
    reference = valid_time(value.get('ValidTime'))
    if not match or not reference or ' alle ' not in reference:
        return None
    day, month, clock = match.groups()
    months = ('gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno',
              'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre')
    if month.lower() not in months:
        return None
    ref = datetime.strptime(reference, '%d/%m/%Y alle %H:%M')
    update_day = (months.index(month.lower()) + 1, int(day))
    year = ref.year - (update_day > (ref.month, ref.day))
    return valid_time(f'{update_day[1]:02}/{update_day[0]:02}/{year:04} {clock}')


def browser_valid_time(page, home):
    """Read the timestamp from the same page that runs the official widget."""
    from playwright.sync_api import Error as BrowserError

    try:
        result = page.evaluate("""async endpoint => {
            if (new URL(endpoint).origin !== location.origin) return {status: null};
            const response = await fetch(endpoint, {
                method: 'POST',
                headers: {Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json'},
                body: JSON.stringify({languageName: 'it'}),
                credentials: 'same-origin',
                redirect: 'manual',
                signal: AbortSignal.timeout(4000),
            });
            if (!response.ok) return {status: response.status};
            try {
                return {status: response.status, data: await response.json()};
            } catch {
                return {status: response.status};
            }
        }""", urljoin(home, VALID_TIME))
    except BrowserError:
        print('Metro: richiesta orario non riuscita.', flush=True)
        return None

    source_time = service_last_update(result.get('data'))
    if source_time is None:
        status = result['status']
        reason = ('pagina non disponibile' if status is None else 'reindirizzamento' if status == 0
                  else 'data della fonte assente o non riconosciuta' if status == 200 else f'HTTP {status}')
        print(f'Metro: orario non disponibile ({reason}).', flush=True)
    return source_time


def _document(path):
    with Path(path).open('rb') as handle:
        body = handle.read(MAX_SIZE + 1)
    if len(body) > MAX_SIZE:
        raise ValueError('Snapshot Metro troppo grande')
    value = json.loads(body)
    if not isinstance(value, dict) or type(value.get('version')) is not int or value['version'] != 1 or value.get('sourceUrl') != SOURCE:
        raise ValueError('Snapshot Metro non riconosciuto')
    return value


def _timestamp(value, now):
    if type(value) not in (int, float) or not math.isfinite(value) or value <= 0 or value > now + 5:
        return None
    return value


def read_snapshot(path, *, now=None):
    """Reading/copying a file never renews the time of the original download."""
    now = time.time() if now is None else now
    empty = {'data': None, 'timestamp': None, 'checkedAt': None, 'available': False,
             'stale': False, 'refreshing': False, 'error': UNAVAILABLE, 'validTime': None}
    try:
        value = _document(path)
    except (OSError, ValueError, TypeError):
        return empty
    fetched = _timestamp(value.get('fetchedAt'), now)
    checked = _timestamp(value.get('checkedAt'), now)
    rows = value.get('rows')
    if not isinstance(rows, list) or not rows:
        rows = None
    available = bool(rows is not None and fetched is not None and checked is not None
                     and fetched <= checked
                     and value.get('available') is True and not value.get('error'))
    return empty | {'data': rows, 'timestamp': fetched, 'checkedAt': checked,
                    'available': available, 'stale': rows is not None and not available,
                    'error': '' if available else UNAVAILABLE,
                    'validTime': valid_time(value.get('validTime')) if rows else None}


def write_snapshot(path, rows=None, *, fetched_at=None, source_time=None, now=None):
    """A failed collection preserves old details and dates, and removes live status."""
    path = Path(path)
    now = time.time() if now is None else now
    previous = read_snapshot(path, now=now)
    success = rows is not None
    if success:
        if not isinstance(rows, list) or not rows:
            raise ValueError('Snapshot Metro senza linee')
        fetched_at = now if fetched_at is None else _timestamp(fetched_at, now)
        if fetched_at is None:
            raise ValueError('Data della verifica Metro non valida')
    else:
        rows, fetched_at, source_time = previous['data'], previous['timestamp'], previous['validTime']
    value = {'version': 1, 'sourceUrl': SOURCE, 'rows': rows, 'fetchedAt': fetched_at,
             'checkedAt': now, 'validTime': valid_time(source_time), 'available': success, 'error': '' if success else UNAVAILABLE}
    body = json.dumps(value, ensure_ascii=False, allow_nan=False).encode()
    if len(body) > MAX_SIZE:
        raise ValueError('Snapshot Metro troppo grande')
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + '.', delete=False) as handle:
            temporary = Path(handle.name)
            handle.write(body)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return value
