// PRD-PLT-011 Time zone and formats, PRD-PLT-012 Fiscal calendar for reporting.
//
// Spec: docs/prd/modules/PRD-PLT.md sections 7.11 and 7.12; section 9 (new settings class
// FiscalCalendarSettings); section 10.2.
//
// Native pieces: DateTimeSettings.DefaultStoreTimeZoneId and .AllowCustomersToSetTimeZone
// (Nop.Services/Helpers), Language.LanguageCulture, and the native GenericAttribute that keeps a
// customer's own time zone. The fiscal calendar is a new settings class, client layer, and the
// PLT fiscal-calendar service is the only place reports get periods from.

import { repository } from '../../../core/repository.js';
import { getSettingAsync, saveSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';

const attributeRepo = () => repository('GenericAttribute');

export const MANAGE_SETTINGS = 'Configuration.ManageSettings';

/** The two fields of the new FiscalCalendarSettings class (section 9). */
export const FISCAL_SETTING_KEYS = {
  month: 'fiscalcalendarsettings.fiscalyearstartmonth',
  day: 'fiscalcalendarsettings.fiscalyearstartday',
};

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ------------------------------------------------- PRD-PLT-011 time zone and formats ------- */

export async function timeZoneSettingsAsync({ storeId = 1 } = {}) {
  return {
    defaultStoreTimeZoneId: await getSettingAsync('datetimesettings.defaultstoretimezoneid', storeId, null),
    allowCustomersToSetTimeZone: await getSettingAsync('datetimesettings.allowcustomerstosettimezone', storeId, false),
    settingsClass: 'DateTimeSettings (Nop.Services/Helpers)',
  };
}

const customerTimeZoneAsync = async (customerId) => {
  if (!customerId) return null;
  const row = await attributeRepo().getOneAsync(
    (a) => Number(a.entityId) === Number(customerId) && a.keyGroup === 'Customer' && a.key === 'TimeZoneId',
  );
  return row?.value ?? null;
};

/**
 * AC-PLT-011-01-01: an order is stored in UTC and shown in admin and storefront in the store time
 * zone, or the customer's own time zone when DateTimeSettings.AllowCustomersToSetTimeZone is on.
 */
export async function displayDateAsync({
  utc, storeId = 1, customerId = null, surface = 'admin',
}) {
  const settings = await timeZoneSettingsAsync({ storeId });
  const customerZone = settings.allowCustomersToSetTimeZone === true
    ? await customerTimeZoneAsync(customerId)
    : null;
  const zone = customerZone ?? settings.defaultStoreTimeZoneId;
  if (!zone) {
    return {
      ok: false,
      storedUtc: utc,
      message: 'No store time zone is configured.',
      _notStatedInSource: 'datetimesettings.defaultstoretimezoneid - "Not stated" for both clients in PRD-PLT section 10.2; the client pack states it',
    };
  }
  let text;
  try {
    text = new Date(utc).toLocaleString('en-GB', { timeZone: zone });
  } catch {
    return { ok: false, storedUtc: utc, message: `${zone} is not a time zone this runtime knows` };
  }
  return {
    ok: true,
    storedUtc: utc,
    storedIn: 'UTC',
    shownIn: zone,
    usedCustomerTimeZone: Boolean(customerZone),
    surface,
    text,
  };
}

export async function setCustomerTimeZoneAsync({
  customerId, timeZoneId, storeId = 1,
}) {
  const settings = await timeZoneSettingsAsync({ storeId });
  if (settings.allowCustomersToSetTimeZone !== true) {
    return {
      ok: false,
      refused: true,
      message: 'DateTimeSettings.AllowCustomersToSetTimeZone is off, so a customer cannot set a time zone.',
    };
  }
  const existing = await attributeRepo().getOneAsync(
    (a) => Number(a.entityId) === Number(customerId) && a.keyGroup === 'Customer' && a.key === 'TimeZoneId',
  );
  const row = existing
    ? await attributeRepo().updateAsync({ ...existing, value: timeZoneId })
    : await attributeRepo().insertAsync({
      entityId: customerId, keyGroup: 'Customer', key: 'TimeZoneId', value: timeZoneId, storeId: 0,
    });
  return { ok: true, attribute: row, keptIn: 'GenericAttribute' };
}

/**
 * AC-PLT-011-01-02: dates and numbers follow the culture of the selected language
 * (Language.LanguageCulture).
 */
export async function formatForLanguageAsync({
  languageId, date = null, number = null,
}) {
  const language = await repository('Language').getByIdAsync(languageId);
  if (!language) return { ok: false, message: `no language ${languageId}` };
  const culture = language.languageCulture ?? language.culture ?? null;
  if (!culture) {
    return {
      ok: false,
      message: `language ${language.name} has no LanguageCulture`,
      _notStatedInSource: 'Language.LanguageCulture is stated per language in the pack',
    };
  }
  const out = { ok: true, languageId, languageCulture: culture };
  if (date !== null) {
    out.date = new Intl.DateTimeFormat(culture, { dateStyle: 'short' }).format(new Date(date));
  }
  if (number !== null) out.number = new Intl.NumberFormat(culture).format(Number(number));
  return out;
}

/* ------------------------------------------- PRD-PLT-012 the fiscal calendar --------------- */

export async function fiscalSettingsAsync({ storeId = 1 } = {}) {
  const month = await getSettingAsync(FISCAL_SETTING_KEYS.month, storeId, null);
  const day = await getSettingAsync(FISCAL_SETTING_KEYS.day, storeId, null);
  return {
    fiscalYearStartMonth: month,
    fiscalYearStartDay: day,
    settingsClass: 'FiscalCalendarSettings (new, client layer)',
    configured: month !== null && day !== null,
    ...(month === null || day === null
      ? { _notStatedInSource: 'fiscalcalendarsettings.fiscalyearstartmonth and .fiscalyearstartday - "Not stated" for both clients in PRD-PLT section 10.2' }
      : {}),
  };
}

/** The fiscal-year start is a client setting; a change is a controlled change (PLT-004). */
export async function setFiscalYearStartAsync({
  month, day, customer = null, storeId = 1, throughChangeControl = true,
}) {
  if (!await authorizeAsync(MANAGE_SETTINGS, customer)) return denied(MANAGE_SETTINGS);
  if (!(Number(month) >= 1 && Number(month) <= 12)) return { ok: false, message: 'the month is 1 to 12' };
  if (!(Number(day) >= 1 && Number(day) <= 31)) return { ok: false, message: 'the day is 1 to 31' };
  const before = await fiscalSettingsAsync({ storeId });
  if (throughChangeControl) {
    // AC-PLT-012-01-02: the change is in the configuration history, because the fiscal keys are
    // written through the PLT-004 change control like every other controlled setting.
    const { saveSettingThroughControlAsync } = await import('./change-control.js');
    const results = [];
    for (const [key, value] of [[FISCAL_SETTING_KEYS.month, Number(month)], [FISCAL_SETTING_KEYS.day, Number(day)]]) {
      results.push(await saveSettingThroughControlAsync({
        key, value, storeId, actor: customer, reason: 'fiscal-year start changed',
      }));
    }
    return {
      ok: results.every((r) => r.ok !== false),
      before,
      after: await fiscalSettingsAsync({ storeId }),
      changeSets: results.map((r) => r.changeSet?.id ?? r.changeSetId ?? null),
      results,
      recordedIn: 'the configuration history (PLT-004)',
    };
  }
  await saveSettingAsync(FISCAL_SETTING_KEYS.month, Number(month), storeId, 'fiscal calendar');
  await saveSettingAsync(FISCAL_SETTING_KEYS.day, Number(day), storeId, 'fiscal calendar');
  return { ok: true, before, after: await fiscalSettingsAsync({ storeId }) };
}

const pad = (n) => String(n).padStart(2, '0');

/**
 * AC-PLT-012-01-01: periods start on the configured date in the store time zone, and each order
 * date falls in exactly one period. The service is the only source of fiscal periods for reports.
 */
export async function fiscalPeriodsAsync({
  fromUtc, toUtc, granularity = 'year', storeId = 1,
}) {
  const settings = await fiscalSettingsAsync({ storeId });
  if (!settings.configured) {
    return {
      ok: false,
      message: 'The fiscal-year start is not configured; no period can be produced.',
      _notStatedInSource: settings._notStatedInSource,
    };
  }
  const zone = (await timeZoneSettingsAsync({ storeId })).defaultStoreTimeZoneId;
  if (!zone) return { ok: false, message: 'No store time zone is configured.' };
  const month = Number(settings.fiscalYearStartMonth);
  const day = Number(settings.fiscalYearStartDay);
  const from = new Date(fromUtc);
  const to = new Date(toUtc);
  const periods = [];
  let year = from.getUTCFullYear() - 1;
  while (year <= to.getUTCFullYear() + 1) {
    const start = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
    const end = new Date(Date.UTC(year + 1, month - 1, day, 0, 0, 0));
    if (end > from && start <= to) {
      const label = month === 1 && day === 1
        ? `FY${year}`
        : `FY${year}/${String(year + 1).slice(2)}`;
      if (granularity === 'quarter') {
        for (let q = 0; q < 4; q += 1) {
          const qStart = new Date(Date.UTC(year, month - 1 + q * 3, day, 0, 0, 0));
          const qEnd = new Date(Date.UTC(year, month - 1 + (q + 1) * 3, day, 0, 0, 0));
          periods.push({
            label: `${label} Q${q + 1}`,
            startUtc: qStart.toISOString(),
            endUtc: qEnd.toISOString(),
            startsOn: `${pad(qStart.getUTCDate())}-${pad(qStart.getUTCMonth() + 1)}`,
            timeZone: zone,
          });
        }
      } else {
        periods.push({
          label,
          startUtc: start.toISOString(),
          endUtc: end.toISOString(),
          startsOn: `${pad(day)}-${pad(month)}`,
          timeZone: zone,
        });
      }
    }
    year += 1;
  }
  return {
    ok: true,
    granularity,
    fiscalYearStart: { month, day },
    timeZone: zone,
    periods,
    service: 'the PLT fiscal-calendar service',
  };
}

/** Which period a single date falls in: exactly one, by construction (AC-PLT-012-01-01). */
export async function periodForAsync({ dateUtc, granularity = 'year', storeId = 1 }) {
  const all = await fiscalPeriodsAsync({
    fromUtc: dateUtc, toUtc: dateUtc, granularity, storeId,
  });
  if (all.ok !== true) return all;
  const at = new Date(dateUtc).getTime();
  const matches = all.periods.filter(
    (p) => new Date(p.startUtc).getTime() <= at && at < new Date(p.endUtc).getTime(),
  );
  return {
    ok: matches.length === 1,
    dateUtc,
    period: matches[0] ?? null,
    matches: matches.length,
    granularity,
  };
}

/**
 * AC-PLT-012-01-02: past figures are regrouped by the new periods when a report is rerun - the
 * report groups by the service, never by a stored period.
 */
export async function regroupAsync({
  rows = [], granularity = 'year', storeId = 1, dateField = 'createdOnUtc', amountField = 'orderTotal',
}) {
  const dates = rows.map((r) => r[dateField]).filter(Boolean).sort();
  if (dates.length === 0) return { ok: true, groups: [], rows: 0 };
  const periods = await fiscalPeriodsAsync({
    fromUtc: dates[0], toUtc: dates[dates.length - 1], granularity, storeId,
  });
  if (periods.ok !== true) return periods;
  const groups = periods.periods.map((p) => {
    const inPeriod = rows.filter((r) => {
      const at = new Date(r[dateField]).getTime();
      return new Date(p.startUtc).getTime() <= at && at < new Date(p.endUtc).getTime();
    });
    return {
      label: p.label,
      startUtc: p.startUtc,
      endUtc: p.endUtc,
      rows: inPeriod.length,
      total: Number(inPeriod.reduce((sum, r) => sum + Number(r[amountField] ?? 0), 0).toFixed(2)),
    };
  }).filter((g) => g.rows > 0);
  return {
    ok: true,
    granularity,
    groups,
    rows: rows.length,
    groupedBy: 'the PLT fiscal-calendar service, so a change of the fiscal-year start regroups past figures',
  };
}
