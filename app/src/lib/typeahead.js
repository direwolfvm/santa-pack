import { h, replace } from './dom.js';

/**
 * A type-ahead picker (an ARIA combobox) built for speed at the keyboard:
 * type a few letters, Enter takes the top match. Arrow keys move through the
 * matches, Escape closes them. Every word typed must start a word of the
 * option's label or keywords, so "gr he" finds "green heart".
 *
 * @typedef {{ value: string, label: string, hint?: string, keywords?: string }} Option
 * @typedef {Option & { isNew?: boolean }} Pick
 *   `isNew` is a pick of "Add …": `label` is the text typed, `value` is empty.
 *
 * @param {{
 *   id: string,
 *   label: string,
 *   options: () => Option[],
 *   placeholder?: string,
 *   addNew?: (text: string) => string,
 *   onPick?: (pick: Pick | null) => void,
 *   limit?: number,
 * }} config
 *   options: called on each keystroke, in the order to suggest them.
 *   addNew: offer to take the typed text as a new entry, with this label.
 *   onPick: called on each choice, and with null when the text is cleared.
 */
export function typeahead({ id, label, options, placeholder, addNew, onPick, limit = 8 }) {
  const listId = `${id}-list`;
  const input = h('input', {
    id,
    type: 'text',
    role: 'combobox',
    autocomplete: 'off',
    autocapitalize: 'words',
    spellcheck: 'false',
    'aria-autocomplete': 'list',
    'aria-expanded': 'false',
    'aria-controls': listId,
    placeholder,
  });
  const list = h('ul', { id: listId, role: 'listbox', class: 'typeahead__list', hidden: true });
  const field = h('div', { class: 'typeahead' }, h('label', { for: id }, label), input, list);

  /** @type {Pick | null} */
  let selected = null;
  /** @type {Pick[]} */
  let shown = [];
  let active = 0;

  /** @param {string} text */
  const words = (text) =>
    text
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean);

  function matches() {
    const typed = words(input.value);
    const all = options();
    /** @type {Pick[]} */
    const found = typed.length
      ? all.filter((option) => {
          const own = words(`${option.label} ${option.keywords ?? ''}`);
          return typed.every((word) => own.some((w) => w.startsWith(word)));
        })
      : all;
    const text = input.value.trim();
    const exact = all.some((o) => o.label.toLowerCase() === text.toLowerCase());
    const extra = addNew && text && !exact ? [{ value: '', label: text, isNew: true }] : [];
    return [...found.slice(0, limit), ...extra];
  }

  function close() {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function render() {
    shown = matches();
    active = Math.min(active, Math.max(shown.length - 1, 0));
    replace(
      list,
      shown.map((option, index) => {
        const item = h(
          'li',
          {
            id: `${listId}-${index}`,
            role: 'option',
            class: 'typeahead__option',
            'aria-selected': index === active ? 'true' : 'false',
          },
          option.isNew && addNew ? addNew(option.label) : option.label,
          option.hint ? h('span', { class: 'typeahead__hint' }, option.hint) : null,
        );
        // mousedown, not click, so the input keeps focus.
        item.addEventListener('mousedown', (event) => {
          event.preventDefault();
          choose(option);
        });
        return item;
      }),
    );
    if (!shown.length || document.activeElement !== input) return close();
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-activedescendant', `${listId}-${active}`);
    list.children[active]?.scrollIntoView({ block: 'nearest' });
  }

  /** @param {Pick} option */
  function choose(option) {
    selected = option;
    input.value = option.label;
    close();
    onPick?.(option);
  }

  input.addEventListener('input', () => {
    if (selected) {
      selected = null;
      onPick?.(null);
    }
    active = 0;
    render();
  });
  input.addEventListener('focus', () => {
    input.select();
    active = 0;
    render();
  });
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (event) => {
    const open = !list.hidden;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) return render();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      active = (active + step + shown.length) % shown.length;
      render();
    } else if (event.key === 'Enter') {
      // With something typed and the list open, Enter picks. Otherwise (an
      // empty field) it submits the form as usual.
      if (open && shown[active] && input.value.trim()) {
        event.preventDefault();
        choose(shown[active]);
      }
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      close();
    }
  });

  return {
    field,
    input,
    /** The current choice, or null. */
    get selected() {
      return selected;
    },
    /** Choose an option without telling onPick, or clear with null. @param {Pick | null} option */
    set(option) {
      selected = option;
      input.value = option?.label ?? '';
      close();
    },
    focus() {
      input.focus();
    },
  };
}
