export const MAIL_DRAG_TYPE = 'application/x-daymail-mail';

export function setMailDrag(dataTransfer: DataTransfer, ids: string[]): void {
  dataTransfer.setData(MAIL_DRAG_TYPE, JSON.stringify([...new Set(ids)]));
  dataTransfer.effectAllowed = 'move';
}

export function hasMailDrag(dataTransfer: DataTransfer): boolean {
  return Array.from(dataTransfer.types).includes(MAIL_DRAG_TYPE);
}

export function readMailDrag(dataTransfer: DataTransfer): string[] {
  try {
    const parsed = JSON.parse(dataTransfer.getData(MAIL_DRAG_TYPE) || '[]');
    if (!Array.isArray(parsed)) return [];
    return [
      ...new Set(
        parsed.filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    ];
  } catch {
    return [];
  }
}
