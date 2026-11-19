# Shared helpers for the Cupel 2.9.3 task generator (from 2.5's): a task record, checks, and SQL output.
import json

TASKS = []

def expect(cond, msg):
    if not cond:
        raise SystemExit('reference check failed: ' + msg)

def R(*xs):
    return [{'id': 'R%d' % (i + 1), 'text': x} for i, x in enumerate(xs)]

def C(*xs):
    out = [{'id': 'c%d' % (i + 1), 'criterion': x[0], 'weight': x[1]} for i, x in enumerate(xs)]
    expect(sum(c['weight'] for c in out) == 100, 'rubric weights must add to 100: ' + repr(xs))
    return out

def task(**t):
    for k in ['code', 'domain', 'kind', 'level', 'minutes', 'hours', 'title', 'summary', 'instructions', 'requirements', 'deliverable', 'files', 'rubric', 'solution']:
        expect(k in t and t[k] not in (None, ''), t.get('code', '?') + ' needs ' + k)
    t.setdefault('context', ''); t.setdefault('examples', ''); t.setdefault('constraints', ''); t.setdefault('reviewer_notes', ''); t.setdefault('key_values', [])
    expect(5 <= len(t['title']) <= 160, t['code'] + ' title length')
    expect(10 <= len(t['summary']) <= 400, t['code'] + ' summary length %d' % len(t['summary']))
    expect(20 <= len(t['instructions']) <= 20000, t['code'] + ' instructions length')
    expect(len(t['context']) <= 20000 and len(t['examples']) <= 20000, t['code'] + ' context/examples length')
    expect(len(t['constraints']) <= 4000 and len(t['reviewer_notes']) <= 8000, t['code'] + ' constraints/notes length')
    expect(10 <= len(t['deliverable']) <= 4000, t['code'] + ' deliverable length')
    expect(1 <= len(t['requirements']) <= 15 and all(5 <= len(r['text']) <= 600 for r in t['requirements']), t['code'] + ' requirements')
    expect(20 <= len(t['solution']) <= 120000, t['code'] + ' solution length')
    expect(len(t['key_values']) <= 80 and all(2 <= len(k) <= 200 for k in t['key_values']), t['code'] + ' key values')
    t['pay_cents'] = 0 if t['kind'] == 'starter' else int(round(t['minutes'] / 60 * 1000))   # about $10 an hour
    expect(t['kind'] == 'starter' or 100 <= t['pay_cents'] <= 6000, t['code'] + ' pay')
    expect(t['hours'] <= 168 and 10 <= t['minutes'] <= 1200, t['code'] + ' time')
    import re as _re
    for k in ['title', 'summary', 'instructions', 'context', 'examples', 'constraints', 'reviewer_notes', 'deliverable', 'solution']:
        expect(not _re.search(r'kenya|nairobi|m-?pesa|\bKES\b|shilling|sacco|safaricom|\+254|chama|mombasa|kisumu|KSh|boda', t[k], _re.I), t['code'] + ' is not global: ' + k)
    expect(not any(_re.search(r'kenya|nairobi|m-?pesa|\bKES\b|sacco', r['text'], _re.I) for r in t['requirements']), t['code'] + ' requirements not global')
    for k in ['instructions', 'context', 'examples', 'solution']:
        expect('$c293$' not in t[k], 'dollar tag inside ' + k)
    TASKS.append(t)
    return t

def q(s):
    return '$c293$' + s + '$c293$'

def sql():
    out = []
    cols = 'code, domain_id, title, summary, instructions, context, requirements, examples, constraints, reviewer_notes, deliverable, required_files, rubric, kind, pay_cents, level, hours_allowed, est_minutes, status, published_at'
    for t in TASKS:
        files = '{' + ','.join('"%s"' % f for f in t['files']) + '}'
        status, pub = ("'open'", 'now()') if t['kind'] == 'starter' and not t.get('draft') else ("'draft'", 'null')
        out.append('insert into app.paid_tasks(' + cols + ')\nvalues (' + ', '.join([
            q(t['code']), q(t['domain']), q(t['title']), q(t['summary']), q(t['instructions']), q(t['context']),
            q(json.dumps(t['requirements'])) + '::jsonb', q(t['examples']), q(t['constraints']), q(t['reviewer_notes']), q(t['deliverable']),
            q(files) + '::text[]', q(json.dumps(t['rubric'])) + '::jsonb', q(t['kind']), str(t['pay_cents']), q(t['level']),
            str(t['hours']), str(t['minutes']), status, pub]) + ') on conflict (code) do nothing;')
        kv = 'array[' + ', '.join(q(k) for k in t['key_values']) + ']::text[]' if t['key_values'] else "'{}'::text[]"
        out.append('insert into app.task_solutions(task_id, solution, key_values) select id, ' + q(t['solution']) + ', ' + kv +
                   ' from app.paid_tasks where code = ' + q(t['code']) + ' on conflict (task_id) do nothing;')
    # 2.6.2: calibration work is priced by level and hours, like every other draft
    cal = [t['code'] for t in TASKS if t['kind'] == 'practice']
    if cal:
        out.append('update app.paid_tasks set rate_cents = app.default_rate_cents(level), pay_cents = app.pay_for(app.default_rate_cents(level), est_minutes) where code in (' +
                   ', '.join(q(c) for c in cal) + ') and status = ' + q('draft') + ';')
    return '\n'.join(out) + '\n'
