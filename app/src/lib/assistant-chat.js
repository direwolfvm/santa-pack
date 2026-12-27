import { api } from './api.js';
import { h } from './dom.js';
import { announceError, withBusy } from './ui.js';

/**
 * The recording assistant's chat panel: type what's happening in the room and
 * the server turns it into records (server/assistant/). Each reply lists what
 * was changed, in the server's own words, with Undo where it can be taken back.
 *
 * @typedef {{ method: string, path: string, body?: object }} Undo
 * @typedef {{ text: string, undo?: Undo }} Action
 * @typedef {{ reply: string, actions: Action[], familyId: string | null, roundId: string | null }} Reply
 * @typedef {{ role: 'user' | 'assistant', text: string }} Turn
 */

/** What the server accepts back (server/assistant/assistant.js). */
const MAX_TURNS = 24;
const MAX_TURN_LENGTH = 4000;

/**
 * @param {{
 *   where: () => { familyId?: string | null, roundId?: string | null },
 *   onChange: (reply: Reply | null) => Promise<void>,
 *   heading?: string, hint: string, examples: string[],
 * }} options `where` says which family and round the chat is about; `onChange`
 *   runs after anything changed (a reply with changes, or an Undo, which passes null).
 */
export function assistantChat({ where, onChange, heading = 'Say what’s happening', hint, examples }) {
  /** @type {Turn[]} */
  const turns = [];
  const log = h(
    'div',
    { class: 'chat__log', role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversation with the assistant' },
    h(
      'div',
      { class: 'chat__msg chat__msg--assistant' },
      h('p', null, hint),
      h(
        'ul',
        { class: 'chat__examples' },
        examples.map((example) => h('li', null, `“${example}”`)),
      ),
    ),
  );
  const input = /** @type {HTMLTextAreaElement} */ (
    h('textarea', {
      id: 'assistant-message',
      rows: 2,
      maxlength: MAX_TURN_LENGTH,
      placeholder: 'Sarah opened a bird house…',
      enterkeyhint: 'send',
    })
  );
  const send = h('button', { type: 'submit' }, 'Send');
  const form = h(
    'form',
    { class: 'chat__form', novalidate: true },
    h('label', { for: 'assistant-message', class: 'visually-hidden' }, 'Message to the assistant'),
    input,
    send,
  );

  /** @param {HTMLElement} el */
  const show = (el) => {
    log.append(el);
    log.scrollTop = log.scrollHeight;
    return el;
  };

  /** @param {Action} action */
  function actionItem(action) {
    const text = h('span', null, action.text);
    const item = h('li', null, text);
    const { undo } = action;
    if (undo) {
      const button = h('button', { type: 'button', class: 'secondary button--small' }, 'Undo');
      button.addEventListener('click', () =>
        withBusy(button, async () => {
          await api(undo.path, { method: undo.method, body: undo.body });
          button.replaceWith(h('span', { class: 'muted' }, ' Undone'));
          text.classList.add('chat__undone');
          await onChange(null);
        }),
      );
      item.append(' ', button);
    }
    return item;
  }

  async function submit() {
    const text = input.value.trim().slice(0, MAX_TURN_LENGTH);
    if (!text || send.disabled) return;
    input.value = '';
    turns.push({ role: 'user', text });
    show(h('div', { class: 'chat__msg chat__msg--user' }, h('p', null, text)));
    const waiting = show(h('div', { class: 'chat__msg chat__msg--assistant chat__msg--waiting' }, 'Working on it…'));
    send.disabled = true;
    /** @type {Reply | null} */
    let changed = null;
    try {
      /** @type {Reply} */
      const reply = await api('/api/assistant', {
        method: 'POST',
        body: { ...clean(where()), turns: turns.slice(-(MAX_TURNS - 1)) },
      });
      turns.push({ role: 'assistant', text: reply.reply });
      waiting.remove();
      show(
        h(
          'div',
          { class: 'chat__msg chat__msg--assistant' },
          h('p', null, reply.reply),
          // The list comes from what the server did, not from what the model said.
          reply.actions.length
            ? h('ul', { class: 'chat__actions' }, reply.actions.map(actionItem))
            : h('p', { class: 'muted chat__nothing' }, 'Nothing was changed.'),
        ),
      );
      if (reply.actions.length) changed = reply;
    } catch (error) {
      // Not sent, as far as the conversation goes: they can try again.
      turns.pop();
      waiting.remove();
      input.value = text;
      show(
        h(
          'div',
          { class: 'chat__msg chat__msg--error', role: 'alert' },
          error instanceof Error ? error.message : 'Something went wrong. Please try again.',
        ),
      );
    } finally {
      send.disabled = false;
      input.focus();
    }
    // Refresh the page around the chat without holding up the next line.
    if (changed) await onChange(changed);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit().catch(announceError);
  });
  // Enter sends; Shift+Enter makes a new line.
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  const element = h(
    'aside',
    { class: 'panel chat', 'aria-labelledby': 'assistant-heading' },
    h('h2', { id: 'assistant-heading' }, heading),
    log,
    form,
    h(
      'p',
      { class: 'muted chat__note' },
      'An AI assistant works out what to record. What you type, and the names and opened gifts in this round, are sent to OpenAI to do it. Check what it lists.',
    ),
  );
  return { element, input };
}

/** Only the ids that are set. @param {{ familyId?: string | null, roundId?: string | null }} where */
function clean({ familyId, roundId }) {
  return { ...(familyId ? { familyId } : {}), ...(roundId ? { roundId } : {}) };
}
