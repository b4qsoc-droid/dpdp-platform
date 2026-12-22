/**
 * ESLint rule (M35): no hard-coded user-visible text in apps/web components. Every word a person reads
 * comes from the message catalogue (apps/web/messages/en.json) through `t('key')`.
 *
 * Reported:
 *   1. JSX text that contains a letter:                 <p>Sign in</p>
 *   2. A string literal (or template) rendered as JSX:  {busy ? 'Saving…' : 'Save'}
 *   3. A user-visible attribute given a literal:        <Input placeholder="Email" /> <Field label="Name" />
 *   4. A user-visible property given a literal:         { label: 'Home' }
 *   5. A literal that reads as a sentence anywhere else in a component file:
 *                                                      setError('The code is not valid.')
 *
 * Not reported: imports, types, comparisons (`step === 'code'`), switch cases, class names, ids, routes,
 * API paths, and strings without letters (punctuation, symbols, numbers). A literal that is genuinely
 * not text for people (a data attribute value, a protocol keyword) can be marked with an
 * `eslint-disable-next-line dpdp/no-hardcoded-ui-strings -- reason` comment; reviewers check the reason.
 */

/** Attributes and props whose value is read by people (or by assistive technology). */
const VISIBLE_ATTRIBUTES = new Set([
  'alt',
  'aria-description',
  'aria-label',
  'aria-placeholder',
  'aria-roledescription',
  'aria-valuetext',
  'cancelLabel',
  'confirmLabel',
  'description',
  'emptyText',
  'heading',
  'hint',
  'label',
  'message',
  'placeholder',
  'submitLabel',
  'subtitle',
  'title',
  'what',
]);

/** Object keys whose string value is shown to people. */
const VISIBLE_PROPERTIES = new Set([
  'description',
  'heading',
  'hint',
  'label',
  'message',
  'placeholder',
  'subtitle',
  'text',
  'title',
]);

const HAS_LETTER = /\p{L}/u;
/**
 * A literal that reads like prose: starts with a capital letter and has a space, or ends like a sentence
 * (". ! ? …") with at least two words. Identifiers, codes and paths ('CLIENT_ADMIN', 'twoFactorRedirect', '/api/v1/x', 'en-IN')
 * do not match.
 */
const PROSE =
  /^\p{Lu}[\p{Ll}'’]*(?:[\s,]+\S+)+$|^\p{Lu}\p{Ll}+[.!?…:]$|^[\p{L}'’-]+(?:[\s,]+[\p{L}'’-]+)+[.!?…]$/u;

const textOf = (node) => {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral')
    return node.quasis.map((q) => q.value.cooked ?? '').join(' ');
  return null;
};

/** Literals that a JSX expression can render: itself, or the branches of ?: / && / ||. */
function renderedLiterals(node, out = []) {
  if (!node) return out;
  switch (node.type) {
    case 'Literal':
    case 'TemplateLiteral':
      out.push(node);
      break;
    case 'ConditionalExpression':
      renderedLiterals(node.consequent, out);
      renderedLiterals(node.alternate, out);
      break;
    case 'LogicalExpression':
      renderedLiterals(node.left, out);
      renderedLiterals(node.right, out);
      break;
    default:
      break;
  }
  return out;
}

function inTypePosition(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (typeof p.type === 'string' && p.type.startsWith('TS')) return true;
    if (p.type === 'Program' || p.type.endsWith('Statement') || p.type.endsWith('Declaration'))
      return false;
  }
  return false;
}

/** Positions where a string is code, not text. */
function isCodePosition(node) {
  const p = node.parent;
  if (!p) return true;
  if (
    p.type === 'ImportDeclaration' ||
    p.type === 'ExportNamedDeclaration' ||
    p.type === 'ExportAllDeclaration' ||
    p.type === 'ImportExpression'
  )
    return true;
  if (p.type === 'ExpressionStatement' && p.directive) return true; // 'use client'
  if (p.type === 'BinaryExpression') return true; // comparisons
  if (p.type === 'SwitchCase' && p.test === node) return true;
  if (p.type === 'Property' && p.key === node) return true;
  if (p.type === 'MemberExpression' && p.property === node) return true;
  if (p.type === 'JSXAttribute') return true; // handled by the attribute visitor
  if (p.type === 'TaggedTemplateExpression') return true;
  if (inTypePosition(node)) return true;
  return false;
}

export const noHardcodedUiStrings = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow hard-coded user-visible strings in web components; use the message catalogue.',
    },
    schema: [],
    messages: {
      jsxText: 'Hard-coded UI text "{{text}}": move it to messages/en.json and use t().',
      attribute: 'Hard-coded "{{name}}" text "{{text}}": move it to messages/en.json and use t().',
      literal: 'Hard-coded UI string "{{text}}": move it to messages/en.json and use t().',
    },
  },
  create(context) {
    const reported = new Set();
    const report = (node, messageId, data) => {
      if (reported.has(node)) return;
      reported.add(node);
      context.report({
        node,
        messageId,
        data: { ...data, text: String(data.text).trim().slice(0, 40) },
      });
    };
    return {
      JSXText(node) {
        if (HAS_LETTER.test(node.value)) report(node, 'jsxText', { text: node.value });
      },
      JSXExpressionContainer(node) {
        if (node.parent?.type === 'JSXAttribute') return;
        for (const lit of renderedLiterals(node.expression)) {
          const text = textOf(lit);
          if (text && HAS_LETTER.test(text)) report(lit, 'literal', { text });
        }
      },
      JSXAttribute(node) {
        const name = node.name.type === 'JSXNamespacedName' ? node.name.name.name : node.name.name;
        if (!VISIBLE_ATTRIBUTES.has(name) || !node.value) return;
        const candidates =
          node.value.type === 'JSXExpressionContainer'
            ? renderedLiterals(node.value.expression)
            : [node.value];
        for (const lit of candidates) {
          const text = textOf(lit);
          if (text && HAS_LETTER.test(text)) report(lit, 'attribute', { name, text });
        }
      },
      Property(node) {
        const key =
          node.key.type === 'Identifier'
            ? node.key.name
            : node.key.type === 'Literal'
              ? String(node.key.value)
              : null;
        if (!key || !VISIBLE_PROPERTIES.has(key)) return;
        for (const lit of renderedLiterals(node.value)) {
          const text = textOf(lit);
          if (text && HAS_LETTER.test(text)) report(lit, 'literal', { text });
        }
      },
      'Literal, TemplateLiteral'(node) {
        const text = textOf(node);
        if (!text || !PROSE.test(text.trim()) || isCodePosition(node)) return;
        report(node, 'literal', { text });
      },
    };
  },
};

export default {
  meta: { name: 'dpdp' },
  rules: { 'no-hardcoded-ui-strings': noHardcodedUiStrings },
};
