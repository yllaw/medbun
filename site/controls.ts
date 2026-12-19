const benchmarks = document.querySelector('#benchmarks')!;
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
