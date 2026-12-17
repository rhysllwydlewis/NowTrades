// Development-only QA: permit only the tooling this check imports.
/* eslint node/no-unpublished-require: ["error", {"allowModules": ["eslint"]}] */
/** Static coverage denominator. Run from repo root. No application modules or database loaded. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { JSDOM } = require('jsdom');
const { Linter } = require('eslint');
const dest = process.env.QA_DIR || 'test-results/nt-inventory';
fs.mkdirSync(dest, { recursive: true });
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);
const pages = [['template', 'title', 'controls', 'scripts', 'styles', 'review']];
const controls = [
  ['template', 'ordinal', 'element', 'id', 'label', 'target or form', 'verification'],
];
const routes = [
  ['module', 'line', 'registration', 'argument', 'last mount argument', 'verification'],
];
const dependencies = [['asset or client code', 'bytes', 'status']];
for (const file of files) {
  if (
    /^public\//.test(file) &&
    /\.(js|css|mjs|png|jpe?g|webp|ico|avif|svg|gif|webm|woff2?|mp4|ttf)$/i.test(file)
  ) {
    dependencies.push([file, fs.statSync(file).size, 'tracked; activity unverified']);
  }
  if (/^(email-templates|public)\/.*\.html$/.test(file)) {
    const dom = new JSDOM(fs.readFileSync(file, 'utf8'));
    const doc = dom.window.document;
    const nodes = doc.querySelectorAll(
      'a,button,input:not([type=hidden]),select,textarea,summary,[onclick],[role=button],[role=tab],[role=link],[tabindex="0"]'
    );
    pages.push([
      file,
      doc.title,
      nodes.length,
      doc.scripts.length,
      doc.querySelectorAll('link[rel=stylesheet]').length,
      'source only',
    ]);
    nodes.forEach((e, i) =>
      controls.push([
        file,
        i,
        e.localName,
        e.id,
        e.getAttribute('aria-label') ||
          e.labels?.[0]?.textContent ||
          e.title ||
          e.placeholder ||
          e.querySelector('img')?.alt ||
          e.textContent.slice(0, 100),
        e.getAttribute('href') || e.form?.getAttribute('action') || e.form?.id || '',
        'source only',
      ])
    );
    dom.window.close();
  }
  if (file === 'server-runtime.js' || /^routes\/.*\.js$/.test(file)) {
    const code = fs.readFileSync(file, 'utf8');
    const linter = new Linter();
    linter.defineRule('list-routes', {
      create(ctx) {
        return {
          CallExpression(node) {
            const method = node.callee.property?.name;
            if (
              ![
                'get',
                'put',
                'delete',
                'post',
                'patch',
                'options',
                'all',
                'head',
                'use',
                'route',
              ].includes(method)
            ) {
              return;
            }
            const src = ctx.getSourceCode();
            const obj = src.getText(node.callee.object);
            if (!/^(app|router|[\w$]+Router)(\.|$)/.test(obj)) {
              return;
            }
            const arg = node.arguments[0];
            routes.push([
              file,
              node.loc.start.line,
              src.getText(node.callee).slice(0, 90),
              arg ? src.getText(arg).slice(0, 180) : '',
              method === 'use' ? src.getText(node.arguments.at(-1)).slice(0, 100) : '',
              'registration only',
            ]);
          },
        };
      },
    });
    const errors = linter.verify(code, {
      parserOptions: { ecmaVersion: 'latest' },
      rules: { 'list-routes': 'error' },
    });
    const fatal = errors.find(x => x.fatal);
    if (fatal) {
      throw Error(`${file}: ${fatal.message}`);
    }
  }
}
for (const [name, rows] of Object.entries({ pages, controls, routes, dependencies })) {
  const tsv = `${rows
    .map(row =>
      row
        .map(cell =>
          String(cell)
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/^([=+@-])/, "'$1")
        )
        .join('\t')
    )
    .join('\n')}\n`;
  fs.writeFileSync(path.join(dest, `${name}.tsv`), tsv);
  console.log(name, rows.length - 1);
}
