export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<
    string,
    string | number | boolean | ((event: Event) => void)
  > = {},
  ...children: Array<Node | string | null | undefined>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'function') {
      // onclick -> click, oninput -> input, ...
      node.addEventListener(k.replace(/^on/, ''), v);
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const c of children) {
    if (c == null) continue;
    node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

export function icon(name: string): HTMLSpanElement {
  return el('span', { class: 'material-icons', 'aria-hidden': 'true' }, name);
}

export function callout(text: string, variant = ''): HTMLDivElement {
  return el('div', { class: `callout${variant ? ' callout--' + variant : ''}` }, el('p', {}, text));
}

export function field(labelText: string, control: HTMLElement, hint?: string): HTMLElement {
  const f = el('div', { class: 'field' }, el('label', { for: control.id }, labelText), control);
  if (hint) f.append(el('p', { class: 'field-hint' }, hint));
  return f;
}

export function showDialog(dialog: HTMLDialogElement): void {
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}

export function closeDialog(dialog: HTMLDialogElement): void {
  dialog.close();
  dialog.remove();
}

export function dialogForm(
  dialog: HTMLDialogElement,
  body: HTMLElement,
  submitLabel: string,
  onSubmit: () => void,
): HTMLFormElement {
  const form = el('form', { class: 'stack' }, body);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    onSubmit();
  });
  form.append(
    el(
      'div',
      { class: 'actions' },
      el('button', { class: 'btn-text', type: 'button', onclick: () => closeDialog(dialog) }, 'Cancel'),
      el('button', { class: 'btn-primary', type: 'submit' }, submitLabel),
    ),
  );
  return form;
}
