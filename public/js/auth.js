const form = document.querySelector('form');
const alertBox = document.querySelector('[role="alert"]');
const submit = form.querySelector('button[type="submit"]');

function show(message) {
  alertBox.hidden = false;
  alertBox.textContent = message;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  alertBox.hidden = true;
  const page = document.body.dataset.page;
  const formData = new FormData(form);
  const email = String(formData.get('email') || '');
  const password = String(formData.get('password') || '');
  const payload = { email, password };

  if (page === 'register') {
    const confirm = String(formData.get('confirm') || '');
    if (password !== confirm) {
      show('Those passwords do not match.');
      return;
    }
    payload.name = String(formData.get('name') || '');
  }

  submit.disabled = true;
  try {
    const response = await fetch(page === 'register' ? '/api/auth/register' : '/api/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      show(data.error || 'Something went wrong.');
      return;
    }
    location.href = '/';
  } catch {
    show('Network error. Check your connection.');
  } finally {
    submit.disabled = false;
  }
});
