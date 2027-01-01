import { useMemo } from 'react';
import { format, isSameMonth, isToday } from 'date-fns';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { Calendar, CalendarEvent, DateFormat } from '../types';
import { expandEventDays, getMonthGridDays, WEEKDAY_SHORT } from '../lib/calendar';
import { cx, dateKey, formatDate, formatMonthYear } from '../lib/utils';

interface MiniCalendarProps {
  date: Date;
  dateFormat: DateFormat;
  selectedDate: string | null;
  events: CalendarEvent[];
  calendars: Calendar[];
  onSelectDate: (date: Date) => void;
  onShiftMonth: (delta: number) => void;
}

export function MiniCalendar({
  date,
  dateFormat,
  selectedDate,
  events,
  calendars,
  onSelectDate,
  onShiftMonth,
}: MiniCalendarProps) {
  const days = useMemo(() => getMonthGridDays(date), [date]);

  const colorsByDay = useMemo(() => {
    const colorMap = new Map(calendars.map((calendar) => [calendar.id, calendar.color]));
    const map = new Map<string, string[]>();
    events.forEach((original) => {
      const color = colorMap.get(original.calendarId);
      if (!color) return;
      expandEventDays(original).forEach((event) => {
        const list = map.get(event.date) ?? [];
        if (!list.includes(color) && list.length < 3) list.push(color);
        map.set(event.date, list);
      });
    });
    return map;
  }, [calendars, events]);

  return (
    <div className="mini-calendar">
      <div className="mini-head">
        <span className="mini-title">{formatMonthYear(date, dateFormat)}</span>
        <div className="mini-nav">
          <button type="button" onClick={() => onShiftMonth(-1)} aria-label="Previous Month">
            <ChevronLeft size={15} />
          </button>
          <button type="button" onClick={() => onShiftMonth(1)} aria-label="Next Month">
            <ChevronRight size={15} />
          </button>
        </div>
      </div>
      <div className="mini-weekdays" aria-hidden="true">
        {WEEKDAY_SHORT.map((label, index) => (
          <span key={`${label}-${index}`}>{label}</span>
        ))}
      </div>
      <div className="mini-grid">
        {days.map((day) => {
          const key = dateKey(day);
          const dots = colorsByDay.get(key) ?? [];
          const selected = selectedDate === key;
          return (
            <button
              key={key}
              type="button"
              className={cx(
                'mini-day',
                !isSameMonth(day, date) && 'is-outside',
                isToday(day) && 'is-today',
                selected && 'is-selected',
              )}
              onClick={() => onSelectDate(day)}
              aria-label={`${format(day, 'EEEE')}, ${formatDate(day, dateFormat)}${dots.length ? `, ${dots.length} calendar colors` : ''}`}
              aria-pressed={selected}
            >
              <span className="mini-day-num">{format(day, 'd')}</span>
              <span className="mini-dots" aria-hidden="true">
                {dots.map((color) => (
                  <i key={color} style={{ backgroundColor: color }} />
                ))}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
