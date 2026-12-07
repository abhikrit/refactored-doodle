#!/usr/bin/env python3
"""Builds the plain-language compliance matrix workbook from the joined data.

Run scripts/build-compliance-matrix-data.mjs first; it writes the JSON this reads.
Every row is generated. Nothing in this file states a compliance position of its own.
"""
import json
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

DATA = '/tmp/claude-0/compliance-matrix-data.json'
OUT = '/home/user/refactored-doodle/docs/prototype/Compliance-Matrix.xlsx'
d = json.load(open(DATA))
import os
AREA_EV = '/tmp/claude-0/dep-by-area.json'
area_ev = json.load(open(AREA_EV)) if os.path.exists(AREA_EV) else []
CONTENT_EV = '/tmp/claude-0/dep-content-by-area.json'
content_ev = json.load(open(CONTENT_EV)) if os.path.exists(CONTENT_EV) else {}

ARIAL = 'Arial'
HEAD_FILL = PatternFill('solid', fgColor='1F3864')
HEAD_FONT = Font(name=ARIAL, size=10, bold=True, color='FFFFFF')
TITLE_FONT = Font(name=ARIAL, size=16, bold=True, color='1F3864')
SUB_FONT = Font(name=ARIAL, size=11, bold=True, color='1F3864')
BODY = Font(name=ARIAL, size=10)
BODY_WRAP = Alignment(vertical='top', wrap_text=True)
TOP = Alignment(vertical='top')
THIN = Side(style='thin', color='D9D9D9')
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
BAND = PatternFill('solid', fgColor='F2F5FA')

GREEN = PatternFill('solid', fgColor='E2EFDA')
AMBER = PatternFill('solid', fgColor='FFF2CC')
GREY = PatternFill('solid', fgColor='EDEDED')

wb = Workbook()

def write_table(ws, headers, widths, rows, start=1, wrap_cols=()):
    for i, (h, w) in enumerate(zip(headers, widths), start=1):
        c = ws.cell(row=start, column=i, value=h)
        c.font = HEAD_FONT; c.fill = HEAD_FILL
        c.alignment = Alignment(vertical='center', wrap_text=True)
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.row_dimensions[start].height = 32
    for r, row in enumerate(rows, start=start + 1):
        for i, v in enumerate(row, start=1):
            c = ws.cell(row=r, column=i, value=v)
            c.font = BODY
            c.alignment = BODY_WRAP if i in wrap_cols else TOP
            c.border = BOX
            if r % 2 == 0:
                c.fill = BAND
    ws.freeze_panes = ws.cell(row=start + 1, column=1)
    ws.auto_filter.ref = f"A{start}:{get_column_letter(len(headers))}{start + len(rows)}"

# ---------------------------------------------------------------- sheet 2: logins
ws = wb.active
ws.title = 'Logins and what they do'
head = ['Sign in with this email', 'Password', "Person's name", 'Role the system gives them',
        'What this person does in the system, in plain words',
        'How many of the 434 features this role uses',
        'Did this login work on the live site?',
        'Areas the live site opened for them (out of 24)',
        'Areas the live site correctly refused them (out of 24)']
widths = [30, 11, 22, 24, 72, 14, 13, 14, 15]
rows = [[l['email'], l['password'], l['name'], l['systemRoles'], l['whatTheyDo'],
         l['featureCount'], l['deployedSignIn'], l['deployedAreasOpen'], l['deployedAreasRefused']]
        for l in sorted(d['loginRows'], key=lambda x: (-x['featureCount'], x['email']))]
write_table(ws, head, widths, rows, wrap_cols=(5,))
for r in range(2, 2 + len(rows)):
    ws.cell(row=r, column=7).fill = GREEN if ws.cell(row=r, column=7).value == 'Yes' else AMBER
n_log = len(rows)

# ---------------------------------------------------------------- sheet 3: features
ws2 = wb.create_sheet('All 434 features')
head2 = ['Reference', 'Business area', 'Feature', 'What it is', 'Why it matters', 'Who uses it',
         'How this feature is met in the system', 'Verdict', 'How we checked it',
         'Conditions written for it', 'Conditions passing', 'Uses a stand-in for an outside service?',
         'Open client decision', 'Planned release',
         'Can you see it working on the demo site today?',
         'Malawi Post requirements it helps meet', 'Which Malawi Post requirements']
widths2 = [14, 30, 32, 60, 46, 26, 80, 24, 56, 11, 11, 20, 14, 13, 56, 13, 40]
rows2 = [[f['id'], f['area'], f['name'], f['whatItIs'], f['whyItMatters'], f['whoUsesIt'],
          f['howComplied'], f['verdict'], f['howChecked'], f['conditions'], f['conditionsPassing'],
          f['standIn'], f['openDecision'], f['whenDelivered'], f.get('liveDemo', 'Not measured'),
          f['malawiRequirements'], f['malawiRequirementList']]
         for f in d['featureRows']]
write_table(ws2, head2, widths2, rows2, wrap_cols=(4, 5, 7, 9, 15, 17))
for r in range(2, 2 + len(rows2)):
    v = str(ws2.cell(row=r, column=15).value)
    ws2.cell(row=r, column=15).fill = GREEN if v.startswith('Mostly') else (AMBER if v.startswith('Partly') else GREY)
for r in range(2, 2 + len(rows2)):
    v = ws2.cell(row=r, column=8).value
    ws2.cell(row=r, column=8).fill = GREEN if v == 'Built and checked' else (AMBER if 'decision' in str(v) else GREY)
n_feat = len(rows2)

# ---------------------------------------------------------------- sheet 4: Malawi Post
ws3 = wb.create_sheet('Malawi Post requirements')
head3 = ['Reference', 'Requirement number', 'Area of the business', 'What Malawi Post asked for',
         'Priority', 'Who it is for', 'Our answer',
         'Is anything still outstanding behind this answer, and who is it waiting on?',
         'How we meet it',
         'Features that deliver it', 'How we checked it', 'Conditions behind it', 'Conditions passing',
         'Why Malawi Post asked for it']
widths3 = [16, 13, 30, 76, 11, 18, 34, 86, 86, 40, 56, 11, 11, 56]
rows3 = [[r['id'], r['frId'], r['domain'], r['askedFor'], r['priority'], r['whoFor'], r['ourAnswer'],
          r.get('dependsOn', ''), r['how'], r['features'], r['checked'], r['conditions'],
          r['conditionsPassing'], r['whyAsked']]
         for r in d['requirementRows']]
write_table(ws3, head3, widths3, rows3, wrap_cols=(4, 8, 9, 10, 11, 14))
for r in range(2, 2 + len(rows3)):
    v = str(ws3.cell(row=r, column=8).value)
    ws3.cell(row=r, column=8).fill = (
        GREEN if v.startswith('Nothing outstanding')
        else GREY if v.startswith('Not a software') else AMBER)
for r in range(2, 2 + len(rows3)):
    v = str(ws3.cell(row=r, column=7).value)
    ws3.cell(row=r, column=7).fill = GREEN if v.startswith('Yes — fully') else (GREY if v.startswith('Delivered as a project') else AMBER)
n_req = len(rows3)
dep_col = 8

# ---------------------------------------------------------------- sheet 1: read me
rm = wb.create_sheet('Read me first', 0)
rm.column_dimensions['A'].width = 56
rm.column_dimensions['B'].width = 14
rm.column_dimensions['C'].width = 96

def line(r, a, b=None, c=None, font=BODY, fill=None):
    for col, v in ((1, a), (2, b), (3, c)):
        if v is None:
            continue
        cell = rm.cell(row=r, column=col, value=v)
        cell.font = font
        cell.alignment = BODY_WRAP
        if fill:
            cell.fill = fill
    return r + 1

r = 1
rm.cell(row=r, column=1, value='Compliance matrix — online commerce prototype').font = TITLE_FONT
r += 2
r = line(r, 'What this workbook is', None,
         'A plain-language record of what the prototype does, who can use it, and how each of the '
         '434 specified features and each of Malawi Post\'s 411 written requirements is met. '
         'It avoids technical terms on purpose. Anyone can read it without knowing how the software is built.')
r = line(r, 'The live site it describes', None, 'https://csm-commerce-orcin.vercel.app/')
r = line(r, 'Password for every demo login', None, 'demo')
r += 1

rm.cell(row=r, column=1, value='The three sheets').font = SUB_FONT
r += 1
r = line(r, 'Logins and what they do', f'={n_log} rows'.replace('=', ''),
         'Every demo login, its password, and a plain description of what that person does in the system. '
         'The last three columns record what happened when each login was actually signed in to the live site.')
r = line(r, 'All 434 features', f'{n_feat} rows',
         'One row per specified feature: what it is, why it matters, who uses it, how the system meets it, '
         'and how that was checked.')
r = line(r, 'Malawi Post requirements', f'{n_req} rows',
         "One row per written requirement from Malawi Post: their words, our answer, how we meet it, "
         "and which features deliver it.")
r += 1

rm.cell(row=r, column=1, value='The one thing to understand before reading the other sheets').font = SUB_FONT
r += 1
r = line(r, 'Built is not the same as loaded with examples', None,
         'A feature can be completely built and still show you an empty screen. The demo site starts '
         'with a product catalogue, staff accounts, roles, prices and settings loaded — but with no '
         'orders, payments, deliveries, support tickets, discounts or returns in it. So the screens '
         'that list those things are correct and working, and empty, because nothing has been put '
         'through them yet.', fill=AMBER)
r = line(r, 'Which is why there are two separate columns', None,
         'On the features sheet, "Verdict" answers "is it built and does it pass its own written '
         'tests?". "Can you see it working on the demo site today?" answers the different and equally '
         'fair question "if I log in right now, is there anything on the screen?". Read both. A row '
         'can honestly say "Built and checked" and "nothing loaded yet" at the same time.', fill=AMBER)
r = line(r, 'What that means for a demonstration', None,
         'Areas that hold configuration — payment methods, carriers, templates, roles, audit records, '
         'the returns rulebook — demonstrate well today. Areas that list transactions — orders, '
         'payments, deliveries, tracking, tickets, promotions — will look empty until example '
         'records are loaded. Loading them is a data task, not new software.', fill=AMBER)
r += 1

rm.cell(row=r, column=1, value='An honesty check we ran on our own answers').font = SUB_FONT
r += 1
r = line(r, 'Read the "Our answer" column together with the one next to it', None,
         'The "Our answer" column reproduces, word for word, the answer our own compliance document '
         'gives Malawi Post. It has not been edited here. But a review of those answers found that '
         'they were not labelled even-handedly: where a business decision was still open and that '
         'decision belonged to Malawi Post, we said so openly; where the still-open decision belonged '
         'to us, we tended to answer a plain "fully met" and say nothing. Both are genuine open '
         'decisions, and a reader deserves to see both.', fill=AMBER)
r = line(r, 'So every answer now carries what it rests on', None,
         'The column beside "Our answer" states, for every requirement, whether anything behind that '
         'answer is still outstanding and who it is waiting on — us or Malawi Post. The owner of each '
         'open decision is the one named in the specification, not our guess. Where nothing is '
         'outstanding, it says so. This is the column to read if you want to know what is really '
         'finished.', fill=AMBER)
r += 1

rm.cell(row=r, column=1, value='What the words in the "Verdict" column mean').font = SUB_FONT
r += 1
r = line(r, 'Built and checked', None,
         'The feature is built, and every pass-or-fail condition the specification wrote for it has an '
         'automatic check that passes.', fill=GREEN)
r = line(r, 'Built — awaiting a client decision', None,
         'The feature is built the way the written specification recommends, but one business decision is '
         'still open with the client. The screen itself says so, in plain words, so nobody is misled. '
         'If the client decides differently, that part is changed by configuration.', fill=AMBER)
r = line(r, 'Partly finished / Not finished', None,
         'Shown only if a feature does not meet every condition written for it. Count them with the filter '
         'on the "Verdict" column.', fill=GREY)
r += 1

rm.cell(row=r, column=1, value='What the words in the "Our answer" column mean').font = SUB_FONT
r += 1
r = line(r, 'Yes — fully met', None, 'The software does what the requirement asks.', fill=GREEN)
r = line(r, 'Yes — met, once one business decision is confirmed', None,
         'The software does what the requirement asks, built the way the specification recommends, '
         'while one choice is still with Malawi Post.', fill=AMBER)
r = line(r, "Yes — met, once Malawi Post supplies its own wording and artwork", None,
         'The software is ready; it is waiting on Malawi Post\'s own text, logos or documents.', fill=AMBER)
r = line(r, 'Partly met', None, 'Some of what the requirement asks is done and some is not.', fill=AMBER)
r = line(r, 'Delivered as a project service, not as software', None,
         'The requirement is about how the project is run — training, loading data, a service agreement — '
         'so no screen can satisfy it.', fill=GREY)
r += 1

rm.cell(row=r, column=1, value='A live count, which recalculates if the sheets change').font = SUB_FONT
r += 1
hdr = r
for i, t in enumerate(['Count', 'Number', 'Taken from'], start=1):
    c = rm.cell(row=hdr, column=i, value=t); c.font = HEAD_FONT; c.fill = HEAD_FILL
r += 1
counts = [
    ('Features listed', f"=COUNTA('All 434 features'!A2:A{n_feat + 1})", 'All 434 features'),
    ('Features built and checked', f"=COUNTIF('All 434 features'!H2:H{n_feat + 1},\"Built and checked\")", 'Verdict column'),
    ('Features built, awaiting a client decision', f"=COUNTIF('All 434 features'!H2:H{n_feat + 1},\"Built — awaiting a client decision\")", 'Verdict column'),
    ('Features using a stand-in for an outside service', f"=COUNTIF('All 434 features'!L2:L{n_feat + 1},\"Yes*\")", 'Stand-in column'),
    ('Pass-or-fail conditions written in total', f"=SUM('All 434 features'!J2:J{n_feat + 1})", 'Conditions written'),
    ('Pass-or-fail conditions passing', f"=SUM('All 434 features'!K2:K{n_feat + 1})", 'Conditions passing'),
    ('Malawi Post requirements listed', f"=COUNTA('Malawi Post requirements'!A2:A{n_req + 1})", 'Malawi Post sheet'),
    ('Malawi Post requirements fully met', f"=COUNTIF('Malawi Post requirements'!G2:G{n_req + 1},\"Yes — fully met\")", 'Our answer column'),
    ('Malawi Post requirements met subject to a decision or client content',
     f"=COUNTIF('Malawi Post requirements'!G2:G{n_req + 1},\"Yes — met,*\")", 'Our answer column'),
    ('Malawi Post requirements only partly met', f"=COUNTIF('Malawi Post requirements'!G2:G{n_req + 1},\"Partly met\")", 'Our answer column'),
    ('Malawi Post requirements delivered as a project service, not software',
     f"=COUNTIF('Malawi Post requirements'!G2:G{n_req + 1},\"Delivered as a project service*\")", 'Our answer column'),
    ('Malawi Post requirements marked "Must have"', f"=COUNTIF('Malawi Post requirements'!E2:E{n_req + 1},\"Must have\")", 'Priority column'),
    ('Malawi Post requirements with nothing outstanding behind them',
     f"=COUNTIF('Malawi Post requirements'!H2:H{n_req + 1},\"Nothing outstanding*\")", 'Outstanding column'),
    ('Malawi Post requirements waiting on a decision that is ours',
     f"=COUNTIF('Malawi Post requirements'!H2:H{n_req + 1},\"*that is ours*\")", 'Outstanding column'),
    ('Malawi Post requirements waiting on Malawi Post',
     f"=COUNTIF('Malawi Post requirements'!H2:H{n_req + 1},\"Waiting on Malawi Post*\")", 'Outstanding column'),
    ('Malawi Post requirements resting entirely on a stand-in for an outside service',
     f"=COUNTIF('Malawi Post requirements'!H2:H{n_req + 1},\"This answer rests entirely*\")", 'Outstanding column'),
    ('Demo logins listed', f"=COUNTA('Logins and what they do'!A2:A{n_log + 1})", 'Logins sheet'),
    ('Demo logins that worked on the live site', f"=COUNTIF('Logins and what they do'!G2:G{n_log + 1},\"Yes\")", 'Logins sheet'),
]
for label, formula, src in counts:
    rm.cell(row=r, column=1, value=label).font = BODY
    c = rm.cell(row=r, column=2, value=formula); c.font = Font(name=ARIAL, size=10, bold=True)
    c.number_format = '#,##0'
    rm.cell(row=r, column=3, value=src).font = BODY
    for col in (1, 2, 3):
        rm.cell(row=r, column=col).border = BOX
        rm.cell(row=r, column=col).alignment = BODY_WRAP
    r += 1
r += 1

rm.cell(row=r, column=1, value='How the checking was done, and what it does not prove').font = SUB_FONT
r += 1
r = line(r, 'Automatic checks', None,
         'The specification writes pass-or-fail conditions for each feature. Each one has an automatic '
         'check named after it, and the "Conditions passing" columns report how many pass. A feature is '
         'never called finished because it looks finished.')
r = line(r, 'Every login tested on the live site', None,
         'All 35 demo logins were signed in to the live site, and each was asked for a page from each of '
         'the 24 business areas. The result per login is in the last three columns of the logins sheet.')
r = line(r, 'Every page request tested on the live site', None,
         'Every page the software can answer was requested from the live site — see the table lower down '
         'for the result by business area, and read both of its counts. Nearly all of them answered '
         'correctly; far fewer had example information on them, for the reason explained at the top of '
         'this sheet. Six pages returned an error instead of a polite refusal when asked without the '
         'details they need; no screen in the prototype uses those six, so no user meets them, and they '
         'are carried as an open item.')
r = line(r, 'Reviewed by a product owner and a business analyst', None,
         'Two independent reviews were run against the live site, one judging whether each business area '
         'could be demonstrated to a client and one auditing the Malawi Post answers for overstatement. '
         'What they found is reflected in these sheets, including where it was unflattering.')
r = line(r, 'Two different measures of the same site, and why they disagree', None,
         'Asked mechanically — does the page carry any record or setting? — 645 of 1,050 pages showed '
         'something. Judged by a product owner against what a client would accept as the feature '
         'genuinely working, only about a quarter of the pages sampled would pass. Both are honest; they '
         'ask different questions. The mechanical count is generous: a page listing settings counts as '
         'full even where the feature is really about listing orders. Where the two disagree, trust the '
         'stricter one for demonstration planning.', fill=AMBER)
r = line(r, 'Limits of the page-by-page measure', None,
         'It was taken in one pass as an administrator. Pages that hold an individual customer\'s own '
         'records therefore read as empty, because an administrator has none. Counting of outright '
         'errors in that long pass was also unreliable; a separate careful re-test, signing in afresh '
         'for each page, established the real figure as six.')
r = line(r, 'What this is not', None,
         'This is a working prototype, not the finished product. It keeps its information in memory rather '
         'than in a database, so the live site forgets everything when it restarts, and signing in can be '
         'lost if many requests arrive at the same instant. Outside services — mobile money, couriers, tax '
         'authorities, banks, messaging — are represented by stand-ins that behave like the real ones.')
r = line(r, 'Where the wording comes from', None,
         'Every description in this workbook is taken from the written specification and the client-facing '
         'product document. None of it was written for this workbook, and no requirement, value or name '
         'has been invented.')

for row in rm.iter_rows(min_row=1, max_row=r, min_col=1, max_col=3):
    for c in row:
        if c.font is None or c.font.name != ARIAL:
            pass
if area_ev:
    r += 1
    rm.cell(row=r, column=1, value='What the live site answered, business area by business area').font = SUB_FONT
    r += 1
    r = line(r, None, None,
             'Every page the software can answer was requested from the live site and the answer recorded. '
             'Two different counts are given, because they answer two different questions. "Answered '
             'correctly" counts a page that worked — whether it returned information or properly refused '
             'someone not entitled to see it. "Showed real information" counts only the pages that actually '
             'had something on them; the difference is pages that work but have no example records loaded.')
    hdr2 = r
    for i, t in enumerate(['Business area', 'Answered correctly', 'Showed real information', 'Pages checked'], start=1):
        c = rm.cell(row=hdr2, column=i, value=t)
        c.font = HEAD_FONT; c.fill = HEAD_FILL
        c.alignment = Alignment(vertical='center', wrap_text=True)
    rm.column_dimensions['D'].width = 14
    rm.row_dimensions[hdr2].height = 30
    r += 1
    first_data = r
    for a in area_ev:
        cv = content_ev.get(a['code'], {})
        rm.cell(row=r, column=1, value=a['name']).font = BODY
        rm.cell(row=r, column=2, value=a['served']).font = BODY
        rm.cell(row=r, column=3, value=cv.get('content', 'not measured')).font = BODY
        rm.cell(row=r, column=4, value=a['total']).font = BODY
        shown = cv.get('content')
        for col in (1, 2, 3, 4):
            cell = rm.cell(row=r, column=col)
            cell.border = BOX; cell.alignment = BODY_WRAP
        rm.cell(row=r, column=2).fill = GREEN if a['served'] == a['total'] else AMBER
        if isinstance(shown, int):
            share = shown / a['total'] if a['total'] else 0
            rm.cell(row=r, column=3).fill = GREEN if share >= 0.6 else (AMBER if shown else GREY)
        r += 1
    rm.cell(row=r, column=1, value='All business areas').font = Font(name=ARIAL, size=10, bold=True)
    for col, letter in ((2, 'B'), (3, 'C'), (4, 'D')):
        c = rm.cell(row=r, column=col, value=f'=SUM({letter}{first_data}:{letter}{r - 1})')
        c.font = Font(name=ARIAL, size=10, bold=True); c.border = BOX; c.number_format = '#,##0'
    rm.cell(row=r, column=1).border = BOX
    r += 2

rm.sheet_view.showGridLines = False

wb.save(OUT)
print('wrote', OUT)
print(f'sheets: Read me first | Logins and what they do ({n_log}) | All 434 features ({n_feat}) | Malawi Post requirements ({n_req})')
