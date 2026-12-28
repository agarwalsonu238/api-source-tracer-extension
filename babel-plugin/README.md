# babel-plugin-api-source-tracer

Phase 2 of [API Source Tracer](../README.md). A dev-only JSX transform that stamps the
source file and the originating expression onto the DOM, so the extension can show the
`file` row and tell dynamic text from hardcoded text.

```jsx
// you write
<h2>Order summary</h2>
<p>{order.estimated_delivery}</p>

// the dev build renders
<h2 data-src="src/components/OrderCard.tsx:9" data-expr="HARDCODED">Order summary</h2>
<p data-src="src/components/OrderCard.tsx:10" data-expr="order.estimated_delivery">Tomorrow, 9:00 AM</p>
```

Production builds are untouched: the plugin returns an empty visitor when
`NODE_ENV === 'production'`, and the setups below only register it in dev.

## Setup

`@babel/core` 7.x is a peer dependency. Paths below assume this repo sits next to your app;
adjust them, or `npm i -D file:../api-source-tracer/babel-plugin`.

### Vite (`@vitejs/plugin-react`)

```js
// vite.config.js
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ command }) => ({
  plugins: [
    react({
      babel: {
        plugins: command === 'serve' ? ['../api-source-tracer/babel-plugin'] : []
      }
    })
  ]
}));
```

### Anything already running Babel (CRA + craco, webpack + babel-loader, Remix)

```js
// babel.config.js
module.exports = {
  plugins: [
    ...(process.env.NODE_ENV === 'development' ? ['../api-source-tracer/babel-plugin'] : [])
  ]
};
```

### Next.js — use the webpack loader, not a `.babelrc`

Adding a Babel config to Next.js switches the whole project off SWC and disables features
like `next/font`. `loader.js` avoids that: it runs this plugin only, and hands plain JSX/TS
back to SWC.

```js
// next.config.js
const path = require('path');

module.exports = {
  webpack: (config, { dev }) => {
    if (dev) {
      config.module.rules.push({
        test: /\.(jsx|tsx)$/,
        exclude: /node_modules/,
        use: [require.resolve('../api-source-tracer/babel-plugin/loader.js')]
      });
    }
    return config;
  }
};
```

Needs `npm i -D @babel/core`. The loader fails open — if Babel is missing or the parse fails,
it emits a warning and passes the original source through, so a bad file cannot break your
dev server.

## What gets tagged

| | |
| --- | --- |
| ✅ | intrinsic elements with their own text: `<p>`, `<span>`, `<h2>`, `<td>` … |
| ✅ | elements whose child is an expression: `{order.total}`, `{t('welcome')}`, `` {`${n} items`} `` |
| ❌ | React components (`<OrderCard>`) — they do not forward unknown props, so the attribute would vanish |
| ❌ | wrapper elements with only element children — the text-bearing child is tagged instead |
| ❌ | elements that already have an author-written `data-src` |
| ❌ | `script`, `style`, `head`, `meta`, `link`, `title`, `base`, `noscript`, and anything under `node_modules` |

`data-expr` is the **first** dynamic expression in the element, flattened to one line,
forced to printable ASCII (JSX attributes do not process `\u` escapes), and truncated to 80
characters. Static-only children get `data-expr="HARDCODED"`.

A local variable (`<span>{label}</span>` where `label` is a const) is an expression, not
hardcoded text, so it is tagged `data-expr="label"`. The extension will show the file and
expression and report that no API response matched — which is the honest answer.

## Options

| option | default | |
| --- | --- | --- |
| `root` | `process.cwd()` | base for the relative path in `data-src`; webpack passes `rootContext` automatically |
| `maxExprLength` | `80` | truncation limit for `data-expr` |
| `srcAttr` / `exprAttr` | `data-src` / `data-expr` | attribute names, if they collide with your app |
| `force` | `false` | run even when `NODE_ENV === 'production'` (for testing the transform) |

```js
['../api-source-tracer/babel-plugin', { root: __dirname, maxExprLength: 120 }]
```

## Tests

```bash
npm install --no-save @babel/core
node test.js
```

22 fixture assertions covering line numbers, hardcoded vs dynamic, components, truncation,
quote and non-ASCII normalisation, `node_modules`, and the production gate.
