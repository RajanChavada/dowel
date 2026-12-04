// One handler for every copy button on the site, including ones rendered by React islands.
const status = () => document.getElementById('copy-status')!;

function say(message: string) {
  // Clear first so the same message is announced again on a second copy.
  status().textContent = '';
  requestAnimationFrame(() => (status().textContent = message));
}

document.addEventListener('click', async (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>('[data-copy]');
  const code = button?.closest('[data-copy-root]')?.querySelector('code');
  if (!button || !code) return;
  const clone = code.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[data-no-copy]').forEach((el) => el.remove());
  // Markdown code ends with a newline; pasted into a shell, it would run the last line at once.
  const text = (clone.textContent ?? '').replace(/\n+$/, '');
  try {
    await navigator.clipboard.writeText(text);
    button.setAttribute('data-copied', '');
    say('Copied to clipboard');
    clearTimeout(Number(button.dataset.timer));
    button.dataset.timer = String(setTimeout(() => button.removeAttribute('data-copied'), 1600));
  } catch {
    getSelection()?.selectAllChildren(code);
    say('Copy failed. The text is selected, press Control C or Command C.');
  }
});
