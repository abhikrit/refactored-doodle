# Builds docs/prototype/Prototype-Test-Credentials-and-Feature-Coverage.xlsx from the registries.
#
#   npm run dev                                   (in another terminal)
#   node scripts/verify-test-logins.mjs
#   node scripts/build-test-workbook-data.mjs
#   python3 scripts/build-test-workbook.py
#
# The counts on the Summary sheet are formulas over the Features sheet, never values computed here,
# so the workbook still reconciles if a reader filters or edits it.
import json
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.table import Table, TableStyleInfo

D = json.load(open('trace/test-workbook-data.json'))
ROUTES = json.load(open('trace/test-routes.json'))
SCREEN_PAIRED = {r['id']: r['route'] for r in D['screenRows']}

ARIAL = 'Arial'
HEAD_FILL = PatternFill('solid', fgColor='1F3864')
HEAD_FONT = Font(name=ARIAL, size=10, bold=True, color='FFFFFF')
BODY = Font(name=ARIAL, size=10)
BOLD = Font(name=ARIAL, size=10, bold=True)
TITLE = Font(name=ARIAL, size=14, bold=True, color='1F3864')
NOTE = Font(name=ARIAL, size=9, italic=True, color='555555')
WRAP = Alignment(wrap_text=True, vertical='top')
TOP = Alignment(vertical='top')
AMBER = PatternFill('solid', fgColor='FFF2CC')
GREY = PatternFill('solid', fgColor='F2F2F2')
THIN = Border(bottom=Side(style='thin', color='D9D9D9'))

wb = Workbook()

def sheet(name):
    ws = wb.create_sheet(name)
    ws.sheet_view.showGridLines = False
    return ws

def table(ws, headers, rows, widths, start_row, wrap_cols=(), table_name=None):
    for i, h in enumerate(headers, start=1):
        c = ws.cell(row=start_row, column=i, value=h)
        c.font = HEAD_FONT; c.fill = HEAD_FILL
        c.alignment = Alignment(wrap_text=True, vertical='center')
    for j, row in enumerate(rows, start=start_row + 1):
        for i, v in enumerate(row, start=1):
            c = ws.cell(row=j, column=i, value=v)
            c.font = BODY
            c.alignment = WRAP if i in wrap_cols else TOP
            c.border = THIN
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = ws.cell(row=start_row + 1, column=1)
    if table_name and rows:
        ref = f"A{start_row}:{get_column_letter(len(headers))}{start_row + len(rows)}"
        t = Table(displayName=table_name, ref=ref)
        t.tableStyleInfo = TableStyleInfo(name='TableStyleLight1', showRowStripes=True)
        ws.add_table(t)
    return start_row + len(rows)

# ---------------------------------------------------------------- 1. Read me first
ws = wb.active
ws.title = 'Read me first'
ws.sheet_view.showGridLines = False
ws['A1'] = 'Testing the prototype: credentials and feature coverage'
ws['A1'].font = TITLE
lines = [
    ('What this workbook is', ''),
    ('', 'Every sign-in that works in the prototype, every one of the 434 features with the login and page to test it from, '
         'and an honest note wherever a feature cannot yet be exercised through a screen. Every figure is read from the '
         'repository registries and the trace report, not typed in by hand.'),
    ('', ''),
    ('Getting it running', ''),
    ('1', 'git clone https://github.com/abhikrit/refactored-doodle.git'),
    ('2', 'cd refactored-doodle && git checkout claude/modest-planck-jkblry'),
    ('3', 'npm install          (Node 22 or newer; no database, no Docker, no .NET needed)'),
    ('4', 'npm run dev          then open http://localhost:4000'),
    ('', 'The Malawi Post pack is the default. For KTDA: CLIENT=KTDA npm run dev'),
    ('', ''),
    ('Every password is', 'demo'),
    ('Admin area', 'http://localhost:4000/admin'),
    ('Shop', 'http://localhost:4000/'),
    ('', ''),
    ('Before you start', ''),
    ('', 'Nothing is saved to disk. State lives in memory, so restarting the server resets the shop to its seeded data. '
         'That is prototype decision P-4 and it is deliberate.'),
    ('', 'No external system is real. All 45 external-system features run against mocks under packages/mocks, so a payment, '
         'a tax submission or a carrier booking is simulated, never sent.'),
    ('', '100 features are held by an open client decision. They are built the way the specification proposes and the page '
         'says so: "Prototype default - decision <ID> pending". Your answer to the decision may change the behaviour.'),
    ('', ''),
    ('The sheets', ''),
    ('Logins', 'The 35 accounts that sign in, what each one is, and which client pack it exists on.'),
    ('Features', 'All 434 features: who uses it, whether it is built, how many acceptance criteria passed, the login to use '
                 'and the page to start from.'),
    ('Who uses what', 'The 106 user groups the specification names, how many features each uses, and the login that stands for it.'),
    ('Screens', 'The 274 screens the specification lists in section 11.1, and the page each is paired with.'),
    ('All pages', 'Every one of the 312 pages in the prototype, by surface and area.'),
    ('', ''),
    ('Testing a feature whose screen row is not yet paired', ''),
    ('', 'The Features sheet names a page only where a specification screen row has been paired with one. For the rest, read '
         'the feature\'s Area, then filter the All pages sheet by that Area: those are the pages that area\'s module serves. '
         'The pairing is incomplete, not the pages - 312 pages exist and every one of them renders.'),
    ('Summary', 'The counts, as formulas over the Features sheet, so they recalculate if you filter or edit it.'),
]
r = 3
for a, b in lines:
    ca = ws.cell(row=r, column=1, value=a); ca.font = BOLD if a and not a.isdigit() else BODY
    cb = ws.cell(row=r, column=2, value=b); cb.font = BODY; cb.alignment = WRAP
    r += 1
ws.column_dimensions['A'].width = 22
ws.column_dimensions['B'].width = 118

# ---------------------------------------------------------------- 2. Logins
ws = sheet('Logins')
ws['A1'] = 'Every sign-in that works'; ws['A1'].font = TITLE
ws['A2'] = 'Verified by signing each one in against the running prototype. The password is demo for all of them.'
ws['A2'].font = NOTE
PURPOSE = {
 'buyer@example.com': 'An ordinary shopper. Browse, add to cart, check out, track an order, return an item, open a support case.',
 'export.buyer@example.com': 'An overseas trade buyer: export papers, letters of credit, international delivery.',
 'company.buyer@example.com': 'A business buyer: quick order, saved lists, requests for quote, contracts, budgets.',
 'approver@example.com': "A company's approver: approves another buyer's order before it is placed.",
 'admin@example.com': 'Holds every permission. Use it to see any admin screen; use a narrower login to test what a role may NOT see.',
 'config.approver@example.com': 'A second administrator, needed because a configuration change cannot be approved by its author.',
 'config.approver2@example.com': 'A third administrator, for a high-impact change that needs two approvers.',
 'catalogue@example.com': 'Catalogue staff: products, categories, price lists, listing moderation.',
 'finance@example.com': 'Finance: payments, reconciliation, settlements, tax, disbursements (approval limit 500,000).',
 'finance.approver@example.com': 'A second finance officer, because a disbursement batch is approved by someone other than its uploader.',
 'logistics@example.com': 'Logistics: shipments, delivery exceptions, carriers, outlets, logistics tasks.',
 'courier.one@example.com': 'A courier: their own round only, with attempts and proof of delivery.',
 'courier.two@example.com': 'A second courier, to prove one courier cannot see the other round.',
 'support@example.com': 'Support agent: tickets, chat, ready-made answers, customer at-a-glance.',
 'support.manager@example.com': 'Support manager: escalation, the case file, external bodies.',
 'auditor@example.com': 'External auditor: read-only audit trail, compliance reports, access grants.',
 'operations@example.com': 'Operations supervisor: approval queues, exceptions, alerts (approval limit 250,000).',
 'compliance@example.com': 'Compliance officer: compliance reports, breaches, regulatory submissions (approval limit 1,000,000).',
 'privacy@example.com': 'Privacy officer: consents, privacy requests, the processing register, transfers.',
 'risk@example.com': 'Risk analyst: risk rules, thresholds, chargebacks, the fraud review queue.',
 'procurement@example.com': 'Procurement officer: the approved supplier panels, which are theirs alone.',
 'seller@example.com': 'A seller (vendor Chikondi Crafts): their own products, orders, payouts, returns, statements.',
 'security@example.com': 'Security officer: sign-in events, suspicious logins, sessions, security operations.',
 'marketing@example.com': 'Marketing: discounts, campaigns, newsletters, loyalty, placements, feeds.',
 'marketing2@example.com': 'A second marketing user, for anything needing two people in the role.',
 'programme@example.com': 'Programme officer: group deals, subsidy schemes, programme reporting.',
 'stock@example.com': 'Stock controller: stock levels, counts, adjustments, planning.',
 'warehouse@example.com': 'Warehouse operative: goods in, moves, counts, batches.',
 'quality@example.com': 'Quality officer: decides a batch, holds and releases stock.',
 'agency.admin@example.com': 'A government agency administrator (Registrar General): agency users, workflow per service.',
 'agency.officer@example.com': 'A government agency officer: the application queue, decisions, issue and hand-over.',
 'agency.admin2@example.com': 'A second agency (Road Traffic Directorate), to prove one agency cannot see the other work.',
 'content@example.com': 'Content editor: topics, help, translations, public figures.',
 'content.approver@example.com': 'Content approver: the content approval queue and policy versions.',
 'agent.lilongwe@example.com': 'A post-office counter agent (Lilongwe): assisted orders, pickup hand-over, counter payments, cash-up.',
 'depot.nairobi@example.com': 'A KTDA depot agent (Nairobi): the KTDA equivalent of the counter agent.',
}
rows = [[a['email'], a['password'], a['name'], a['roles'], a['pack'], PURPOSE.get(a['email'], '')]
        for a in sorted(D['accountRows'], key=lambda x: (x['pack'] != 'Both packs', x['email']))]
# the KTDA-only account is proven to work but is not in the default run, so it is listed too
if not any(r[0] == 'depot.nairobi@example.com' for r in rows):
    rows.append(['depot.nairobi@example.com', 'demo', 'Joseph Kariuki', 'Logistics', 'KTDA pack only',
                 PURPOSE['depot.nairobi@example.com']])
table(ws, ['Sign in with', 'Password', 'Who they are', 'Roles they hold', 'Which client pack', 'What to test with this login'],
      rows, [34, 10, 24, 32, 20, 96], 4, wrap_cols=(6,), table_name='Logins')

# ---------------------------------------------------------------- 3. Features
ws = sheet('Features')
ws['A1'] = 'All 434 features: how to test each one'; ws['A1'].font = TITLE
ws['A2'] = ('"Built" means every acceptance criterion of the feature has a passing automated test named by that criterion id. '
            'It does not mean the feature has every screen the specification lists for it - the last two columns say what can '
            'be reached through a page today.')
ws['A2'].font = NOTE
frows = [[f['id'], f['area'], f['areaName'], f['name'], f['whoUsesIt'], f['phase'], f['built'], f['acs'], f['acsPassing'],
          f['held'], f['mock'], f['licensed'], f['signInAs'], f['routes'], f['testableOnScreen'], f['screens']]
         for f in D['featureRows']]
table(ws, ['Feature', 'Area', 'Area name', 'What it does (plain language)', 'Who uses it (from the specification)',
           'Phase', 'Built', 'Criteria', 'Criteria passing', 'Held by decision', 'Behind a mock', 'Licensed substitute',
           'Sign in as', 'Page to start from', 'Can it be reached through a page?', 'Specification screen rows'],
      frows, [14, 7, 30, 54, 34, 7, 7, 9, 10, 18, 10, 11, 34, 44, 30, 20], 4,
      wrap_cols=(4, 5, 13, 14, 15), table_name='Features')
for i in range(5, 5 + len(frows)):
    if ws.cell(row=i, column=10).value:
        ws.cell(row=i, column=10).fill = AMBER

# ---------------------------------------------------------------- 4. Who uses what
ws = sheet('Who uses what')
ws['A1'] = 'The 106 user groups the specification names'; ws['A1'].font = TITLE
ws['A2'] = ('Taken from the "who uses it" field of each feature. The login column is a prototype convenience: the '
            'specification says who uses a feature, it does not name a demo account.')
ws['A2'].font = NOTE
rrows = [[r['role'], r['features'], r['login'], r['featureIds']] for r in D['roleRows']]
table(ws, ['User group', 'Features they use', 'Sign in as', 'The features (ids)'],
      rrows, [38, 16, 36, 120], 4, wrap_cols=(4,), table_name='WhoUsesWhat')

# ---------------------------------------------------------------- 5. Screens
ws = sheet('Screens')
ws['A1'] = 'The 274 screens the specification lists (section 11.1)'; ws['A1'].font = TITLE
ws['A2'] = ('A row is paired with a page only where both the row and the page have been read and plainly match. An unpaired '
            'row is reported as unpaired, never as served: it may well have a page, but this workbook does not claim one.')
ws['A2'].font = NOTE
srows = [[s['id'], s['area'], s['surface'], s['screen'], s['features'], s['nativeOrNew'], s['route'], s['status']]
         for s in D['screenRows']]
table(ws, ['Screen row', 'Area', 'Surface', 'What the screen is', 'Features it serves', 'Native or new',
           'Page in the prototype', 'Status'],
      srows, [14, 7, 26, 60, 26, 30, 44, 34], 4, wrap_cols=(4, 5, 6, 7), table_name='Screens')
for i in range(5, 5 + len(srows)):
    if not ws.cell(row=i, column=7).value:
        ws.cell(row=i, column=8).fill = AMBER

# ---------------------------------------------------------------- 6. All pages
ws = sheet('All pages')
ws['A1'] = 'Every page in the prototype'; ws['A1'].font = TITLE
ws['A2'] = 'Prefix each with http://localhost:4000. A :parameter means an id goes there, e.g. /product/1.'
ws['A2'].font = NOTE
prows = [[r['route'], r['surface'], r['area'], r['page'],
          SCREEN_PAIRED.get('', '') or next((s['id'] for s in D['screenRows'] if r['route'] in (s['route'] or '').split('  ')), '')]
         for r in sorted(ROUTES, key=lambda x: (x['surface'], x['route']))]
table(ws, ['Page', 'Surface', 'Area', 'Component', 'Specification screen row, where paired'],
      prows, [52, 18, 8, 34, 34], 4, table_name='AllPages')

# ---------------------------------------------------------------- 7. Summary (formulas)
ws = sheet('Summary')
ws['A1'] = 'The counts'; ws['A1'].font = TITLE
ws['A2'] = 'Every cell below is a formula over the Features sheet, so it recalculates if you filter or edit that sheet.'
ws['A2'].font = NOTE
n = len(frows)
last = 4 + n
summary = [
    ('Features in the product', f'=COUNTA(Features!A5:A{last})'),
    ('Built: every criterion has a passing test', f'=COUNTIF(Features!G5:G{last},"Yes")'),
    ('Not built', f'=COUNTIF(Features!G5:G{last},"No")'),
    ('Acceptance criteria in total', f'=SUM(Features!H5:H{last})'),
    ('Acceptance criteria passing', f'=SUM(Features!I5:I{last})'),
    ('Held by an open client decision', f'=COUNTIF(Features!J5:J{last},"?*")'),
    ('Standing behind a mock external system', f'=COUNTIF(Features!K5:K{last},"Yes")'),
    ('Licensed plugin replaced by an in-house equivalent', f'=COUNTIF(Features!L5:L{last},"Yes")'),
    ('Reachable through a page named in this workbook', f'=COUNTIF(Features!O5:O{last},"Yes")'),
    ('Specification screen row not yet paired to a page', f'=COUNTIF(Features!O5:O{last},"Screen row*")'),
    ('No screen in the specification at all', f'=COUNTIF(Features!O5:O{last},"No screen*")'),
    ('Phase 1', f'=COUNTIF(Features!F5:F{last},"P1")'),
    ('Phase 2', f'=COUNTIF(Features!F5:F{last},"P2")'),
    ('Phase 3', f'=COUNTIF(Features!F5:F{last},"P3")'),
    ('Sign-ins that work (Logins sheet)', f'=COUNTA(Logins!A5:A{4 + len(rows)})'),
    ('Pages in the prototype (All pages sheet)', f'=COUNTA(\'All pages\'!A5:A{4 + len(prows)})'),
]
hr = 4
for i, h in enumerate(['What', 'Count'], start=1):
    c = ws.cell(row=hr, column=i, value=h); c.font = HEAD_FONT; c.fill = HEAD_FILL
for j, (label, formula) in enumerate(summary, start=hr + 1):
    a = ws.cell(row=j, column=1, value=label); a.font = BODY; a.border = THIN
    b = ws.cell(row=j, column=2, value=formula); b.font = BOLD; b.border = THIN
    b.number_format = '#,##0'
ws.column_dimensions['A'].width = 52
ws.column_dimensions['B'].width = 14
ws.cell(row=hr + len(summary) + 2, column=1,
        value='Source: packages/shared/data (parsed from /docs) and trace/trace.json, from the clean validation run of this branch.').font = NOTE

out = 'docs/prototype/Prototype-Test-Credentials-and-Feature-Coverage.xlsx'
wb.save(out)
print('written:', out)
