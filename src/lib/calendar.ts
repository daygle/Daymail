import {
  addDays,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  startOfMonth,
  startOfWeek,
} from 'date-fns';
import type { CalendarEvent } from '../types';
import { dateKey, fromDateKey, timeToMinutes } from './utils';

export const WEEK_OPTIONS = { weekStartsOn: 1 as const };

export const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const WEEKDAY_SHORT = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

export function getMonthGridDays(date: Date): Date[] {
  const start = startOfWeek(startOfMonth(date), WEEK_OPTIONS);
  const end = endOfWeek(endOfMonth(date), WEEK_OPTIONS);
  return eachDayOfInterval({ start, end });
}

export function getWeekDays(date: Date): Date[] {
  const start = startOfWeek(date, WEEK_OPTIONS);
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

export function sortDayEvents(events: CalendarEvent[]): CalendarEvent[] {
  return [...events].sort((a, b) => {
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    const byStart = timeToMinutes(a.startTime) - timeToMinutes(b.startTime);
    if (byStart !== 0) return byStart;
    return a.title.localeCompare(b.title);
  });
}

export function expandEventDays(event: CalendarEvent): CalendarEvent[] {
  if (!event.allDay || !event.endDate || event.endDate <= event.date) return [event];
  const start = fromDateKey(event.date);
  const end = fromDateKey(event.endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return [event];
  return eachDayOfInterval({ start, end }).map((day) => ({ ...event, date: dateKey(day) }));
}

export function groupEventsByDate(
  events: CalendarEvent[],
  rangeStart?: string,
  rangeEnd?: string,
): Map<string, CalendarEvent[]> {
  const map = new Map<string, CalendarEvent[]>();
  events.forEach((original) => {
    expandEventDays(original).forEach((event) => {
      if (rangeStart && event.date < rangeStart) return;
      if (rangeEnd && event.date > rangeEnd) return;
      const list = map.get(event.date) ?? [];
      list.push(event);
      map.set(event.date, list);
    });
  });
  map.forEach((list, key) => {
    map.set(key, sortDayEvents(list));
  });
  return map;
}

export function eventDurationMinutes(event: CalendarEvent): number {
  if (event.allDay) return 0;
  return Math.max(15, timeToMinutes(event.endTime) - timeToMinutes(event.startTime));
}

/** The hours the week view shows: 7 to 21, or more when an event needs it. */
export function weekHourRange(events: CalendarEvent[]): { startHour: number; endHour: number } {
  let startHour = 7;
  let endHour = 21;
  for (const event of events) {
    if (event.allDay) continue;
    const start = timeToMinutes(event.startTime);
    startHour = Math.min(startHour, Math.floor(start / 60));
    endHour = Math.max(endHour, Math.ceil((start + eventDurationMinutes(event)) / 60));
  }
  return { startHour, endHour: Math.min(24, endHour) };
}

export interface PositionedEvent {
  event: CalendarEvent;
  col: number;
  cols: number;
}

/** Arrange overlapping timed events into side-by-side columns. */
export function layoutTimedEvents(events: CalendarEvent[]): PositionedEvent[] {
  const sorted = [...events].sort((a, b) => {
    const byStart = timeToMinutes(a.startTime) - timeToMinutes(b.startTime);
    if (byStart !== 0) return byStart;
    return timeToMinutes(a.endTime) - timeToMinutes(b.endTime);
  });

  const result: PositionedEvent[] = [];
  let group: CalendarEvent[] = [];
  let groupEnd = -1;

  const flush = () => {
    if (group.length === 0) return;
    const colEnds: number[] = [];
    const placed = group.map((event) => {
      const start = timeToMinutes(event.startTime);
      const end = Math.max(start + 15, timeToMinutes(event.endTime));
      let col = colEnds.findIndex((endAt) => endAt <= start);
      if (col === -1) {
        col = colEnds.length;
        colEnds.push(end);
      } else {
        colEnds[col] = end;
      }
      return { event, col };
    });
    const cols = Math.max(1, colEnds.length);
    placed.forEach((item) => result.push({ ...item, cols }));
    group = [];
    groupEnd = -1;
  };

  sorted.forEach((event) => {
    const start = timeToMinutes(event.startTime);
    const end = Math.max(start + 15, timeToMinutes(event.endTime));
    if (group.length > 0 && start >= groupEnd) flush();
    group.push(event);
    groupEnd = Math.max(groupEnd, end);
  });
  flush();

  return result;
}

