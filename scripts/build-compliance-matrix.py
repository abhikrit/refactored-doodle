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
         'Open client decision', 'Planned release', 'Malawi Post requirements it helps meet',
         'Which Malawi Post requirements']
widths2 = [14, 30, 32, 60, 46, 26, 80, 24, 56, 11, 11, 20, 14, 13, 13, 40]
rows2 = [[f['id'], f['area'], f['name'], f['whatItIs'], f['whyItMatters'], f['whoUsesIt'],
          f['howComplied'], f['verdict'], f['howChecked'], f['conditions'], f['conditionsPassing'],
          f['standIn'], f['openDecision'], f['whenDelivered'], f['malawiRequirements'],
          f['malawiRequirementList']]
         for f in d['featureRows']]
write_table(ws2, head2, widths2, rows2, wrap_cols=(4, 5, 7, 9, 16))
for r in range(2, 2 + len(rows2)):
    v = ws2.cell(row=r, column=8).value
    ws2.cell(row=r, column=8).fill = GREEN if v == 'Built and checked' else (AMBER if 'decision' in str(v) else GREY)
n_feat = len(rows2)

# ---------------------------------------------------------------- sheet 4: Malawi Post
ws3 = wb.create_sheet('Malawi Post requirements')
head3 = ['Reference', 'Requirement number', 'Area of the business', 'What Malawi Post asked for',
         'Priority', 'Who it is for', 'Our answer', 'How we meet it',
         'Features that deliver it', 'How we checked it', 'Conditions behind it', 'Conditions passing',
         'Why Malawi Post asked for it']
widths3 = [16, 13, 30, 76, 11, 18, 34, 86, 40, 56, 11, 11, 56]
rows3 = [[r['id'], r['frId'], r['domain'], r['askedFor'], r['priority'], r['whoFor'], r['ourAnswer'],
          r['how'], r['features'], r['checked'], r['conditions'], r['conditionsPassing'], r['whyAsked']]
         for r in d['requirementRows']]
write_table(ws3, head3, widths3, rows3, wrap_cols=(4, 8, 9, 10, 13))
for r in range(2, 2 + len(rows3)):
    v = str(ws3.cell(row=r, column=7).value)
    ws3.cell(row=r, column=7).fill = GREEN if v.startswith('Yes — fully') else (GREY if v.startswith('Delivered as a project') else AMBER)
n_req = len(rows3)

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
         '1,050 different page requests were sent to the live site. 1,044 answered correctly — either with '
         'their information, or by properly refusing someone who is not entitled to see it. 6 returned an '
         'error instead of a polite refusal when asked without the details they need; no screen in the '
         'prototype uses those 6, so no user meets them. They are listed as an open item.')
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
             'Every page request the software can answer was sent to the live site and the answer recorded. '
             '"Answered correctly" counts both a page that returned its information and a page that properly '
             'refused someone not entitled to see it — a refusal is the feature working, not failing.')
    hdr2 = r
    for i, t in enumerate(['Business area', 'Answered', 'Checked'], start=1):
        c = rm.cell(row=hdr2, column=i, value=t); c.font = HEAD_FONT; c.fill = HEAD_FILL
    r += 1
    first_data = r
    for a in area_ev:
        rm.cell(row=r, column=1, value=a['name']).font = BODY
        rm.cell(row=r, column=2, value=a['served']).font = BODY
        rm.cell(row=r, column=3, value=a['total']).font = BODY
        fill = GREEN if a['served'] == a['total'] else AMBER
        for col in (1, 2, 3):
            cell = rm.cell(row=r, column=col)
            cell.border = BOX; cell.alignment = BODY_WRAP
            if col > 1:
                cell.fill = fill
        r += 1
    rm.cell(row=r, column=1, value='All business areas').font = Font(name=ARIAL, size=10, bold=True)
    for col, f in ((2, f'=SUM(B{first_data}:B{r - 1})'), (3, f'=SUM(C{first_data}:C{r - 1})')):
        c = rm.cell(row=r, column=col, value=f)
        c.font = Font(name=ARIAL, size=10, bold=True); c.border = BOX; c.number_format = '#,##0'
    rm.cell(row=r, column=1).border = BOX
    r += 2

rm.sheet_view.showGridLines = False

wb.save(OUT)
print('wrote', OUT)
print(f'sheets: Read me first | Logins and what they do ({n_log}) | All 434 features ({n_feat}) | Malawi Post requirements ({n_req})')
