# Smoke-тест API «Домовёнка» (через urllib, User-Agent обязателен)
import json, urllib.request, io, sys

BASE = 'https://domovenok-fbc5.onrender.com'
H = {'X-Family-Token': 'dom-7k9q-x3w8', 'Content-Type': 'application/json', 'User-Agent': 'smoke-test'}

def call(method, path, body=None, headers=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers=headers or H)
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())

def upload_photo(aid):
    boundary = '----pyboundary123'
    body = (f'--{boundary}\r\nContent-Disposition: form-data; name="photo"; filename="t.jpg"\r\n'
            f'Content-Type: image/jpeg\r\n\r\n').encode() + b'\xff\xd8\xff\xe0fakejpegdata' + \
           f'\r\n--{boundary}--\r\n'.encode()
    req = urllib.request.Request(f'{BASE}/api/assignments/{aid}/complete', data=body, method='POST',
                                 headers={'X-Family-Token': 'dom-7k9q-x3w8', 'Content-Type': f'multipart/form-data; boundary={boundary}', 'User-Agent': 'smoke-test'})
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())

fails = []
def check(name, cond, info=''):
    print(('PASS' if cond else 'FAIL'), name, info if not cond else '')
    if not cond: fails.append(name)

# auth
try:
    urllib.request.urlopen(urllib.request.Request(BASE + '/api/members', headers={'User-Agent': 'x'}))
    check('auth 401', False)
except urllib.error.HTTPError as e:
    check('auth 401', e.code == 401)

fam = [('Папа', '#3465d8', True), ('Мама', '#d8345f', False), ('Я', '#22aa66', True)]
ids = {}
for name, color, male in fam:
    m = call('POST', '/api/members', {'name': name, 'color': color, 'is_male': male, 'weekly_schedule': {}})
    ids[name] = m['id']
check('members created', len(ids) == 3)

# график: у Мамы среда (ключ 2) занята целиком
ws = {str(d): [] for d in range(7)}; ws['2'] = [{'start': '00:00', 'end': '23:59'}]
call('PUT', f"/api/members/{ids['Мама']}/schedule", ws)
mm = [m for m in call('GET', '/api/members') if m['id'] == ids['Мама']][0]
check('schedule saved', mm['weekly_schedule'].get('2') == ws['2'])

# событие у Папы на сегодня
import datetime
today = datetime.date.today().isoformat()
call('POST', f"/api/members/{ids['Папа']}/events", {'date': today, 'label': 'Смена', 'start': '18:00', 'end': '22:00'})
evs = [m for m in call('GET', '/api/members') if m['id'] == ids['Папа']][0]['events']
check('event added', len(evs) == 1 and evs[0]['label'] == 'Смена')

t = call('POST', '/api/tasks', {'name': 'Кухня с посудой', 'freq_days': 1, 'base_points': 3, 'min_people': 1, 'males_only': False, 'active': True})
t2 = call('POST', '/api/tasks', {'name': 'Гостиная', 'freq_days': 2, 'base_points': 4, 'min_people': 2, 'males_only': False, 'active': True})
call('POST', '/api/plan/generate', {'date': today})
plan = call('GET', f'/api/plan?date={today}')
asg = plan['assignments']
doers = [a for a in asg if a['role'] == 'doer']
ver = [a for a in asg if a['role'] == 'verifier']
check('plan has doers', len(doers) >= 1, str(asg))  # Кухня(1) каждый день; Гостиная(2) — по чётным дням от 01.01.2026
check('plan has verifier', len(ver) == 1)
check('joined member', doers[0]['member'] and 'name' in doers[0]['member'])
check('task_name', doers[0]['task_name'] in ('Кухня с посудой', 'Гостиная'))

# периодичность: на завтра Кухня(1 чел) + Гостиная(2 чел) = 3 исполнителя
tomorrow = (datetime.date.today() + datetime.timedelta(days=1)).isoformat()
call('POST', '/api/plan/generate', {'date': tomorrow})
pl = call('GET', f'/api/plan?date={tomorrow}')
tdoers = [a for a in pl['assignments'] if a['role'] == 'doer']
tver = [a for a in pl['assignments'] if a['role'] == 'verifier']
check('freq: 3 doers tomorrow', len(tdoers) == 3, str(len(tdoers)))
check('verifier excluded from doers', all(a['member']['id'] != tver[0]['member']['id'] for a in tdoers))

# Мама занята в среду — если сегодня среда, её не должно быть среди исполнителей
if datetime.date.today().weekday() == 2:
    check('busy mom excluded', all(a['member']['id'] != ids['Мама'] for a in doers))

# выполнение с фото
a1 = doers[0]
done = upload_photo(a1['id'])
check('complete with photo', done['status'] == 'done' and (done['photo_url'].startswith('/uploads/') or done['photo_url'].startswith('http')), str(done))
photo_url = done['photo_url']
req = urllib.request.Request(photo_url if photo_url.startswith('http') else BASE + photo_url, headers={'User-Agent': 'x'})
with urllib.request.urlopen(req) as r:
    check('photo served', r.status == 200 and r.headers['Content-Type'].startswith('image/'))

# оценка проверяющим
rated = call('POST', f"/api/assignments/{a1['id']}/rate", {'rating': 4, 'rated_by': ver[0]['member']['id']})
check('rate 4 -> points', rated['points'] == round(3 * 4 / 5), str(rated['points']))
plan2 = call('GET', f'/api/plan?date={today}')
ver2 = [a for a in plan2['assignments'] if a['role'] == 'verifier'][0]
check('verifier got 1pt', ver2['points'] == 1, str(ver2['points']))

# условная задача с начальником
c = call('POST', '/api/conditional', {'name': 'Пересадить фиалки', 'base_points': 4, 'helpers_needed': 1, 'boss_id': ids['Мама'], 'date': today})
c = call('POST', f"/api/conditional/{c['id']}/join", {'member_id': ids['Я']})
check('conditional join', len(c['helpers']) == 1)
c = call('POST', f"/api/conditional/{c['id']}/close", {'rating': 5, 'rated_by': ids['Папа']})
check('conditional closed', c['status'] == 'done' and c['points_split'][str(ids['Мама'])] == 2 and c['points_split'][str(ids['Я'])] == 2, str(c.get('points_split')))

# ложная тревога
w = call('POST', '/api/conditional', {'name': 'Убрать снег', 'base_points': 4, 'helpers_needed': 1, 'boss_id': None, 'date': today})
w = call('POST', f"/api/conditional/{w['id']}/false-alarm", {'member_id': ids['Папа']})
check('false alarm', w['false_alarm'] is True and w['status'] == 'cancelled')

# статистика
lb = call('GET', '/api/points/leaderboard?days=30')
row_me = [r for r in lb if r['member_id'] == ids['Я']][0]
row_mom = [r for r in lb if r['member_id'] == ids['Мама']][0]
check('leaderboard doer pts', row_me['points_doer'] == 4, str(row_me))  # 2 с кухни (оценка 4) + 2 за условную
check('leaderboard boss pts', row_mom['points_boss'] == 2, str(row_mom))
rep = call('GET', '/api/report?days=7')
check('report days', len(rep) == 7 and rep[-1]['date'] == today)
check('report has photo', any(a.get('photo_url') for a in rep[-1]['assignments']))
ser = call('GET', '/api/stats/series?days=30')
check('series', len(ser) > 0 and {'date', 'member_id', 'points'} <= set(ser[0].keys()))
wth = call('GET', '/api/weather/status')
check('weather status shape', 'snow_expected_24h' in wth and 'next_check_at' in wth, str(wth))

print('---')
print('FAILED:', fails if fails else 'none')
sys.exit(1 if fails else 0)
