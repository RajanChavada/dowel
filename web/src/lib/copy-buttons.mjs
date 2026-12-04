// A Sätteri hast plugin: gives every Markdown code block the site's Copy button (same markup as
// CopyButton.astro, handled by src/scripts/copy.ts). `text` blocks are CLI output, so they stay as they are.
const el = (tagName, properties, children = []) => ({ type: 'element', tagName, properties, children });
const text = (value) => ({ type: 'text', value });

export const copyButtons = {
  name: 'copy-buttons',
  element: {
    filter: ['pre'],
    visit(pre, ctx) {
      const code = pre.children.find((child) => child.tagName === 'code');
      if (!code || code.properties.className?.includes('language-text')) return;
      const button = el('button', { type: 'button', className: ['copy-btn'], dataCopy: '', ariaLabel: 'Copy code' }, [
        el('span', { className: ['idle'] }, [text('Copy')]),
        el('span', { className: ['copied'], ariaHidden: 'true' }, [text('Copied')]),
        el('span', { className: ['failed'], ariaHidden: 'true' }, [text('Failed')]),
      ]);
      ctx.wrapNode(pre, el('div', { className: ['code-copy'], dataCopyRoot: '' }, [button]));
    },
  },
};
