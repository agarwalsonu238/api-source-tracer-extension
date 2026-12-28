/**
 * babel-plugin-api-source-tracer
 *
 * Dev-only JSX transform for the API Source Tracer Chrome extension.
 * Stamps two attributes onto DOM elements that render text:
 *
 *   <p data-src="src/components/OrderCard.tsx:18" data-expr="order.estimated_delivery">
 *   <h2 data-src="src/components/OrderCard.tsx:19" data-expr="HARDCODED">
 *
 * Rules:
 *   - intrinsic elements only (<div>, <p>, <span>) - React components do not
 *     forward unknown props, so tagging <OrderCard> would do nothing
 *   - only elements with their own text or expression children
 *   - never overwrites a data-src the author wrote
 *   - inert when NODE_ENV === 'production' unless { force: true }
 */
'use strict';

const path = require('path');

const SKIP_TAGS = new Set([
  'script',
  'style',
  'head',
  'meta',
  'link',
  'title',
  'base',
  'noscript'
]);

const DEFAULTS = {
  srcAttr: 'data-src',
  exprAttr: 'data-expr',
  maxExprLength: 80,
  root: null,
  force: false
};

function toPosixRelative(filename, root) {
  const base = root || process.cwd();
  let rel = path.relative(base, filename);
  if (!rel || rel.startsWith('..')) rel = filename; // outside the root: keep it absolute
  return rel.split(path.sep).join('/');
}

function hasAttribute(openingElement, name) {
  return openingElement.attributes.some(
    (attr) =>
      attr.type === 'JSXAttribute' &&
      attr.name &&
      attr.name.type === 'JSXIdentifier' &&
      attr.name.name === name
  );
}

module.exports = function apiSourceTracer(babel, rawOptions) {
  const t = babel.types;
  const options = Object.assign({}, DEFAULTS, rawOptions || {});

  if (process.env.NODE_ENV === 'production' && !options.force) {
    return { name: 'api-source-tracer', visitor: {} };
  }

  /** Source text of an expression node, flattened to one attribute-safe line. */
  function sourceOf(node, code) {
    let text = '';
    if (code && typeof node.start === 'number' && typeof node.end === 'number') {
      text = code.slice(node.start, node.end);
    }
    // JSX attribute values do not process backslash escapes, and some Babel
    // generator configs emit \uXXXX for non-ASCII - keep the value plain ASCII.
    text = text
      .replace(/\s+/g, ' ')
      .replace(/"/g, "'")
      .replace(/[^\x20-\x7E]/g, '')
      .trim();
    if (!text) return '';
    if (text.length > options.maxExprLength) {
      text = text.slice(0, options.maxExprLength - 3) + '...';
    }
    return text;
  }

  /**
   * Classify an element's own children.
   * Nested JSX elements are ignored - they are tagged in their own right.
   */
  function describeChildren(children, code) {
    let hasText = false;
    let expr = '';

    for (const child of children) {
      if (t.isJSXText(child)) {
        if (child.value.trim()) hasText = true;
        continue;
      }
      if (!t.isJSXExpressionContainer(child)) continue;

      const expression = child.expression;
      if (t.isJSXEmptyExpression(expression)) continue; // {/* comment */}

      if (t.isStringLiteral(expression)) {
        if (expression.value.trim()) hasText = true;
        continue;
      }
      if (t.isNumericLiteral(expression)) {
        hasText = true;
        continue;
      }
      if (t.isTemplateLiteral(expression) && expression.expressions.length === 0) {
        if (expression.quasis.some((q) => q.value.cooked && q.value.cooked.trim())) {
          hasText = true;
        }
        continue;
      }
      if (!expr) expr = sourceOf(expression, code);
    }

    return { hasText, expr };
  }

  return {
    name: 'api-source-tracer',
    visitor: {
      JSXElement(nodePath, state) {
        const opening = nodePath.node.openingElement;

        if (!t.isJSXIdentifier(opening.name)) return; // <Foo.Bar />
        const tag = opening.name.name;
        if (!/^[a-z]/.test(tag)) return; // React component, not a DOM element
        if (SKIP_TAGS.has(tag)) return;
        if (hasAttribute(opening, options.srcAttr)) return;

        const filename = state.filename || (state.file && state.file.opts.filename);
        if (!filename || filename.includes('node_modules')) return;

        const loc = opening.loc && opening.loc.start;
        if (!loc) return;

        const code = state.file && state.file.code;
        const { hasText, expr } = describeChildren(nodePath.node.children, code);
        if (!hasText && !expr) return;

        opening.attributes.push(
          t.jsxAttribute(
            t.jsxIdentifier(options.srcAttr),
            t.stringLiteral(`${toPosixRelative(filename, options.root)}:${loc.line}`)
          )
        );

        if (!hasAttribute(opening, options.exprAttr)) {
          opening.attributes.push(
            t.jsxAttribute(
              t.jsxIdentifier(options.exprAttr),
              t.stringLiteral(expr || 'HARDCODED')
            )
          );
        }
      }
    }
  };
};
