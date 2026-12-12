// Password managers and the underlying forms also work without this helper.
for (const input of document.querySelectorAll('input[type="password"]')) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'password-toggle';
  button.textContent = 'Show';
  button.setAttribute('aria-controls', input.id);
  button.setAttribute('aria-label', 'Show ' + input.labels[0].textContent.toLowerCase());
  button.setAttribute('aria-pressed', 'false');
  input.parentElement.classList.add('password-field');
  input.after(button);
  button.addEventListener('click', () => {
    const visible = input.type === 'password';
    input.type = visible ? 'text' : 'password';
    button.setAttribute('aria-pressed', String(visible));
    button.textContent = visible ? 'Hide' : 'Show';
  });
}
