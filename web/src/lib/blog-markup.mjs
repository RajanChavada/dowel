// A Sätteri hast plugin for blog posts. It gives every Markdown code block the site's Copy button (same
// markup as CopyButton.astro, handled by src/scripts/copy.ts); `text` blocks are CLI output, so they stay
// as they are. It also labels each table cell with its column name, for the stacked layout on phones.
const el = (tagName, properties, children = []) => ({ type: 'element', tagName, properties, children });
const text = (value) => ({ type: 'text', value });

export const blogMarkup = {
  name: 'blog-markup',
  element: [{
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
  }, {
    filter: ['table'],
    visit(table, ctx) {
      const [head, ...rows] = table.children.flatMap((part) => part.children ?? []).filter((node) => node.tagName === 'tr');
      const labels = head.children.filter((cell) => cell.tagName === 'th').map((th) => ctx.textContent(th));
      for (const row of rows) row.children.filter((cell) => cell.tagName === 'td').forEach((td, i) => ctx.setProperty(td, 'dataLabel', labels[i]));
    },
  }],
};
