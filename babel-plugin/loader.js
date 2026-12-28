/**
 * Webpack loader wrapper for babel-plugin-api-source-tracer.
 *
 * For Next.js (and any SWC-based pipeline) where you do not want a .babelrc,
 * because adding one switches Next off SWC and disables next/font.
 * This loader runs ONLY this plugin and hands plain JSX/TS back to SWC.
 *
 * next.config.js:
 *
 *   webpack: (config, { dev }) => {
 *     if (dev) {
 *       config.module.rules.push({
 *         test: /\.(jsx|tsx)$/,
 *         exclude: /node_modules/,
 *         use: [require.resolve('./path/to/babel-plugin/loader.js')]
 *       });
 *     }
 *     return config;
 *   }
 *
 * Requires @babel/core in the app:  npm i -D @babel/core
 * Fails open: on any error the original source is passed through untouched.
 */
'use strict';

const plugin = require('./index.js');

module.exports = function apiSourceTracerLoader(source, inputSourceMap) {
  const callback = this.async();

  if (process.env.NODE_ENV === 'production') {
    return callback(null, source, inputSourceMap);
  }

  let babel;
  try {
    babel = require('@babel/core');
  } catch (e) {
    this.emitWarning(
      new Error('api-source-tracer: @babel/core not found, skipping. npm i -D @babel/core')
    );
    return callback(null, source, inputSourceMap);
  }

  const filename = this.resourcePath;
  const typescript = /\.tsx?$/.test(filename);

  babel
    .transformAsync(source, {
      filename,
      babelrc: false,
      configFile: false,
      compact: false,
      sourceMaps: Boolean(this.sourceMap),
      inputSourceMap: inputSourceMap && typeof inputSourceMap === 'object' ? inputSourceMap : undefined,
      parserOpts: {
        sourceType: 'module',
        allowReturnOutsideFunction: true,
        plugins: [
          'jsx',
          typescript ? 'typescript' : 'flow',
          'decorators-legacy',
          'classProperties',
          'topLevelAwait'
        ]
      },
      generatorOpts: { jsescOption: { minimal: true } },
      plugins: [[plugin, { root: this.rootContext }]]
    })
    .then(
      (result) => {
        if (!result || typeof result.code !== 'string') {
          return callback(null, source, inputSourceMap);
        }
        callback(null, result.code, result.map || inputSourceMap);
      },
      (error) => {
        this.emitWarning(new Error(`api-source-tracer: ${error.message}`));
        callback(null, source, inputSourceMap);
      }
    );
};
