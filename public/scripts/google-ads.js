/**
 * What your Google ads cost, sent to FrondSight once a day.
 *
 * In Google Ads, open Tools, Bulk actions, Scripts, and paste this into a new script. When you copied it from Settings in
 * FrondSight, the two lines below are filled in. Choose Preview, which sends the costs for the first time, and let the script
 * run daily. It reads what campaigns cost and changes nothing in them.
 */

// The address of your FrondSight.
const FRONDSIGHT = 'https://analytics.example.com';

// A key that can send ad spend and nothing else, from Settings in FrondSight. Everybody who can open this script can read it.
const WRITE_KEY = 'fs_write_...';

// How many days to send each time. A day that was sent before is replaced, so late corrections come along.
const DAYS = 30;

// To bring in older days, put the first one here, such as '2026-01-01', run the script once, and empty it again.
// Google keeps the days of the last 37 months.
const FIRST_DAY = '';

// Only for a manager account. The accounts to send, each with the key of its own site, or '' for the key above.
// Left empty, the script stops and lists the accounts, ready to be copied here.
const ACCOUNTS = {
  // '123-456-7890': '',
};

// Only for an account in a currency that your site does not count: what one unit is worth in the currency of the site.
const RATES = {
  // USD: 9.42,
};

const DAY = 24 * 60 * 60 * 1000;
const STARTED = Date.now();

function main() {
  if (FIRST_DAY && !/^\d{4}-\d\d-\d\d$/.test(FIRST_DAY)) throw new Error(`"${FIRST_DAY}" is not a day. Write FIRST_DAY as 2026-01-01.`);
  if (!isManager()) return sendAccount(WRITE_KEY);

  const wanted = Object.keys(ACCOUNTS);
  if (!wanted.length) {
    const lines = [];
    for (const account of AdsManagerApp.accounts().withLimit(200).get()) {
      lines.push(`  '${account.getCustomerId()}': '', // ${account.getName() || 'no name'}`);
    }
    throw new Error('This is a manager account. Write the accounts to send in ACCOUNTS. Each of them goes to the site of its key:\n' + lines.join('\n'));
  }

  const problems = [];
  const found = [];
  for (const account of AdsManagerApp.accounts().withIds(wanted).get()) {
    const id = account.getCustomerId();
    found.push(digits(id));
    // Google stops a script after 30 minutes.
    if (Date.now() - STARTED > 25 * 60 * 1000) {
      problems.push(`${id}: not sent, because the time was up. Move half of the accounts to a second script.`);
      continue;
    }
    try {
      AdsManagerApp.select(account);
      sendAccount(ACCOUNTS[wanted.find((one) => digits(one) === digits(id))] || WRITE_KEY);
    } catch (error) {
      problems.push(`${id}: ${error.message || error}`);
    }
  }
  for (const id of wanted) {
    if (!found.includes(digits(id))) problems.push(`${id}: not found under this manager account, or closed.`);
  }
  // An error marks the run as failed in the script history. What was sent stays sent.
  if (problems.length) throw new Error(problems.join('\n'));
}

/** In a single account there is no AdsManagerApp. */
function isManager() {
  try {
    return typeof AdsManagerApp !== 'undefined' && AdsManagerApp.accounts().withLimit(1).get().hasNext();
  } catch (error) {
    return false;
  }
}

function sendAccount(key) {
  const account = AdsApp.currentAccount();
  const currency = account.getCurrencyCode();
  // Days begin and end in the time zone of the account. The last one is yesterday, because today is not over.
  const today = Date.parse(Utilities.formatDate(new Date(), account.getTimeZone(), 'yyyy-MM-dd') + 'T00:00:00Z');
  const recent = dayOf(today - DAYS * DAY);
  const first = FIRST_DAY && FIRST_DAY < recent ? FIRST_DAY : recent;
  const last = dayOf(today - DAY);

  const campaigns = {};
  const found = AdsApp.search(
      'SELECT campaign.id, campaign.name, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks FROM campaign ' +
      `WHERE segments.date BETWEEN '${first}' AND '${last}'`);
  for (const row of found) {
    const id = String(row.campaign.id);
    if (!campaigns[id]) campaigns[id] = { name: row.campaign.name, days: {} };
    campaigns[id].days[row.segments.date] = {
      cost: Number(row.metrics.costMicros || 0) / 1000000,
      impressions: Number(row.metrics.impressions || 0),
      clicks: Number(row.metrics.clicks || 0),
    };
  }

  const rate = RATES[currency];
  const rows = [];
  let total = 0;
  for (const id of Object.keys(campaigns)) {
    for (let at = Date.parse(first + 'T00:00:00Z'); at < today; at += DAY) {
      const date = dayOf(at);
      const day = campaigns[id].days[date] || { cost: 0, impressions: 0, clicks: 0 };
      total += day.cost;
      // Google leaves out the days on which nothing happened. A recent one is sent as 0, in case it had a cost when it was sent before.
      if (date < recent && !day.cost && !day.impressions && !day.clicks) continue;
      const row = {
        date: date, source: 'google', campaign: campaigns[id].name, campaignId: id,
        amount: Math.round(day.cost * (rate || 1) * 100) / 100, impressions: day.impressions, clicks: day.clicks,
      };
      if (!rate) row.currency = currency;
      rows.push(row);
    }
  }

  send(key, rows);
  console.log(`${account.getCustomerId()}: ${first} to ${last}, ${Object.keys(campaigns).length} campaigns, ${total.toFixed(2)} ${currency}`);
}

/** FrondSight takes 1,000 rows and 1 MB at a time. With nothing to send, an empty list says that the script still runs. */
function send(key, rows) {
  let size = 1000;
  let at = 0;
  do {
    const part = rows.slice(at, at + size);
    // Letters outside English go as codes, so nothing on the way can change them, and every sign is one byte.
    const body = JSON.stringify({ source: 'google', rows: part })
        .replace(/[\u0080-\uffff]/g, (sign) => '\\u' + ('000' + sign.charCodeAt(0).toString(16)).slice(-4));
    if (body.length > 900000 && size > 1) {
      size = size >> 1;
      continue;
    }
    post(key, body, part.length);
    at += size;
  } while (at < rows.length);
}

function post(key, body, count) {
  if (/\.\.\.$/.test(key)) throw new Error('There is no key in this script yet. Copy the script from Settings in FrondSight, which fills it in.');
  const request = {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + key },
    payload: body,
    muteHttpExceptions: true,
    followRedirects: false,
  };
  for (let attempt = 1; ; attempt++) {
    let status = 0;
    let text = '';
    let place = '';
    try {
      const response = UrlFetchApp.fetch(FRONDSIGHT.replace(/\/+$/, '') + '/api/v1/spend', request);
      status = response.getResponseCode();
      text = response.getContentText();
      place = response.getHeaders().Location || response.getHeaders().location || '';
    } catch (error) {
      text = String(error.message || error);
    }
    if ((status === 0 || status === 429 || status >= 500) && attempt < 5) {
      Utilities.sleep(attempt * 10000);
      continue;
    }
    if (status === 0) throw new Error(`FrondSight could not be reached at ${FRONDSIGHT}. ${text}`);
    if (status >= 300 && status < 400) throw new Error(`${FRONDSIGHT} leads to ${place}. Put the address it leads to in this script.`);
    let answer = null;
    try {
      answer = JSON.parse(text);
    } catch (error) {
      // Not from FrondSight. Said below.
    }
    if (answer && typeof answer.error === 'string') throw new Error(answer.error);
    if (!answer || typeof answer.saved !== 'number') {
      throw new Error(`${FRONDSIGHT} answered with status ${status}, ` +
          (status >= 500 ? 'also after some waiting. The next run tries again.' : 'and not as FrondSight does. Check the address.'));
    }
    const refused = answer.errors || [];
    if (refused.length) {
      throw new Error(`FrondSight refused ${refused.length === 100 ? '100 or more' : refused.length} of ${count} rows. The first one, because: ${refused[0].error}` +
          (/counts in/.test(refused[0].error) ? ' Or write a rate in RATES, in this script.' : ''));
    }
    return;
  }
}

function dayOf(time) {
  return new Date(time).toISOString().slice(0, 10);
}

function digits(id) {
  return String(id).replace(/\D/g, '');
}
