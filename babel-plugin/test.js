/**
 * Fixture tests for babel-plugin-api-source-tracer.
 *
 *   npm install --no-save @babel/core
 *   node test.js
 */
'use strict';

const babel = require('@babel/core');
const plugin = require('./index.js');

const FILE = '/app/src/components/OrderCard.tsx';

function transform(code, { filename = FILE, options = { root: '/app' } } = {}) {
  return babel.transformSync(code, {
    filename,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ['jsx', 'typescript'], sourceType: 'module' },
    plugins: [[plugin, options]]
  }).code;
}

const results = [];
function check(name, condition, detail) {
  results.push([condition ? 'PASS' : 'FAIL', name, condition ? '' : detail || '']);
}
function contains(name, output, needle) {
  check(name, output.includes(needle), `expected ${JSON.stringify(needle)} in:\n${output}`);
}
function lacks(name, output, needle) {
  check(name, !output.includes(needle), `did not expect ${JSON.stringify(needle)} in:\n${output}`);
}

// 1. dynamic expression
let out = transform(
  ['export const A = () => (', '  <p>{order.estimated_delivery}</p>', ');'].join('\n')
);
contains('dynamic: data-src with line', out, 'data-src="src/components/OrderCard.tsx:2"');
contains('dynamic: data-expr', out, 'data-expr="order.estimated_delivery"');

// 2. static string literal
out = transform(['export const B = () => (', '  <h2>Order summary</h2>', ');'].join('\n'));
contains('static: data-src', out, 'data-src="src/components/OrderCard.tsx:2"');
contains('static: HARDCODED', out, 'data-expr="HARDCODED"');

// 3. React components are left alone
out = transform('export const C = () => <OrderCard>{order.id}</OrderCard>;');
lacks('component not tagged', out, 'data-src');

// 4. wrappers without their own text are left alone
out = transform(
  ['export const D = () => (', '  <div>', '    <span>{user.name}</span>', '  </div>', ');'].join('\n')
);
contains('inner span tagged', out, 'data-src="src/components/OrderCard.tsx:3"');
check(
  'wrapper div not tagged',
  (out.match(/data-src=/g) || []).length === 1,
  `expected exactly one data-src in:\n${out}`
);

// 5. author-written data-src wins
out = transform('export const E = () => <p data-src="mine">{x.y}</p>;');
contains('author data-src preserved', out, 'data-src="mine"');
lacks('author data-src not duplicated', out, 'OrderCard.tsx');

// 6. mixed text + expression prefers the expression
out = transform('export const F = () => <p>Arriving {eta.minutes} mins</p>;');
contains('mixed prefers expression', out, 'data-expr="eta.minutes"');

// 7. calls, templates, conditionals
out = transform('export const G = () => <span>{t("welcome.title")}</span>;');
contains('call expression, quotes normalised', out, 'data-expr="t(\'welcome.title\')"');

out = transform('export const H = () => <span>{`${count} items`}</span>;');
contains('template literal', out, 'data-expr="`${count} items`"');

out = transform('export const I = () => <p>{loading ? "..." : data.total}</p>;');
contains('conditional expression', out, "data-expr=\"loading ? '...' : data.total\"");

out = transform('export const I2 = () => <span>{t("Tomorrow \u2013 9 AM")}</span>;');
contains('non-ascii stripped, not escaped', out, "data-expr=\"t('Tomorrow  9 AM')\"");
lacks('no unicode escape leaks into the attribute', out, '\\u');

// 8. static template literal counts as hardcoded
out = transform('export const J = () => <p>{`Static label`}</p>;');
contains('static template is hardcoded', out, 'data-expr="HARDCODED"');

// 9. whitespace-only children and comments are ignored
out = transform('export const K = () => <div>{/* nothing */}</div>;');
lacks('comment-only element not tagged', out, 'data-src');

// 10. node_modules is skipped
out = transform('export const L = () => <p>{a.b}</p>;', {
  filename: '/app/node_modules/pkg/dist/index.js'
});
lacks('node_modules skipped', out, 'data-src');

// 11. long expressions are truncated
out = transform(
  'export const M = () => <p>{someVeryLongObjectName.withAnotherLongProperty.andYetAnotherOne' +
    '.oneMoreLevel.finalValueThatRunsPastTheLimit}</p>;'
);
const match = out.match(/data-expr="([^"]*)"/);
check('long expression truncated', Boolean(match) && match[1].length <= 80, `got ${match && match[1]}`);
contains('truncation marked', out, '..."');

// 12. production is inert
process.env.NODE_ENV = 'production';
out = transform('export const N = () => <p>{a.b}</p>;');
lacks('inert in production', out, 'data-src');
out = transform('export const O = () => <p>{a.b}</p>;', { options: { root: '/app', force: true } });
contains('force overrides production gate', out, 'data-expr="a.b"');
delete process.env.NODE_ENV;

for (const [state, name, detail] of results) {
  console.log(`${state}  ${name}${detail ? '\n      ' + detail.replace(/\n/g, '\n      ') : ''}`);
}
const failed = results.filter((r) => r[0] === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
