import { useMemo, type CSSProperties } from 'react';
import { format, isSameDay, isToday, startOfDay } from 'date-fns';
import {
  CalendarDays,
  ChevronRight,
  Clock,
  MapPin,
  Plus,
} from 'lucide-react';
import type { Calendar, CalendarEvent, DateFormat, TimeFormat } from '../types';
import { expandEventDays } from '../lib/calendar';
import {
  cx,
  dateKey,
  formatDate,
  formatEventRange,
  formatTime,
  fromDateKey,
  timeToMinutes,
} from '../lib/utils';

interface AgendaViewProps {
  events: CalendarEvent[];
  calendars: Calendar[];
  selectedDate: string | null;
  onOpenEvent: (id: string) => void;
  onCreateEvent: (date: string, startTime?: string, endTime?: string, allDay?: boolean) => void;
  dateFormat: DateFormat;
  timeFormat: TimeFormat;
}

export function AgendaView({
  events,
  calendars,
  selectedDate,
  onOpenEvent,
  onCreateEvent,
  dateFormat,
  timeFormat,
}: AgendaViewProps) {
  const today = startOfDay(new Date());
  const agendaStart = selectedDate ? startOfDay(fromDateKey(selectedDate)) : today;
  const startIsToday = isSameDay(agendaStart, today);

  const groups = useMemo(() => {
    const start = selectedDate ? startOfDay(fromDateKey(selectedDate)) : startOfDay(new Date());
    const upcoming = events
      .flatMap((event) => expandEventDays(event))
      .filter((event) => fromDateKey(event.date) >= start)
      .sort((a, b) => {
        const byDate = a.date.localeCompare(b.date);
        if (byDate !== 0) return byDate;
        if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
        const byTime = timeToMinutes(a.startTime) - timeToMinutes(b.startTime);
        if (byTime !== 0) return byTime;
        return a.title.localeCompare(b.title);
      });
    const map = new Map<string, CalendarEvent[]>();
    upcoming.forEach((event) => {
      const list = map.get(event.date) ?? [];
      list.push(event);
      map.set(event.date, list);
    });
    return Array.from(map.entries());
  }, [events, selectedDate]);

  const calendarMap = useMemo(
    () => new Map(calendars.map((calendar) => [calendar.id, calendar])),
    [calendars],
  );

  return (
    <div className="calendar-card agenda-card">
      <div className="agenda-scroll">
        {groups.length === 0 ? (
          <div className="agenda-empty">
            <div className="list-empty-art" aria-hidden="true">
              <span className="list-empty-halo" />
              <CalendarDays size={27} strokeWidth={1.7} />
            </div>
            <h3>
              {selectedDate && !startIsToday
                ? 'Nothing Scheduled from This Date'
                : 'No Upcoming Events'}
            </h3>
            <p>Nothing is scheduled from here. Add an event when you are ready.</p>
            <button
              type="button"
              className="btn primary"
              onClick={() => onCreateEvent(dateKey(agendaStart))}
            >
              <Plus size={16} />
              New Event
            </button>
          </div>
        ) : (
          groups.map(([key, list]) => {
            const day = fromDateKey(key);
            const dayIsToday = isToday(day);
            return (
              <section
                className="agenda-group"
                key={key}
                aria-label={formatDate(day, dateFormat)}
              >
                <div className="agenda-date">
                  <span className="agenda-date-month">{format(day, 'MMM')}</span>
                  <span className={cx('agenda-date-day', dayIsToday && 'is-today')}>
                    {format(day, 'd')}
                  </span>
                  <span className="agenda-date-weekday">
                    {dayIsToday ? 'Today' : format(day, 'EEEE')}
                  </span>
                </div>

                <div className="agenda-events">
                  {list.map((event) => {
                    const calendar = calendarMap.get(event.calendarId);
                    const color = calendar?.color ?? '#4F7DF3';
                    return (
                      <button
                        key={event.id}
                        type="button"
                        className="agenda-event"
                        style={{ '--cal-color': color } as CSSProperties}
                        onClick={() => onOpenEvent(event.id)}
                      >
                        <span className="agenda-event-time">
                          {event.allDay ? 'All Day' : formatTime(event.startTime, timeFormat)}
                        </span>
                        <span
                          className="agenda-event-bar"
                          style={{ backgroundColor: color }}
                          aria-hidden="true"
                        />
                        <span className="agenda-event-body">
                          <span className="agenda-event-title">{event.title}</span>
                          <span className="agenda-event-meta">
                            {!event.allDay && (
                              <span className="meta-item">
                                <Clock size={12} />
                                {formatEventRange(event.startTime, event.endTime, timeFormat)}
                              </span>
                            )}
                            {event.location && (
                              <span className="meta-item">
                                <MapPin size={12} />
                                {event.location}
                              </span>
                            )}
                            {calendar && (
                              <span className="meta-item">
                                <i
                                  className="meta-dot"
                                  style={{ backgroundColor: calendar.color }}
                                />
                                {calendar.name}
                              </span>
                            )}
                          </span>
                        </span>
                        <ChevronRight size={17} className="agenda-event-chevron" />
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}
