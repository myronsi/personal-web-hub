import { newUuidV7 } from '@hub/contracts';
import { NoteFieldsSchema } from '@hub/contracts/api/records';
import type { AiClient, RecordsClient } from './clients.js';

const TITLE_LIMIT = NoteFieldsSchema.shape.title.maxLength ?? 200;

export function titleOf(text: string): string {
  let title = '';
  for (const character of text.split('\n', 1)[0] ?? '') {
    if (title.length + character.length > TITLE_LIMIT) break;
    title += character;
  }
  return title.trim();
}

export function notesAiClient(records: RecordsClient, newId = newUuidV7): AiClient {
  let unsaved: { text: string; id: string } | undefined;
  return {
    async sendMessage({ text }) {
      if (unsaved?.text !== text) unsaved = { text, id: newId() };
      const fields = { title: titleOf(text), body: text };
      const note = await records.create({ id: unsaved.id, type: 'note', fields });
      unsaved = undefined;
      return { reply: '', recordId: note.id };
    },
  };
}
