const button = document.querySelector('#copy');
const command = document.querySelector('#pull');
const status = document.querySelector('#copy-status');
let reset;

button.hidden = false;
button.addEventListener('click', async () => {
  clearTimeout(reset);
  try {
    await navigator.clipboard.writeText(command.textContent);
    status.textContent = 'Copied';
  } catch {
    window.getSelection().selectAllChildren(command);
    status.textContent = 'Select and copy the command';
  }
  reset = setTimeout(() => { status.textContent = ''; }, 3000);
});
