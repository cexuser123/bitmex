/**
 * BitMEX balance + deposit address checker (single file, no npm deps).
 *
 * Usage:
 *   set BITMEX_API_KEY=... && set BITMEX_API_SECRET=... && node check-balance.js
 *   BITMEX_API_KEY=... BITMEX_API_SECRET=... node check-balance.js
 *   node check-balance.js --testnet
 *   node check-balance.js --currency=XBt --network=btc
 *
 * Or set API_KEY / API_SECRET below.
 */

const crypto = require('crypto');
const https = require('https');

// ---- config (env vars override these) ----
const API_KEY = process.env.BITMEX_API_KEY || 'YOUR_API_KEY';
const API_SECRET = process.env.BITMEX_API_SECRET || 'YOUR_API_SECRET';
const USE_TESTNET =
  process.argv.includes('--testnet') ||
  process.env.BITMEX_TESTNET === '1' ||
  process.env.BITMEX_TESTNET === 'true';

const HOST = USE_TESTNET ? 'testnet.bitmex.com' : 'www.bitmex.com';

/** BitMEX stores balances in smallest units; convert for display. */
const CURRENCY_SCALE = {
  XBt: 1e8, // satoshis -> BTC
  XBT: 1e8,
  USDt: 1e6, // micro-USDT -> USDT
  USDC: 1e6,
  Gwei: 1e9,
};

/** Fallback currency → networks when /wallet/assets is unavailable. */
const DEFAULT_NETWORKS = {
  XBt: ['btc'],
  XBT: ['btc'],
  ETH: ['eth'],
  USDt: ['eth', 'tron'],
  USDC: ['eth'],
};

function argValue(name) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

function sign(secret, verb, path, expires, body = '') {
  const message = verb + path + expires + body;
  return crypto.createHmac('sha256', secret).update(message).digest('hex');
}

function request(method, path, bodyObj = null) {
  const body = bodyObj ? JSON.stringify(bodyObj) : '';
  const expires = Math.floor(Date.now() / 1000) + 60;
  const signature = sign(API_SECRET, method, path, expires, body);

  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
    'api-expires': String(expires),
    'api-key': API_KEY,
    'api-signature': signature,
  };
  if (body) headers['content-length'] = Buffer.byteLength(body);

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: HOST,
        path,
        method,
        headers,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          let parsed;
          try {
            parsed = data ? JSON.parse(data) : null;
          } catch {
            return reject(new Error(`Invalid JSON (${res.statusCode}): ${data}`));
          }
          if (res.statusCode < 200 || res.statusCode >= 300) {
            const msg =
              parsed?.error?.message ||
              parsed?.error ||
              data ||
              res.statusMessage;
            return reject(new Error(`HTTP ${res.statusCode}: ${msg}`));
          }
          resolve(parsed);
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function toHuman(currency, amount) {
  if (amount == null) return null;
  const scale = CURRENCY_SCALE[currency] || 1;
  return Number(amount) / scale;
}

function fmt(n, digits = 8) {
  if (n == null || Number.isNaN(n)) return '-';
  return Number(n).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  });
}

function asArray(data) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') return [data];
  return [];
}

function networksFromAssets(assets, currency) {
  const list = asArray(assets);
  const asset =
    list.find((a) => a.currency === currency || a.asset === currency) ||
    list.find((a) => String(a.currency || a.asset || '').toUpperCase() === currency.toUpperCase());
  if (!asset) return DEFAULT_NETWORKS[currency] || [];

  const nets = asset.networks;
  if (!nets) return DEFAULT_NETWORKS[currency] || [];

  // BitMEX shape varies: networks may be { asset: [...] } or an array of objects
  if (Array.isArray(nets.asset)) return nets.asset;
  if (Array.isArray(nets)) {
    return nets
      .map((n) => (typeof n === 'string' ? n : n.asset || n.network || n.name))
      .filter(Boolean);
  }
  if (typeof nets === 'object') {
    return Object.keys(nets);
  }
  return DEFAULT_NETWORKS[currency] || [];
}

async function getDepositAddress(currency, network) {
  const qs = `currency=${encodeURIComponent(currency)}&network=${encodeURIComponent(network)}`;
  const path = `/api/v1/user/depositAddress?${qs}`;
  const result = await request('GET', path);
  // API may return a plain string or an object
  if (typeof result === 'string') return result;
  if (result && typeof result === 'object') {
    return result.address || result.depositAddress || JSON.stringify(result);
  }
  return String(result);
}

async function main() {
  if (!API_KEY || API_KEY === 'YOUR_API_KEY' || !API_SECRET || API_SECRET === 'YOUR_API_SECRET') {
    console.error('Set BITMEX_API_KEY and BITMEX_API_SECRET (or edit API_KEY / API_SECRET in this file).');
    process.exit(1);
  }

  console.log(`BitMEX balance (${USE_TESTNET ? 'testnet' : 'mainnet'} → ${HOST})\n`);

  const [wallets, margins, assets] = await Promise.all([
    request('GET', '/api/v1/user/wallet'),
    request('GET', '/api/v1/user/margin'),
    request('GET', '/api/v1/wallet/assets').catch(() => []),
  ]);

  const walletList = asArray(wallets);
  const marginList = asArray(margins);

  console.log('--- Wallet ---');
  if (!walletList.length) {
    console.log('(empty)');
  } else {
    for (const w of walletList) {
      const ccy = w.currency || '?';
      const balance = toHuman(ccy, w.amount);
      const pending = toHuman(ccy, w.pendingCredit);
      console.log(
        `${ccy.padEnd(6)} balance=${fmt(balance)}  pendingCredit=${fmt(pending)}  (raw amount=${w.amount})`
      );
    }
  }

  console.log('\n--- Margin ---');
  if (!marginList.length) {
    console.log('(empty)');
  } else {
    for (const m of marginList) {
      const ccy = m.currency || '?';
      const walletBalance = toHuman(ccy, m.walletBalance);
      const available = toHuman(ccy, m.availableMargin);
      const unrealised = toHuman(ccy, m.unrealisedPnl);
      const marginBalance = toHuman(ccy, m.marginBalance);
      console.log(
        [
          `${ccy.padEnd(6)}`,
          `wallet=${fmt(walletBalance)}`,
          `available=${fmt(available)}`,
          `margin=${fmt(marginBalance)}`,
          `uPnL=${fmt(unrealised)}`,
        ].join('  ')
      );
    }
  }

  // ---- Deposit addresses ----
  const forceCurrency = argValue('currency');
  const forceNetwork = argValue('network');

  let targets = [];
  if (forceCurrency && forceNetwork) {
    targets = [{ currency: forceCurrency, network: forceNetwork }];
  } else {
    const currencies = new Set();
    for (const w of walletList) if (w.currency) currencies.add(w.currency);
    // Always include BTC so you still get an address with empty wallets
    currencies.add('XBt');
    if (forceCurrency) {
      currencies.clear();
      currencies.add(forceCurrency);
    }

    for (const currency of currencies) {
      let networks = forceNetwork
        ? [forceNetwork]
        : networksFromAssets(assets, currency);
      if (!networks.length) networks = DEFAULT_NETWORKS[currency] || ['btc'];
      for (const network of networks) {
        targets.push({ currency, network });
      }
    }
  }

  console.log('\n--- Deposit address ---');
  for (const { currency, network } of targets) {
    try {
      const address = await getDepositAddress(currency, network);
      console.log(`${currency} / ${network}: ${address}`);
    } catch (err) {
      console.log(`${currency} / ${network}: (failed) ${err.message}`);
    }
  }
}

main().catch((err) => {
  console.error('Failed:', err.message);
  process.exit(1);
});
