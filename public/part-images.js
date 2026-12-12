// The standard multipart form still accepts small photos without JavaScript.
(() => {
  const input = document.getElementById('photo-file');
  if (!input || !window.createImageBitmap || !window.FormDataEvent) return;
  const form = input.form;
  const button = form.querySelector('button[type="submit"]');
  const status = document.getElementById('photo-status');
  const error = document.getElementById('photo-error');
  const frame = document.querySelector('#part-image .photo-frame');
  const current = frame.firstElementChild;
  const preview = frame.querySelector('canvas');
  const maxBytes = Number(input.dataset.maxBytes);
  const maxSide = Number(input.dataset.maxSide);
  const help = 'This browser can resize photos up to 12 MiB before upload.';
  status.textContent = help;

  let selection = 0;
  let resized;
  form.addEventListener('formdata', event => {
    if (resized) event.formData.set('image', resized, 'part.jpg');
  });

  function draw(image, limit) {
    const scale = Math.min(1, limit / Math.max(image.width, image.height));
    preview.width = Math.max(1, Math.round(image.width * scale));
    preview.height = Math.max(1, Math.round(image.height * scale));
    const context = preview.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, preview.width, preview.height);
    context.drawImage(image, 0, 0, preview.width, preview.height);
  }

  input.addEventListener('change', async () => {
    const ticket = ++selection;
    const file = input.files[0];
    resized = undefined;
    current.hidden = false;
    preview.hidden = true;
    button.disabled = !!file;
    input.setCustomValidity('');
    error.hidden = true;
    status.textContent = file ? 'Preparing preview…' : help;
    if (!file) return;

    let image;
    try {
      if (file.size > 12 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
        throw new Error();
      }
      image = await createImageBitmap(file);
      if (selection !== ticket) return;
      draw(image, maxSide);
      if (file.size > maxBytes || Math.max(image.width, image.height) > maxSide) {
        for (;;) {
          const jpeg = await new Promise(resolve => preview.toBlob(resolve, 'image/jpeg', 0.83));
          // Never substitute a previous selection after a slow conversion.
          if (selection !== ticket) return;
          if (!jpeg) throw new Error();
          if (jpeg.size <= maxBytes) {
            resized = jpeg;
            break;
          }
          const side = Math.max(preview.width, preview.height);
          if (side <= 160) throw new Error();
          draw(image, Math.floor(side * 0.75));
        }
      }
      current.hidden = true;
      preview.hidden = false;
      const size = Math.ceil((resized ?? file).size / 1024);
      status.textContent = `${resized ? 'Resized' : 'Ready'} · ${preview.width} × ${preview.height} px · ${size} KiB. Save to publish.`;
      button.disabled = false;
    } catch {
      if (selection !== ticket) return;
      error.textContent = 'Choose a readable JPEG, PNG or WebP up to 12 MiB.';
      error.hidden = false;
      input.setCustomValidity(error.textContent);
      status.textContent = '';
    } finally {
      image?.close();
    }
  });
})();
