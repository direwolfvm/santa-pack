import { h } from './dom.js';

/**
 * Choosing who gives and who receives in a round: two lists of checkboxes.
 * Usually everyone does both; a round can instead have, say, the
 * grandchildren giving to the grown-ups.
 *
 * @typedef {{ uid: string, displayName: string }} Person
 * @typedef {{ giverUids: string[], receiverUids: string[] }} RoundPeople
 */

/**
 * @param {string} legend @param {string} hint @param {string} name
 * @param {Person[]} members @param {string[]} ticked
 */
function checklist(legend, hint, name, members, ticked) {
  const boxes = members.map((m) => {
    const box = h('input', { type: 'checkbox', name, value: m.uid });
    box.checked = ticked.includes(m.uid);
    return h('label', { class: 'people-picker__person' }, box, ' ', m.displayName);
  });
  /** @param {string} label @param {boolean} on */
  const setAll = (label, on) =>
    h(
      'button',
      {
        type: 'button',
        class: 'secondary button--small',
        'aria-label': `${label} (${legend.toLowerCase()})`,
        onclick: () => {
          for (const box of list.querySelectorAll('input')) box.checked = on;
        },
      },
      label,
    );
  const list = h('div', { class: 'people-picker__list' }, boxes);
  return h(
    'fieldset',
    { class: 'people-picker__group' },
    h('legend', null, legend),
    h('p', { class: 'muted' }, hint),
    h('p', { class: 'people-picker__all' }, setAll('Everyone', true), ' ', setAll('Nobody', false)),
    list,
  );
}

/**
 * @param {Person[]} members
 * @param {RoundPeople} [ticked] Everyone, when left out.
 * @returns {{ element: HTMLElement, value: () => RoundPeople }}
 */
export function peoplePicker(members, ticked) {
  const all = members.map((m) => m.uid);
  const element = h(
    'div',
    { class: 'people-picker' },
    checklist(
      'Givers',
      'They wrap the presents, and are the names to guess from.',
      'giverUids',
      members,
      ticked?.giverUids ?? all,
    ),
    checklist(
      'Receivers',
      'They get the presents, and guess who each is from.',
      'receiverUids',
      members,
      ticked?.receiverUids ?? all,
    ),
  );
  /** @param {string} name */
  const chosen = (name) =>
    [.../** @type {NodeListOf<HTMLInputElement>} */ (element.querySelectorAll(`input[name="${name}"]`))]
      .filter((box) => box.checked)
      .map((box) => box.value);
  return { element, value: () => ({ giverUids: chosen('giverUids'), receiverUids: chosen('receiverUids') }) };
}
