export interface OrderNoteInfo {
  originalDate: string | null;
  ohqEventId: string;
  ohqUrl: string;
}

const OHQ_LINK = /https?:\/\/organize\.mlh\.(?:com|io)\/(?:admin\/)?events\/(\d+)[^\s"'<>]*/;
const ORIGINAL_DATE = /Original Event Date:\s*(\d{4}-\d{2}-\d{2})/;

export function extractOhqEventId(text: string | null | undefined): string | null {
  const match = text ? OHQ_LINK.exec(text) : null;
  return match ? match[1] : null;
}

export function parseOrderNote(internalNotes: string | null | undefined): OrderNoteInfo | null {
  if (!internalNotes) return null;
  const link = OHQ_LINK.exec(internalNotes);
  if (!link) return null;
  const date = ORIGINAL_DATE.exec(internalNotes);
  return { originalDate: date ? date[1] : null, ohqEventId: link[1], ohqUrl: link[0] };
}
