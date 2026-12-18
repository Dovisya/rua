export function bindFocus(panel) {
  const modal = document.getElementById('cameraFocus');
  const button = panel.querySelector('.enlarge');
  const label = button.getAttribute('aria-label');
  const icon = button.firstElementChild;
  button.addEventListener('click', () => {
    if (modal.open) {
      modal.close();
      return;
    }
    const slot = document.createElement('div');
    panel.replaceWith(slot);
    modal.append(panel);
    button.title = '关闭放大画面';
    button.setAttribute('aria-label', button.title);
    button.textContent = '×';
    modal.addEventListener('close', () => {
      slot.replaceWith(panel);
      button.replaceChildren(icon);
      button.setAttribute('aria-label', label);
      button.title = '放大画面';
      button.focus({preventScroll: true});
    }, {once: true});
    modal.showModal();
  });
}
