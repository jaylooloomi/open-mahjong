// A claim button lives inside the page. Only leaving the page can pause the game.
export function bindPagePause(page, doc, pause, isEnabled = () => true) {
  let resume;
  let disposed = false;
  let pending = Promise.resolve();
  function sync(event) {
    if (event.target !== page && event.target !== doc) return;
    pending = pending.then(async () => {
      if (!disposed && isEnabled() && (doc.hidden || !doc.hasFocus())) {
        if (!resume) resume = await pause();
      } else if (resume) {
        const finish = resume;
        resume = undefined;
        await finish();
      }
    });
    return pending;
  }
  page.addEventListener('blur', sync);
  page.addEventListener('focus', sync);
  doc.addEventListener('visibilitychange', sync);
  return () => {
    disposed = true;
    page.removeEventListener('blur', sync);
    page.removeEventListener('focus', sync);
    doc.removeEventListener('visibilitychange', sync);
    return sync({ target: doc });
  };
}
