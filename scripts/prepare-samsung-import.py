import datetime
import difflib
import html
import hashlib
import json
import os
import re
import sqlite3
import unicodedata
from pathlib import Path

source = Path.home() / 'Documents/Samsung Notes/Bible notes'
database = Path(os.environ['LOCALAPPDATA']) / 'Packages/SAMSUNGELECTRONICSCoLtd.SamsungNotes_wyx1vj98g3asy/LocalState/Storage.sqlite'
db = sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)
rows = db.execute('SELECT Title, StrippedContent, CreatedAt, LastModifiedAt FROM NoteDB WHERE DeletedStatus = 0').fetchall()

def norm(s):
    s = unicodedata.normalize('NFKD', s or '').casefold()
    return ''.join(c for c in s if c.isalnum())

records = [(title or '', norm(title), norm(content), created, modified) for title, content, created, modified in rows]
sermons, unmatched = [], []
for file in sorted(source.glob('*.txt')):
    raw = file.read_text(encoding='utf-8-sig')
    title = re.sub(r'_\d{6}_\d{6}$', '', file.stem).strip() or 'Untitled'
    nt, nc = norm(title), norm(raw)
    scored = []
    for dbtitle, dt, dc, created, modified in records:
        if not dc or not nc:
            continue
        if difflib.SequenceMatcher(None, nt, dt).ratio() < .6 and nc[:80] != dc[:80]:
            continue
        matcher = difflib.SequenceMatcher(None, nc[:1500], dc[:1500], autojunk=False)
        if matcher.quick_ratio() < .85:
            continue
        score = matcher.ratio()
        if score >= .85:
            scored.append((score, dt == nt, dbtitle, created, modified))
    scored.sort(reverse=True)
    match = scored[0] if scored and (len(scored) == 1 or scored[0][0] - scored[1][0] > .03 or (scored[0][1] and not scored[1][1])) else None
    if match and match[3]:
        date = datetime.datetime.fromtimestamp(match[3] / 1000, datetime.timezone(datetime.timedelta(hours=2))).date().isoformat()
    else:
        date = '2026-11-02'
        unmatched.append(file.name)
    # Metadata usually appears in the title or the opening lines, not in the sermon body.
    header = title + '\n' + '\n'.join(raw.splitlines()[:4])
    pastor_matches = re.findall(r'(?i)\b(?:ps\.?|pastor|bishop|prophet)\s+([A-ZÀ-ÖØ-öø-ÿ]+(?:[ \t]+[A-ZÀ-ÖØ-öø-ÿ]+){0,2})', header)
    stop = {'morning', 'evening', 'campus', 'brooklyn', 'lynnwood', 'stream', 'uc', 'service', 'you'}
    pastors = set()
    for candidate in pastor_matches:
        words = []
        for word in candidate.split():
            if word.lower() in stop or not word[0].isupper():
                break
            words.append(word)
        if words:
            pastors.add(' '.join(words))
    pastor = next(iter(pastors)) if len(pastors) == 1 else 'Unknown'
    campuses = set()
    if re.search(r'\b(?:UC\s+(?:Morning|Evening)|Unite\s+City)\b', header, re.I): campuses.add('Unite City')
    if re.search(r'\bBrooklyn\b', header, re.I): campuses.add('Brooklyn')
    if re.search(r'\bLynnwood\b', header, re.I): campuses.add('Lynnwood')
    campus = next(iter(campuses)) if len(campuses) == 1 else 'Unknown'
    services = {s.lower() for s in re.findall(r'\b(morning|evening)\b', header, re.I)}
    service = next(iter(services)) if len(services) == 1 else 'unknown'
    content = ''.join('<p>' + (html.escape(line) if line else '<br>') + '</p>' for line in raw.splitlines())
    source_id = 'samsung-' + hashlib.sha256(file.name.encode('utf-8')).hexdigest()
    sermons.append(dict(title=title, date=date, pastor=pastor, campus=campus, service_type=service, content=content, source_id=source_id))

if unmatched:
    raise SystemExit(f'{len(unmatched)} notes lack an unambiguous creation date: {unmatched}')
Path('samsung-notes-import.json').write_text(json.dumps({'exported_at': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'legacy_sermons': sermons}, ensure_ascii=False, indent=2), encoding='utf-8')
print(f'{len(sermons)} notes prepared; {len(sermons)-len(unmatched)} matched; {len(unmatched)} unmatched or ambiguous')
for name in unmatched:
    print(name)
