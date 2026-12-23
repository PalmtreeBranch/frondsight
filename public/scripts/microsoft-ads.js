/**
 * What your Microsoft ads cost, sent to FrondSight once a day.
 *
 * In Microsoft Advertising, open Tools, Bulk actions, Scripts, choose Create script, and paste this. When you copied it from
 * Settings in FrondSight, the two lines below are filled in. Save it, choose Preview and then Run script now, which sends the
 * costs for the first time, and create a daily schedule. It reads what campaigns cost and changes nothing in them.
 */

// The address of your FrondSight.
var FRONDSIGHT = 'https://analytics.example.com';

// A key that can send ad spend and nothing else, from Settings in FrondSight.
var WRITE_KEY = 'fs_write_...';

// How many days to send each time. A day that was sent before is replaced, so late corrections come along.
var DAYS = 30;

// To bring in older days, put the first one here, such as '2026-10-01', run the script once, and empty it again.
// Every day is asked for by itself, so take a few months at a time.
var FIRST_DAY = '';

// Only for a script made in the summary of all accounts. The accounts to send, each with the key of its own site, or '' for
// the key above. Left empty, the script stops and lists the accounts, ready to be copied here.
var ACCOUNTS = {
  // '123456789': '',
};

// Only for an account in a currency that your site does not count: what one unit is worth in the currency of the site.
var RATES = {
  // USD: 9.42,
};

var DAY = 24 * 60 * 60 * 1000;
var STARTED = Date.now();

function main() {
  if (FIRST_DAY && !/^\d{4}-\d\d-\d\d$/.test(FIRST_DAY)) throw new Error('"' + FIRST_DAY + '" is not a day. Write FIRST_DAY as 2026-10-01.');
  var accounts = managed();
  if (!accounts) return sendAccount(WRITE_KEY);

  var wanted = Object.keys(ACCOUNTS);
  var found = {};
  var lines = [];
  var problems = [];
  while (accounts.hasNext()) {
    var account = accounts.next();
    var id = String(account.getAccountId());
    if (!wanted.length) lines.push("  '" + id + "': '', // " + account.getAccountNumber() + ' ' + account.getName());
    if (wanted.indexOf(id) < 0) continue;
    found[id] = true;
    // Microsoft stops a script after 30 minutes.
    if (Date.now() - STARTED > 25 * 60 * 1000) {
      problems.push(id + ': not sent, because the time was up. Move half of the accounts to a second script.');
      continue;
    }
    try {
      AccountsApp.select(account);
      sendAccount(ACCOUNTS[id] || WRITE_KEY);
    } catch (error) {
      problems.push(id + ': ' + (error.message || error));
    }
  }
  if (!wanted.length) throw new Error('This script can see several accounts. Write the ones to send in ACCOUNTS. Each of them goes to the site of its key:\n' + lines.slice(0, 200).join('\n'));
  wanted.forEach(function (one) {
    if (!found[one]) problems.push(one + ': not found among the accounts you manage.');
  });
  // An error marks the run as failed. What was sent stays sent.
  if (problems.length) throw new Error(problems.join('\n'));
}

/** The accounts to choose from. AccountsApp is there only when the script was made in the summary of all accounts. */
function managed() {
  try {
    if (typeof AccountsApp === 'undefined') return null;
    var accounts = AccountsApp.accounts().get();
    return accounts.hasNext() ? accounts : null;
  } catch (error) {
    return null;
  }
}

function sendAccount(key) {
  var account = AdsApp.currentAccount();
  var currency = account.getCurrencyCode();
  // Days begin and end in the time zone of the account. The last one is yesterday, because today is not over.
  var today = Date.parse(todayIn(account.getTimeZone()) + 'T00:00:00Z');
  var recent = today - DAYS * DAY;
  var first = FIRST_DAY ? Math.min(Date.parse(FIRST_DAY + 'T00:00:00Z'), recent) : recent;

  // There is no report per day, so every day is asked for by itself. A campaign that two of the lists name is counted once.
  var campaigns = {};
  for (var at = first; at < today; at += DAY) {
    var day = dayOf(at);
    var lists = [AdsApp.campaigns(), AdsApp.shoppingCampaigns(), AdsApp.performanceMaxCampaigns()];
    for (var i = 0; i < lists.length; i++) {
      var iterator = lists[i].forDateRange(day.replace(/-/g, ''), day.replace(/-/g, '')).withCondition('Cost > 0').get();
      while (iterator.hasNext()) {
        var campaign = iterator.next();
        var id = String(campaign.getId());
        var stats = campaign.getStats();
        if (!campaigns[id]) campaigns[id] = { name: campaign.getName(), days: {} };
        campaigns[id].days[day] = { cost: stats.getCost(), impressions: stats.getImpressions(), clicks: stats.getClicks() };
      }
    }
  }

  var rate = RATES[currency];
  var rows = [];
  var total = 0;
  Object.keys(campaigns).forEach(function (id) {
    for (var at = first; at < today; at += DAY) {
      var day = campaigns[id].days[dayOf(at)] || { cost: 0, impressions: 0, clicks: 0 };
      total += day.cost;
      // A recent day without cost is sent as 0, in case it had a cost when it was sent before.
      if (!day.cost && at < recent) continue;
      var row = {
        date: dayOf(at), source: 'bing', campaign: campaigns[id].name, campaignId: id,
        amount: Math.round(day.cost * (rate || 1) * 100) / 100, impressions: day.impressions, clicks: day.clicks
      };
      if (!rate) row.currency = currency;
      rows.push(row);
    }
  });

  send(key, rows);
  Logger.log(account.getAccountNumber() + ': ' + dayOf(first) + ' to ' + dayOf(today - DAY) + ', ' + Object.keys(campaigns).length + ' campaigns, ' + total.toFixed(2) + ' ' + currency);
}

/** FrondSight takes 1,000 rows and 1 MB at a time. With nothing to send, an empty list says that the script still runs. */
function send(key, rows) {
  var size = 1000;
  var at = 0;
  do {
    var part = rows.slice(at, at + size);
    // Letters outside English go as codes, so nothing on the way can change them, and every sign is one byte.
    var body = JSON.stringify({ source: 'bing', rows: part })
        .replace(/[\u0080-\uffff]/g, function (sign) { return '\\u' + ('000' + sign.charCodeAt(0).toString(16)).slice(-4); });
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
  var request = {
    method: 'POST',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + key },
    payload: body,
    muteHttpExceptions: true
  };
  for (var attempt = 1; ; attempt++) {
    var status = 0;
    var text = '';
    try {
      var response = UrlFetchApp.fetch(FRONDSIGHT.replace(/\/+$/, '') + '/api/v1/spend', request);
      status = response.getResponseCode();
      text = response.getContentText();
    } catch (error) {
      text = String(error.message || error);
    }
    if ((status === 0 || status === 429 || status >= 500) && attempt < 4) {
      wait(attempt * 10);
      continue;
    }
    if (status === 0) throw new Error('FrondSight could not be reached at ' + FRONDSIGHT + '. ' + text);
    var answer = null;
    try {
      answer = JSON.parse(text);
    } catch (error) {
      // Not from FrondSight. Said below.
    }
    if (answer && typeof answer.error === 'string') throw new Error(answer.error);
    if (!answer || typeof answer.saved !== 'number') {
      throw new Error(FRONDSIGHT + ' answered with status ' + status + ', ' +
          (status >= 500 ? 'also after some waiting. The next run tries again.' : 'and not as FrondSight does. Check the address, also for a redirect.'));
    }
    var refused = answer.errors || [];
    if (refused.length) {
      throw new Error('FrondSight refused ' + (refused.length === 100 ? '100 or more' : refused.length) + ' of ' + count + ' rows. The first one, because: ' + refused[0].error +
          (/counts in/.test(refused[0].error) ? ' Or write a rate in RATES, in this script.' : ''));
    }
    return;
  }
}

/** Scripts at Microsoft have nothing to sleep with. */
function wait(seconds) {
  var until = Date.now() + seconds * 1000;
  while (Date.now() < until) {}
}

/** Where the scripts know no time zones, this is the day in UTC. The next run corrects a day that was not over yet. */
function todayIn(zone) {
  var day = '';
  try {
    // Swedish, because it writes a day as 2026-12-31.
    day = new Date().toLocaleDateString('sv-SE', { timeZone: zone });
  } catch (error) {
    // Then in UTC.
  }
  return /^\d{4}-\d\d-\d\d$/.test(day) ? day : dayOf(Date.now());
}

function dayOf(time) {
  return new Date(time).toISOString().slice(0, 10);
}
