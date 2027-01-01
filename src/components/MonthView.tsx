import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { format, isSameMonth, isToday } from 'date-fns';
import { Plus } from 'lucide-react';
import type { Calendar, CalendarEvent, DateFormat, TimeFormat } from '../types';
import {
  getMonthGridDays,
  groupEventsByDate,
  WEEKDAY_LABELS,
} from '../lib/calendar';
import {
  compactTime,
  cx,
  dateKey,
  formatDate,
  formatDateShort,
  hexToRgba,
} from '../lib/utils';

interface MonthViewProps {
  calendarDate: Date;
  selectedDate: string | null;
  events: CalendarEvent[];
  calendars: Calendar[];
  onOpenEvent: (id: string) => void;
  onCreateEvent: (date: string, startTime?: string, endTime?: string, allDay?: boolean) => void;
  onMoveEvent: (id: string, date: string) => void;
  onShowDateInAgenda: (key: string) => void;
  dateFormat: DateFormat;
  timeFormat: TimeFormat;
}

export function MonthView({
  calendarDate,
  selectedDate,
  events,
  calendars,
  onOpenEvent,
  onCreateEvent,
  onMoveEvent,
  onShowDateInAgenda,
  dateFormat,
  timeFormat,
}: MonthViewProps) {
  const weeks = useMemo(() => {
    const days = getMonthGridDays(calendarDate);
    const result: Date[][] = [];
    for (let i = 0; i < days.length; i += 7) result.push(days.slice(i, i + 7));
    return result;
  }, [calendarDate]);

  const grouped = useMemo(() => {
    if (weeks.length === 0) return new Map<string, CalendarEvent[]>();
    return groupEventsByDate(
      events,
      dateKey(weeks[0][0]),
      dateKey(weeks[weeks.length - 1][6]),
    );
  }, [events, weeks]);
  const calendarMap = useMemo(
    () => new Map(calendars.map((calendar) => [calendar.id, calendar])),
    [calendars],
  );

  const gridRef = useRef<HTMLDivElement | null>(null);
  const [maxLines, setMaxLines] = useState(3);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

  useEffect(() => {
    const element = gridRef.current;
    if (!element) return;
    const update = () => {
      const cellHeight = element.clientHeight / weeks.length;
      const lines = Math.floor((cellHeight - 34) / 23.5);
      setMaxLines(Math.max(2, Math.min(4, lines)));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [weeks.length]);

  const handleDragStart = (event: DragEvent<HTMLDivElement>, id: string) => {
    event.dataTransfer.setData('text/plain', id);
    event.dataTransfer.effectAllowed = 'move';
    setDraggingId(id);
  };

  const handleDragEnd = () => {
    setDraggingId(null);
    setDragOverKey(null);
  };

  const handleCellDragOver = (event: DragEvent<HTMLDivElement>, key: string) => {
    if (!draggingId && !Array.from(event.dataTransfer.types).includes('text/plain')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dragOverKey !== key) setDragOverKey(key);
  };

  const handleCellDrop = (event: DragEvent<HTMLDivElement>, key: string) => {
    event.preventDefault();
    const id = event.dataTransfer.getData('text/plain') || draggingId;
    setDraggingId(null);
    setDragOverKey(null);
    if (id) onMoveEvent(id, key);
  };

  const handleCellClick = (event: MouseEvent<HTMLDivElement>, key: string) => {
    const target = event.target as HTMLElement;
    if (target.closest('.day-event, .day-more, .day-number, .cell-add')) return;
    onCreateEvent(key);
  };

  const handleEventKeyDown = (event: KeyboardEvent<HTMLDivElement>, id: string) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      onOpenEvent(id);
    }
  };

  return (
    <div className="calendar-card month-card">
      <div className="month-weekdays" aria-hidden="true">
        {WEEKDAY_LABELS.map((label, index) => (
          <div
            key={label}
            className={cx('month-weekday', index >= 5 && 'is-weekend')}
          >
            {label}
          </div>
        ))}
      </div>

      <div
        className="month-grid"
        ref={gridRef}
        style={{ gridTemplateRows: `repeat(${weeks.length}, minmax(0, 1fr))` }}
      >
        {weeks.flat().map((day, dayIndex) => {
          const key = dateKey(day);
          const dayEvents = grouped.get(key) ?? [];
          const lines =
            dayEvents.length > maxLines ? Math.max(1, maxLines - 1) : maxLines;
          const visibleEvents = dayEvents.slice(0, lines);
          const hiddenCount = dayEvents.length - visibleEvents.length;
          const outside = !isSameMonth(day, calendarDate);
          const today = isToday(day);
          const selected = selectedDate === key;

          return (
            <div
              key={key}
              className={cx(
                'month-cell',
                outside && 'is-outside',
                today && 'is-today',
                selected && 'is-selected',
                dayIndex % 7 >= 5 && 'is-weekend',
                dragOverKey === key && 'is-drag-over',
              )}
              onClick={(event) => handleCellClick(event, key)}
              onDragOver={(event) => handleCellDragOver(event, key)}
              onDragLeave={(event) => {
                if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                if (dragOverKey === key) setDragOverKey(null);
              }}
              onDrop={(event) => handleCellDrop(event, key)}
            >
              <div className="cell-head">
                <button
                  type="button"
                  className={cx('day-number', today && 'is-today')}
                  onClick={(event) => {
                    event.stopPropagation();
                    onShowDateInAgenda(key);
                  }}
                  title={`View ${formatDateShort(day, dateFormat)} in Agenda`}
                  aria-label={`${format(day, 'EEEE')}, ${formatDate(day, dateFormat)}${today ? ', today' : ''}. View in agenda.`}
                >
                  {format(day, 'd')}
                </button>
                <button
                  type="button"
                  className="cell-add"
                  onClick={(event) => {
                    event.stopPropagation();
                    onCreateEvent(key);
                  }}
                  title={`Add event on ${formatDateShort(day, dateFormat)}`}
                  aria-label={`Add event on ${formatDateShort(day, dateFormat)}`}
                >
                  <Plus size={13} strokeWidth={2.4} />
                </button>
              </div>

              <div className="cell-events">
                {visibleEvents.map((event) => {
                  const calendar = calendarMap.get(event.calendarId);
                  const color = calendar?.color ?? '#4F7DF3';
                  const style = {
                    backgroundColor: hexToRgba(color, 0.12),
                    borderLeftColor: color,
                  } as CSSProperties;
                  return (
                    <div
                      key={event.id}
                      className={cx(
                        'day-event',
                        event.allDay && 'is-allday',
                        draggingId === event.id && 'is-dragging',
                      )}
                      style={style}
                      role="button"
                      tabIndex={0}
                      draggable
                      onDragStart={(dragEvent) => handleDragStart(dragEvent, event.id)}
                      onDragEnd={handleDragEnd}
                      onClick={(clickEvent) => {
                        clickEvent.stopPropagation();
                        onOpenEvent(event.id);
                      }}
                      onKeyDown={(keyEvent) => handleEventKeyDown(keyEvent, event.id)}
                      title={`${event.title}${
                        event.allDay
                          ? ' · All Day'
                          : ` · ${compactTime(event.startTime, timeFormat)}–${compactTime(event.endTime, timeFormat)}`
                      }`}
                    >
                      {!event.allDay && (
                        <span className="day-event-time">
                          {compactTime(event.startTime, timeFormat)}
                        </span>
                      )}
                      <span className="day-event-title">{event.title}</span>
                    </div>
                  );
                })}

                {hiddenCount > 0 && (
                  <button
                    type="button"
                    className="day-more"
                    onClick={(event) => {
                      event.stopPropagation();
                      onShowDateInAgenda(key);
                    }}
                    title={`View all ${dayEvents.length} events on ${formatDateShort(day, dateFormat)}`}
                  >
                    +{hiddenCount} more
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
