const status = document.querySelector('#status');
const message = document.querySelector('#message');

function say(text, detail) {
  status.dataset.failed = '';
  message.textContent = text;
  if (detail) {
    const reason = document.createElement('pre');
    reason.textContent = detail;
    status.append(reason);
  }
}

window.addEventListener('runepanic', () => {
  const stopped = document.querySelector('#stopped');
  stopped.hidden = false;
  stopped.querySelector('button').onclick = () => location.reload();
});

if (typeof WebAssembly !== 'object' || typeof WebAssembly.instantiate !== 'function') {
  say('This browser cannot run Sakuban. Update it, or open this page in a current Chrome, Edge, Firefox or Safari.');
} else {
  try {
    const [{ default: init }, program] = await Promise.all([import('./app.js?v=@app.js@'), fetch('./app_bg.wasm?v=@app_bg.wasm@')]);
    await init({ module_or_path: program });
  } catch (error) {
    console.error(error);
    const tooOld = error instanceof WebAssembly.CompileError || error instanceof WebAssembly.LinkError;
    say(
      tooOld
        ? 'This browser is too old for Sakuban. Update it, or open this page in a current Chrome, Edge, Firefox or Safari.'
        : 'Sakuban could not start. Load the page again; if that does not help, the details below say why.',
      String(error)
    );
  }
}
