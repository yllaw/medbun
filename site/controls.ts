const benchmarks = document.querySelector('#benchmarks');
if (benchmarks) {
  const selection = new URLSearchParams(location.search);
  for (const input of benchmarks.querySelectorAll<HTMLInputElement>('input[type="radio"]')) {
    if (selection.get(input.name) === input.id) {
      input.checked = true;
    }
  }
  benchmarks.addEventListener('change', () => {
    const url = new URL(location.href);
    for (const input of benchmarks.querySelectorAll<HTMLInputElement>('input:checked')) {
      url.searchParams.set(input.name, input.id);
    }
    url.hash = 'benchmarks';
    history.replaceState(null, '', url);
  });
}

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-copy]')) {
  const source = document.getElementById(button.dataset.copy!)!;
  const status = button.parentElement!.querySelector('[role="status"]')!;
  let reset: number;
  button.hidden = false;
  button.addEventListener('click', async () => {
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(source.textContent);
      status.textContent = 'Copied';
    } catch {
      const preview = source.closest('details');
      if (preview) preview.open = true;
      window.getSelection()?.selectAllChildren(source);
      status.textContent = 'Selected for manual copy';
    }
    reset = window.setTimeout(() => { status.textContent = ''; }, 3000);
  });
}

const contents = document.querySelector('.guide aside');
if (contents) {
  const headings = [...document.querySelectorAll('.guide h2')];
  const links = contents.querySelectorAll<HTMLAnchorElement>('nav a');
  const highlight = () => {
    const current = headings.filter(h => h.getBoundingClientRect().top < 100).at(-1) ?? headings[0];
    if (!current) return;
    for (const link of links) {
      if (link.hash === '#' + current.id) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
  };
  highlight();
  window.addEventListener('scroll', highlight, { passive: true });
}
