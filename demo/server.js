/**
 * Zero-dependency test server for the API Source Tracer extension.
 *
 *   node demo/server.js            # http://localhost:4178
 *   node demo/server.js 3000       # custom port
 *
 * Serves demo/index.html plus a few JSON endpoints that cover the cases from
 * the Colleague Testing Checklist: nested arrays, 0 / 1, formatted currency and
 * dates, duplicate values under different key paths, and empty states.
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const port = Number(process.argv[2]) || 4178;

const ORDER = {
  data: {
    id: 'ORD-9921',
    status: 'Active',
    placed_at: '28 Dec 2026, 6:42 PM',
    estimated_delivery: 'Tomorrow, 9:00 AM',
    rider: { name: 'Imran Q.', vehicle: 'Scooter', rating: 4.9 },
    totals: { subtotal: 1180, delivery_fee: 0, packaging: 20, tax: 40, grand_total: 1240 },
    items: [
      { name: 'Paneer Tikka', qty: 2, price: 320, note: '' },
      { name: 'Garlic Naan', qty: 1, price: 80, note: 'Extra butter' },
      { name: 'Masala Chai', qty: 1, price: 60, note: '' }
    ],
    coupons: []
  },
  meta: { status: 'Active', served_by: 'edge-blr-3', cached: false }
};

const PROFILE = {
  user: {
    name: 'Sonu Agarwal',
    plan: 'Pro',
    unread_count: 1,
    addresses: [
      { label: 'Home', line: '221B Indiranagar', is_default: true },
      { label: 'Office', line: 'Rikoouu HQ, Koramangala', is_default: false }
    ]
  }
};

const ROUTES = {
  '/api/orders/ORD-9921': ORDER,
  '/api/profile': PROFILE,
  '/api/notifications': { data: { items: [], unread: 0 } }
};

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];

  if (url === '/' || url === '/index.html') {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'));
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(html);
  }

  if (ROUTES[url]) {
    // A small delay makes the "fetched after render" case realistic.
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(ROUTES[url]));
    }, 120);
    return;
  }

  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('not found');
});

server.listen(port, () => {
  console.log(`API Source Tracer demo running at http://localhost:${port}`);
});
