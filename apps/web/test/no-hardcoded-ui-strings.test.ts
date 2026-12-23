/** M35: the lint rule that keeps hard-coded UI text out of apps/web components. */
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { afterAll, describe, it } from 'vitest';
import { noHardcodedUiStrings } from '../eslint/no-hardcoded-ui-strings.mjs';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;
RuleTester.afterAll = afterAll;

const tester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

tester.run('no-hardcoded-ui-strings', noHardcodedUiStrings, {
  valid: [
    "import { x } from 'some-module';",
    "'use client';",
    "const a = <p>{t('signIn.title')}</p>;",
    'const a = <Input id="email" name="email" type="email" className="grid gap-2" />;',
    "const a = <Field label={t('signIn.email')} hint={t('signIn.codeHint')} />;",
    "if (step === 'code') go();",
    "type Step = 'password' | 'code';",
    "send('POST', '/api/v1/documents', {});",
    "const NAV = [{ href: '/documents', key: 'nav.documents' }];",
    "const k = e.feature_key.replace('module.', '');",
    "const a = <LoadError what={t('consent.what.webhooks')} />;",
    'const a = <span>{count}</span>;',
    "const a = <span>{' · '}</span>;",
    "switch (x) { case 'Some value': break; }",
  ],
  invalid: [
    { code: 'const a = <p>Sign in</p>;', errors: [{ messageId: 'jsxText' }] },
    {
      code: "const a = <Button>{busy ? 'Saving…' : 'Save'}</Button>;",
      errors: [{ messageId: 'literal' }, { messageId: 'literal' }],
    },
    { code: 'const a = <AccessDenied what="webhooks" />;', errors: [{ messageId: 'attribute' }] },
    { code: 'const a = <Input placeholder="Your email" />;', errors: [{ messageId: 'attribute' }] },
    { code: 'const a = <Field label="Email" />;', errors: [{ messageId: 'attribute' }] },
    {
      code: "const a = <img alt={ok ? 'Logo' : 'Missing'} />;",
      errors: [{ messageId: 'attribute' }, { messageId: 'attribute' }],
    },
    { code: "const NAV = [{ href: '/x', label: 'Home' }];", errors: [{ messageId: 'literal' }] },
    { code: "setError('The code is not valid.');", errors: [{ messageId: 'literal' }] },
    { code: 'const m = `Invitation sent to ${email}.`;', errors: [{ messageId: 'literal' }] },
  ],
});
